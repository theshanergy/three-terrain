import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping } from 'three'
import { createSeededRandom } from '../seededRandom.js'

/**
 * Tileable [0, 1] 4-octave value-noise FBM texture with mipmaps.
 * Matches offroadearth's detail noise distribution so meadow dryness patches,
 * wildflower blooms, panicle clusters, and textureLod wind waves behave identically.
 */

let cached = null

export function getMeadowNoiseTexture(seed = 1337) {
	if (cached) return cached

	const size = 256
	const octaves = 4
	const data = new Uint8Array(size * size)
	const rand = createSeededRandom(seed)

	const values = new Float32Array(size * size)
	let amp = 1
	let cells = 8
	let norm = 0

	for (let o = 0; o < octaves; o++) {
		const lattice = new Float32Array(cells * cells)
		for (let i = 0; i < lattice.length; i++) lattice[i] = rand()
		const scale = cells / size
		for (let y = 0; y < size; y++) {
			const fy = y * scale
			const y0 = Math.floor(fy)
			const ty = fy - y0
			const sy = ty * ty * (3 - 2 * ty)
			const y1 = (y0 + 1) % cells
			for (let x = 0; x < size; x++) {
				const fx = x * scale
				const x0 = Math.floor(fx)
				const tx = fx - x0
				const sx = tx * tx * (3 - 2 * tx)
				const x1 = (x0 + 1) % cells
				const v00 = lattice[y0 * cells + x0]
				const v10 = lattice[y0 * cells + x1]
				const v01 = lattice[y1 * cells + x0]
				const v11 = lattice[y1 * cells + x1]
				const v = (v00 * (1 - sx) + v10 * sx) * (1 - sy) + (v01 * (1 - sx) + v11 * sx) * sy
				values[y * size + x] += v * amp
			}
		}
		norm += amp
		amp *= 0.5
		cells *= 2
	}

	for (let i = 0; i < values.length; i++) {
		data[i] = Math.round((values[i] / norm) * 255)
	}

	const texture = new DataTexture(data, size, size, RedFormat)
	texture.wrapS = texture.wrapT = RepeatWrapping
	texture.minFilter = LinearMipmapLinearFilter
	texture.magFilter = LinearFilter
	texture.generateMipmaps = true
	texture.needsUpdate = true
	cached = texture
	return texture
}

/**
 * CPU bilinear read of the same wrapped [0, 1] noise texture (used by groundRain puddle splashes).
 */
export function sampleMeadowNoise(u, v) {
	const image = getMeadowNoiseTexture().image
	const data = image.data
	const size = image.width
	let fx = u * size - 0.5
	let fy = v * size - 0.5
	fx -= Math.floor(fx / size) * size
	fy -= Math.floor(fy / size) * size
	const x0 = Math.floor(fx) % size
	const y0 = Math.floor(fy) % size
	const x1 = (x0 + 1) % size
	const y1 = (y0 + 1) % size
	const tx = fx - Math.floor(fx)
	const ty = fy - Math.floor(fy)
	const v00 = data[y0 * size + x0]
	const v10 = data[y0 * size + x1]
	const v01 = data[y1 * size + x0]
	const v11 = data[y1 * size + x1]
	return ((v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty) / 255
}
