import { DataTexture, LinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three'

/**
 * Tileable 256×256 RGBA cloud noise generated on CPU at startup (exact port of offroadearth cloudNoise.ts).
 *   R: perlin-worley base shape
 *   G: worley edge detail
 *   B: low-frequency coverage variation
 *   A: G shifted by one height slice (37, 73 texels)
 */

export const CLOUD_NOISE_SIZE = 256
export const CLOUD_DETAIL_SLICE_OFFSET = [37, 73]
export const CLOUD_JITTER_SIZE = 128
export const CLOUD_JITTER_TEXTURE_PATH = `/assets/images/sky/cloud-jitter-${CLOUD_JITTER_SIZE}.png`
const SIZE = CLOUD_NOISE_SIZE

function hash(x, y, seed) {
	let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0
	h = Math.imul(h ^ (h >>> 13), 1274126177)
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const wrap = (v, period) => ((v % period) + period) % period

function perlin(u, v, period, seed) {
	const x0 = Math.floor(u)
	const y0 = Math.floor(v)
	const fx = u - x0
	const fy = v - y0
	const qx = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
	const qy = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
	const corners = [0, 0, 0, 0]
	for (let j = 0; j <= 1; j++) {
		for (let i = 0; i <= 1; i++) {
			const angle = hash(wrap(x0 + i, period), wrap(y0 + j, period), seed) * Math.PI * 2
			corners[j * 2 + i] = Math.cos(angle) * (fx - i) + Math.sin(angle) * (fy - j)
		}
	}
	const top = corners[0] + (corners[1] - corners[0]) * qx
	const bot = corners[2] + (corners[3] - corners[2]) * qx
	return (top + (bot - top) * qy) * 1.41
}

function perlinFbm(x01, y01, basePeriod, octaves, seed) {
	let sum = 0
	let amp = 0.5
	let norm = 0
	for (let o = 0; o < octaves; o++) {
		const p = basePeriod << o
		sum += amp * perlin(x01 * p, y01 * p, p, seed + o * 31)
		norm += amp
		amp *= 0.5
	}
	return Math.min(1, Math.max(0, (sum / norm) * 0.5 + 0.5))
}

function worley(u, v, period, seed) {
	const xi = Math.floor(u)
	const yi = Math.floor(v)
	let minD = 8
	for (let dy = -1; dy <= 1; dy++) {
		for (let dx = -1; dx <= 1; dx++) {
			const cx = xi + dx
			const cy = yi + dy
			const wx = wrap(cx, period)
			const wy = wrap(cy, period)
			const fx = cx + hash(wx, wy, seed)
			const fy = cy + hash(wx, wy, seed + 17)
			const d = (fx - u) * (fx - u) + (fy - v) * (fy - v)
			if (d < minD) minD = d
		}
	}
	return 1 - Math.min(1, Math.sqrt(minD))
}

function worleyFbm(x01, y01, basePeriod, seed) {
	return (
		worley(x01 * basePeriod, y01 * basePeriod, basePeriod, seed) * 0.6 +
		worley(x01 * basePeriod * 2, y01 * basePeriod * 2, basePeriod * 2, seed + 7) * 0.4
	)
}

const remap01 = (v, lo, hi) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)))

let cached = null

export function getCloudNoiseTexture() {
	if (cached) return cached

	const data = new Uint8Array(SIZE * SIZE * 4)
	for (let y = 0; y < SIZE; y++) {
		const v = y / SIZE
		for (let x = 0; x < SIZE; x++) {
			const u = x / SIZE
			const pf = perlinFbm(u, v, 4, 4, 101)
			const wf = worleyFbm(u, v, 6, 202)
			const base = remap01(pf, wf - 1, 1)
			const detail = worleyFbm(u, v, 12, 303)
			const coverage = perlinFbm(u, v, 2, 2, 404)
			const i = (y * SIZE + x) * 4
			data[i] = base * 255
			data[i + 1] = detail * 255
			data[i + 2] = coverage * 255
		}
	}

	const [sliceX, sliceY] = CLOUD_DETAIL_SLICE_OFFSET
	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const next = ((y + sliceY) % SIZE) * SIZE + ((x + sliceX) % SIZE)
			data[(y * SIZE + x) * 4 + 3] = data[next * 4 + 1]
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
