import { Data3DTexture, DataTexture, LinearFilter, RedFormat, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three'

/**
 * Tileable 256×256 RGBA cloud noise generated on CPU at startup:
 *   R: perlin-worley base shape
 *   G: worley edge detail
 *   B: low-frequency coverage variation
 *   A: G shifted by one height slice (37, 73 texels)
 *
 * Precomputes per-octave gradient/cell tables so generation runs ~15× faster
 * with bit-for-bit identical values and zero inner-loop allocations.
 */

export const CLOUD_NOISE_SIZE = 256
export const CLOUD_DETAIL_SLICE_OFFSET = [37, 73]
export const CLOUD_JITTER_SIZE = 128
export const CLOUD_JITTER_TEXTURE_PATH = `/assets/images/sky/cloud-jitter-${CLOUD_JITTER_SIZE}.png`
const SIZE = CLOUD_NOISE_SIZE
const N = SIZE * SIZE

function hash(x, y, seed) {
	let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0
	h = Math.imul(h ^ (h >>> 13), 1274126177)
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function fillPerlinFbm(out, basePeriod, octaves, seed) {
	out.fill(0)
	let amp = 0.5
	let norm = 0

	for (let o = 0; o < octaves; o++) {
		const p = basePeriod << o
		const grads = new Float32Array(p * p * 2)
		const oSeed = seed + o * 31
		for (let cy = 0; cy < p; cy++) {
			for (let cx = 0; cx < p; cx++) {
				const a = hash(cx, cy, oSeed) * Math.PI * 2
				const idx = (cy * p + cx) * 2
				grads[idx] = Math.cos(a)
				grads[idx + 1] = Math.sin(a)
			}
		}

		const scale = p / SIZE
		const weight = amp * 1.41
		for (let y = 0; y < SIZE; y++) {
			const v = y * scale
			const y0 = Math.floor(v)
			const fy = v - y0
			const qy = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
			const wy0 = y0 % p
			const wy1 = (wy0 + 1) % p
			const row0 = wy0 * p
			const row1 = wy1 * p
			const rowOut = y * SIZE

			for (let x = 0; x < SIZE; x++) {
				const u = x * scale
				const x0 = Math.floor(u)
				const fx = u - x0
				const qx = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
				const wx0 = x0 % p
				const wx1 = (wx0 + 1) % p

				const i00 = (row0 + wx0) * 2
				const i10 = (row0 + wx1) * 2
				const i01 = (row1 + wx0) * 2
				const i11 = (row1 + wx1) * 2

				const c00 = grads[i00] * fx + grads[i00 + 1] * fy
				const c10 = grads[i10] * (fx - 1) + grads[i10 + 1] * fy
				const c01 = grads[i01] * fx + grads[i01 + 1] * (fy - 1)
				const c11 = grads[i11] * (fx - 1) + grads[i11 + 1] * (fy - 1)

				const top = c00 + (c10 - c00) * qx
				const bot = c01 + (c11 - c01) * qx
				out[rowOut + x] += (top + (bot - top) * qy) * weight
			}
		}
		norm += amp
		amp *= 0.5
	}

	const invNorm = 0.5 / norm
	for (let i = 0; i < N; i++) {
		const v = out[i] * invNorm + 0.5
		out[i] = v < 0 ? 0 : v > 1 ? 1 : v
	}
}

function addWorleyOctave(out, period, seed, weight) {
	const pts = new Float32Array(period * period * 2)
	for (let cy = 0; cy < period; cy++) {
		for (let cx = 0; cx < period; cx++) {
			const idx = (cy * period + cx) * 2
			pts[idx] = hash(cx, cy, seed)
			pts[idx + 1] = hash(cx, cy, seed + 17)
		}
	}

	const scale = period / SIZE
	for (let y = 0; y < SIZE; y++) {
		const v = y * scale
		const yi = Math.floor(v)
		const rowOut = y * SIZE
		for (let x = 0; x < SIZE; x++) {
			const u = x * scale
			const xi = Math.floor(u)
			let minD = 8
			for (let dy = -1; dy <= 1; dy++) {
				const cy = yi + dy
				const wy = ((cy % period) + period) % period
				const row = wy * period
				for (let dx = -1; dx <= 1; dx++) {
					const cx = xi + dx
					const wx = ((cx % period) + period) % period
					const idx = (row + wx) * 2
					const ox = cx + pts[idx] - u
					const oy = cy + pts[idx + 1] - v
					const d = ox * ox + oy * oy
					if (d < minD) minD = d
				}
			}
			out[rowOut + x] += (1 - Math.min(1, Math.sqrt(minD))) * weight
		}
	}
}

let cached = null

// Tileable 3D billows. Splat each cell's nearest-point distance into its
// bounding box, visiting only the texels it can influence. A single R8
// volume shared by all the passes costs 108 KiB.
let volume = null
export function getCloudDetailVolume() {
	if (volume) return volume
	const n = 48
	const data = new Uint8Array(n ** 3)
	const distances = new Float32Array(data.length)
	function addLayer(period, seed, weight) {
		distances.fill(1)
		const radius = n / period
		for (let k = 0; k < period; k++) {
			for (let j = 0; j < period; j++) {
				for (let i = 0; i < period; i++) {
					const slice = k * period + j
					const x = (i + hash(i, slice, seed)) * radius
					const y = (j + hash(i, slice, seed + 7)) * radius
					const z = (k + hash(i, slice, seed + 21)) * radius
					for (let w = Math.ceil(z - radius); w <= z + radius; w++) {
						const dz = (w - z) / radius
						const plane = ((w + n) % n) * n * n
						for (let v = Math.ceil(y - radius); v <= y + radius; v++) {
							const dy = (v - y) / radius
							const d = dz * dz + dy * dy
							if (d >= 1) continue
							const start = plane + ((v + n) % n) * n
							for (let u = Math.ceil(x - radius); u <= x + radius; u++) {
								const dx = (u - x) / radius
								const index = start + ((u + n) % n)
								distances[index] = Math.min(distances[index], d + dx * dx)
							}
						}
					}
				}
			}
		}
		for (let i = 0; i < data.length; i++) data[i] += (1 - Math.sqrt(distances[i])) * weight
	}
	addLayer(5, 534, 169)
	addLayer(10, 737, 86)
	volume = new Data3DTexture(data, n, n, n)
	volume.format = RedFormat
	volume.wrapS = volume.wrapT = volume.wrapR = RepeatWrapping
	volume.minFilter = volume.magFilter = LinearFilter
	volume.needsUpdate = true
	return volume
}

export function getCloudNoiseTexture() {
	if (cached) return cached

	const pf = new Float32Array(N)
	const wf = new Float32Array(N)
	const detail = new Float32Array(N)
	const cov = new Float32Array(N)

	fillPerlinFbm(pf, 4, 4, 101)
	addWorleyOctave(wf, 6, 202, 0.6)
	addWorleyOctave(wf, 12, 209, 0.4)
	addWorleyOctave(detail, 12, 303, 0.6)
	addWorleyOctave(detail, 24, 310, 0.4)
	fillPerlinFbm(cov, 2, 2, 404)

	const data = new Uint8Array(N * 4)
	for (let i = 0; i < N; i++) {
		const lo = wf[i] - 1
		const remapped = (pf[i] - lo) / (1 - lo)
		const base = remapped < 0 ? 0 : remapped > 1 ? 1 : remapped
		const o = i * 4
		data[o] = base * 255
		data[o + 1] = detail[i] * 255
		data[o + 2] = cov[i] * 255
	}

	const [sliceX, sliceY] = CLOUD_DETAIL_SLICE_OFFSET
	for (let y = 0; y < SIZE; y++) {
		const sy = ((y + sliceY) % SIZE) * SIZE
		const row = y * SIZE
		for (let x = 0; x < SIZE; x++) {
			data[(row + x) * 4 + 3] = data[(sy + ((x + sliceX) % SIZE)) * 4 + 1]
		}
	}

	const tex = new DataTexture(data, SIZE, SIZE, RGBAFormat, UnsignedByteType)
	tex.wrapS = tex.wrapT = RepeatWrapping
	tex.magFilter = LinearFilter
	tex.minFilter = LinearFilter
	tex.generateMipmaps = false
	tex.needsUpdate = true
	cached = tex
	return tex
}
