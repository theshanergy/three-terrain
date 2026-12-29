import { WIND } from '../../config/environment.js'
import { BLEND_CHANNEL_MAP, BLEND_CHANNEL_REMAP } from './layerUtils.js'
import { sampleMoisture } from './climate.js'
import { basinAt } from './basins.js'
import { ROOT_SLOT_SIZE } from '../../config/renderer.js'
import { smoothstep } from '../math.js'

// Independent of quadtree depth and split factor. A stem has the same position,
// age, and lean whether rendered by a mesh, reflection or shadow impostor.
export const PATCH_SIZE = 256
// Last float packs the atlas row and two half-intervals for lean.
// The upper half marks recruits. Mature, wind-stunted trees can be shorter
// than a sapling, so height or species alone cannot determine visibility.
export const STEM_STRIDE = 7 // origin xyz, width, height, signed yaw, atlas row + (recruit + lean) / 2
const CELL = 32
const MAX_DENSITY_SCALE = 2.34
const EMPTY = new Float32Array(0)

function random(key) {
	key = Math.imul(key ^ (key >>> 16), 0x7feb352d)
	key = Math.imul(key ^ (key >>> 15), 0x846ca68b)
	return ((key ^ (key >>> 16)) >>> 0) / 4294967296
}

// The terrain's far-field canopy uses the same clonal field as the stems.
const forestSeed = worldSeed => Math.imul(worldSeed, 1013904223)
export const getGroveSeed = worldSeed => (forestSeed(worldSeed) + 1877) | 0

const keyAt = (x, z, seed) => Math.imul(x, 374761393) + Math.imul(z, 668265263) + seed

function standNoise(x, z, seed) {
	const ix = Math.floor(x)
	const iz = Math.floor(z)
	const u = smoothstep(0, 1, x - ix)
	const v = smoothstep(0, 1, z - iz)
	const a = random(keyAt(ix, iz, seed))
	const b = random(keyAt(ix + 1, iz, seed))
	const c = random(keyAt(ix, iz + 1, seed))
	const d = random(keyAt(ix + 1, iz + 1, seed))
	return (a + u * (b - a)) * (1 - v) + (c + u * (d - c)) * v
}

// Species on the same carrier layer compete for the same sites. Compile the
// terrain tests once, so a site needs just four texture samples for all species.
export function prepareStands(models) {
	const layers = new Map()
	for (const model of models) {
		if (!model || model.definition.density <= 0) continue
		const { layerBlend = [], density = 1 } = model.definition
		const key = JSON.stringify(layerBlend)
		if (!layers.has(key)) {
			const tests = layerBlend.map(({ input, range }) => ({
				channel: input === 'slope' ? 4 : BLEND_CHANNEL_MAP[input],
				remap: BLEND_CHANNEL_REMAP[input], range,
			})).filter(test => test.channel !== undefined)
			layers.set(key, { tests, species: [], density: 0 })
		}
		const layer = layers.get(key)
		layer.species.push(model)
		layer.density += density + (model.definition.groveDensity ?? 0)
	}
	return [...layers.values()]
}

// Bilinear RGBA and its height gradient, using the atlas apron at boundaries.
function sampleSite(out, entry, x, z, heightScale) {
	const pixels = entry.pixels
	const scale = ROOT_SLOT_SIZE / entry.sampleSize
	const px = (x - entry.sampleOrigin[0]) * scale - 0.5
	const pz = (z - entry.sampleOrigin[1]) * scale - 0.5
	const ix = Math.floor(px), iz = Math.floor(pz)
	const u = px - ix, v = pz - iz
	const a = (iz * ROOT_SLOT_SIZE + ix) * 4
	const b = a + ROOT_SLOT_SIZE * 4
	for (let i = 0; i < 4; ++i) {
		const r = pixels[a + i] * (1 - u) + pixels[a + i + 4] * u
		const s = pixels[b + i] * (1 - u) + pixels[b + i + 4] * u
		out[i] = r * (1 - v) + s * v
	}
	const dx = (pixels[a + 4] - pixels[a]) * (1 - v) + (pixels[b + 4] - pixels[b]) * v
	const dz = (pixels[b] - pixels[a]) * (1 - u) + (pixels[b + 4] - pixels[a + 4]) * u
	out[4] = 1 - 1 / Math.sqrt(1 + (dx * dx + dz * dz) * (heightScale * scale) ** 2)
	out[5] = Math.round(px)
	out[6] = Math.round(pz)
}

// Store only the two values needed by the terrain shader's distance blend:
// fine surface y for the camera distance, and the change in bed elevation.
// The embed depth already present in each coarse stem remains unchanged.
export function rootOffsets(stems, coarse, fine, { terrainHeightScale, waterHeight }) {
	const pairs = new Float32Array(2 * stems.length / STEM_STRIDE)
	const site = new Float64Array(7)
	for (let k = 0, i = 0; k < stems.length; k += STEM_STRIDE, i += 2) {
		const x = stems[k], z = stems[k + 2]
		sampleSite(site, coarse, x, z, terrainHeightScale)
		const base = site[0]
		sampleSite(site, fine, x, z, terrainHeightScale)
		pairs[i] = Math.max(waterHeight, site[0]) * terrainHeightScale
		pairs[i + 1] = (site[0] - base) * terrainHeightScale
	}
	return pairs
}

// A nearly level texel above a cliff can still belong to a narrow pinnacle.
// Compare real terrain support at the root spread and the stand scale. A
// continuous steep hillside has an uphill side, a rocky stack drops away on
// opposite sides. Clamping a tap to the apron avoids sampling a different root.
function supported(site, pixels, near, far, heightScale, waterHeight, maxDrop = 19) {
	const x = site[5], z = site[6]
	const stride = ROOT_SLOT_SIZE
	const last = stride - 1
	const base = (z * stride + x) * 4
	const h = pixels[base]
	const step = near * 4
	const edge = Math.min(
		pixels[base - Math.min(x * 4, step)],
		pixels[base + Math.min((last - x) * 4, step)],
		pixels[base - Math.min(z * 4, step) * stride],
		pixels[base + Math.min((last - z) * 4, step) * stride],
	)
	if ((h - edge) * heightScale > 11.5) return false
	const left = Math.max(0, x - far), right = Math.min(last, x + far)
	const top = Math.max(0, z - far) * stride, bottom = Math.min(last, z + far) * stride
	// Do not count submerged rock as support for a low, isolated islet.
	const min = Math.max(waterHeight + 2 / heightScale, h - maxDrop / heightScale)
	if (pixels[(z * stride + left) * 4] < min && pixels[(z * stride + right) * 4] < min) return false
	if (pixels[(top + x) * 4] < min && pixels[(bottom + x) * 4] < min) return false
	if (pixels[(top + left) * 4] < min && pixels[(bottom + right) * 4] < min) return false
	if (pixels[(bottom + left) * 4] < min && pixels[(top + right) * 4] < min) return false
	return true
}

// Test sea exposure at a scale wider than the stand itself. Forested
// valley floors can have almost identical heights and tree suitability.
function coastalExposure(site, pixels, radius, water) {
	const x = site[5], z = site[6]
	const w = ROOT_SLOT_SIZE
	const left = Math.max(0, x - radius), right = Math.min(w - 1, x + radius)
	const top = Math.max(0, z - radius) * w, bottom = Math.min(w - 1, z + radius) * w
	const sea = (pixels[(z * w + left) * 4] < water) + (pixels[(z * w + right) * 4] < water) +
		(pixels[(top + x) * 4] < water) + (pixels[(bottom + x) * 4] < water) +
		(pixels[(top + left) * 4] < water) + (pixels[(bottom + right) * 4] < water) +
		(pixels[(top + right) * 4] < water) + (pixels[(bottom + left) * 4] < water)
	return smoothstep(1, 4, sea)
}

function gapNoise(x, z, seed) {
	return standNoise((x + 0.27 * z) / 41, (z - 0.27 * x) / 67, seed + 563)
}

function habitatWeight(site, tests) {
	let weight = 1
	for (let i = 0; i < tests.length; ++i) {
		const { channel, remap, range } = tests[i]
		const v = remap ? remap(site[channel]) : site[channel]
		weight *= range ? smoothstep(range[0], range[1], v) : v
		if (weight <= 0) return 0
	}
	return Math.min(1, weight)
}

function chooseSpecies(species, weights, clone, age, exposure, chance, young) {
	let total = 0
	for (let i = 0; i < species.length; ++i) {
		const { density = 1, habit } = species[i].definition
		let weight
		if (young) {
			weight = habit === 'recruit' ? 1 + exposure : 0
		} else switch (habit) {
			case 'snag': weight = 0.25 + 6 * smoothstep(0.72, 0.94, age); break
			case 'recruit': weight = 0.35 + (1 - age) ** 2 * 4 + exposure * 3; break
			default: weight = (1 - 0.90 * clone) * (0.45 + 0.90 * age)
		}
		total += density * weight
		// The smaller pine also fills sheltered groves among the tall trees.
		if (!young && species[i].definition.groveDensity) total += species[i].definition.groveDensity * clone * clone * 16
		weights[i] = total
	}
	if (!total) return null
	const roll = chance * total
	for (let i = 0; i < species.length; ++i) if (roll < weights[i]) return species[i]
	return null
}

export function populatePatch(minX, minZ, entry, stands, settings, recruit = true) {
	const { worldSeed, terrainHeightScale, waterHeight, vegetationDensity } = settings
	if (!entry.hasTrees || entry.maxHeight <= waterHeight || vegetationDensity <= 0) return EMPTY

	const seed = forestSeed(worldSeed)
	const groveSeed = getGroveSeed(worldSeed)
	const moisture = sampleMoisture(minX + PATCH_SIZE / 2, minZ + PATCH_SIZE / 2, settings)
	const blocks = Math.sqrt(entry.treeGrid.length)
	const invBlock = blocks / entry.size
	const site = new Float64Array(7)
	const near = Math.max(1, Math.round(16 * ROOT_SLOT_SIZE / entry.sampleSize))
	const far = Math.max(1, Math.round(60 * ROOT_SLOT_SIZE / entry.sampleSize))
	const headland = entry.minHeight >= waterHeight ? 0 : Math.max(1, Math.round(128 * ROOT_SLOT_SIZE / entry.sampleSize))
	const shoreFar = Math.max(1, Math.round(48 * ROOT_SLOT_SIZE / entry.sampleSize))
	let data = EMPTY
	let offset = 0

	for (let layer = 0; layer < stands.length; ++layer) {
		const { tests, species, density } = stands[layer]
		const weights = new Float64Array(species.length)
		const candidates = density * vegetationDensity * (CELL * CELL / 1e6) * MAX_DENSITY_SCALE
		for (let cz = minZ; cz < minZ + PATCH_SIZE; cz += CELL) {
			const row = Math.floor((cz - entry.origin[1]) * invBlock) * blocks
			for (let cx = minX; cx < minX + PATCH_SIZE; cx += CELL) {
				const block = row + Math.floor((cx - entry.origin[0]) * invBlock)
				if (!entry.treeGrid[block] || entry.maxHeightGrid[block] <= waterHeight) continue
				const cellKey = keyAt(cx / CELL, cz / CELL, seed + layer * 713)
				const count = Math.min(32, Math.floor(candidates + random(cellKey)))
				// Permute 4×4 jittered sites, avoiding coincident trunks and
				// keeping the same first N candidates as density is raised.
				const start = Math.floor(random(cellKey + 1) * 16)
				const step = Math.floor(random(cellKey + 2) * 8) * 2 + 1
				let limit = count
				for (let i = 0; i < limit; ++i) {
					const key = cellKey + 17 + i * 13
					const slot = (start + step * i) & 15
					let u = random(key), v = random(key + 1)
					// At the highest density a second pass uses the opposite
					// corner of each site to preserve trunk spacing.
					if (i >= 16) {
						u = 0.24 * u + (random(key - 16 * 13) < 0.5 ? 0.76 : 0)
						v = 0.24 * v + (random(key - 16 * 13 + 1) < 0.5 ? 0.76 : 0)
					}
					const x = cx + ((slot & 3) + 0.09 + 0.82 * u) * (CELL / 4)
					const z = cz + ((slot >> 2) + 0.09 + 0.82 * v) * (CELL / 4)
					sampleSite(site, entry, x, z, terrainHeightScale)
					if (site[0] <= waterHeight) continue
					if (entry.basins?.length) {
						const lake = basinAt(entry.basins, x, z)
						if (lake && site[0] <= lake.level + 1.6 / terrainHeightScale) continue
					}
					const cover = habitatWeight(site, tests)
					if (cover <= 0) continue

					// Cohorts share a disturbance history across hundreds of metres.
					// Smaller, oblique pine groves break up the canopy in mesic
					// low terrain. Wind-exposed ridges carry shorter conifers.
					const age = standNoise((x + 0.4 * z) / 220, (z - 0.4 * x) / 220, seed + 211)
					// A compact fringe on the sheltered shoulders of coastal bluffs.
					// Ease the salt/wind exposure on level river flats, where pines
					// can follow the water down to the valley floor.
					const aboveSea = (site[0] - waterHeight) * terrainHeightScale
					const low = aboveSea > 101 ? 0 : 1 - smoothstep(40, 90, aboveSea + (age - 0.5) * 21)
					const groveCover = headland > 0 && low > 0 && cover > 0.075
						? coastalExposure(site, entry.pixels, headland, waterHeight) * smoothstep(0.075, 0.53, cover) * smoothstep(0, 0.19, low)
						: 0
					if (i >= count && random(key + 12) >= groveCover) continue
					let shelf = 0
					if (!supported(site, entry.pixels, near, far, terrainHeightScale, waterHeight)) {
						// A broad shelf can carry a low wind-pruned grove. Keep the
						// full local cliff check and reject narrow exposed pinnacles.
						const drop = 19 + 16 * groveCover
						if (!low || !supported(site, entry.pixels, near, shoreFar, terrainHeightScale, waterHeight, drop)) continue
						shelf = smoothstep(101, 62, aboveSea)
					}
					const shore = low * (0.38 + 0.62 * smoothstep(0.004, 0.040, site[4]))
					// Continue the same site permutation only in sheltered shore
					// cells. Every extra stem must pass its own habitat and cliff
					// checks. Leave the spacing and seed sequence intact inland.
					if (limit === count && groveCover > 0.12) limit = Math.min(32, count * 3)
					const fringe = low * (1 - smoothstep(0.56, 0.94, cover))
					const shelter = fringe > 0 ? gapNoise(x, z, seed) : 0
					const thicket = Math.max(
						fringe * smoothstep(0.0, 0.18, cover) * smoothstep(0.33, 0.62, shelter),
						0.69 * shelf * smoothstep(0.03, 0.58, cover),
					)
					const exposure = smoothstep(0.069, 0.129, site[0] - waterHeight + (site[1] - 0.5) * 0.025)
					const grove = standNoise((x - 0.6 * z) / 103, (z + 0.6 * x) / 155, groveSeed)
					const clone = smoothstep(0.54, 0.73, grove + (0.4 - moisture) * 0.13) * (1 - exposure) * (1 - 0.48 * shore)
					const densityScale = (0.31 + 1.27 * age + 0.76 * clone) * (1 + 0.38 * shore)
					const stock = Math.max(
						Math.sqrt(cover) * densityScale * (1 - 0.58 * fringe) + 2.15 * thicket,
						1.94 * groveCover,
					)
					const young = random(key + 2) * MAX_DENSITY_SCALE > stock
					if (young && !recruit) continue
					// Recruitment uses unoccupied sites, with separate small
					// thickets in canopy gaps and along the forest margin.
					if (young) {
						const light = fringe > 0 ? shelter : gapNoise(x, z, seed)
						const gap = smoothstep(0.36, 0.72, light + 0.16 * (1 - cover) - 0.10 * age)
						if (random(key + 9) > (0.21 + gap * 0.65 + 0.10 * clone) * smoothstep(0, 0.17, cover)) continue
					}
					const wind = exposure + 0.8 * shore + 1.1 * thicket + 1.8 * groveCover
					const model = chooseSpecies(species, weights, clone * (1 - 0.92 * groveCover), age, wind, random(key + 3), young)
					if (!model) continue
					const def = model.definition
					const base = def.scale.min + random(key + 4) * (def.scale.max - def.scale.min)
					const edge = def.edgeScaleMin ?? 1
					let scale = base * (edge + (1 - edge) * Math.pow(cover, def.edgeScalePower ?? 1))
					const radial = 1 + (2 * random(key + 5) - 1) * (def.radialScaleJitter ?? 0)
					const vertical = 1 + (2 * random(key + 6) - 1) * (def.heightScaleJitter ?? 0)
					let width = radial * (1.15 - 0.19 * age + 0.16 * (1 - cover))
					const stature = Math.max(0.33, 1 - 0.39 * exposure - 0.31 * shore - 0.24 * thicket - 0.21 * shelf)
					let height = vertical * (0.81 + 0.31 * age) * stature
					let shade = 0.05 + 0.48 * random(key + 7) + 0.26 * (1 - age) + 0.17 * grove
					if (young) {
						const cohort = standNoise((x - z * 0.75) / 37, (z + x * 0.75) / 34, seed + 177)
						scale = 0.12 + 0.09 * cohort + 0.36 * random(key + 10) ** 2
						width = radial * (1.50 - 0.28 * cohort)
						height = vertical * (1 - 0.18 * exposure)
						shade = 0.20 + 0.63 * shade + 0.08 * random(key + 11)
					}

					// Salt and wind shorten the taller conifers most. Both mesh
					// and atlas lean along local Z with the sign of (shade - .5).
					if (!young && groveCover > 0) {
						if (def.habit !== 'recruit') height *= 1 - 0.41 * groveCover
						shade *= 1 - (0.22 + 0.21 * random(key + 11)) * groveCover
					}
					// Keep broad, salt-pruned crowns within a plausible aspect
					// ratio when exposure, shelf and thicket stresses overlap.
					if (low > 0) width = Math.min(width, height * (def.habit === 'recruit' ? 2.05 : 2.44))
					const turn = random(key + 8)
					let yaw = turn * Math.PI * 2
					if (groveCover > 0.55) {
						yaw = WIND.heading + (shade < 0.5 ? Math.PI : 0) + (turn - 0.5) * 1.35
						// Negative equivalents encode a stronger, permanent
						// prevailing-wind lean without adding instance data.
						yaw = (yaw + Math.PI * 2) % (Math.PI * 2) - Math.PI * 2
					}
					if (offset >= data.length) {
						const next = new Float32Array(Math.max(32 * STEM_STRIDE, data.length * 2))
						next.set(data)
						data = next
					}
					data[offset++] = x
					data[offset++] = site[0] * terrainHeightScale - 0.10 - site[4] * (2 + 2 * Math.min(1, scale))
					data[offset++] = z
					data[offset++] = scale * width
					data[offset++] = scale * height
					data[offset++] = yaw
					data[offset++] = model.row + (young ? 0.5 : 0) + 0.5 * shade
				}
			}
		}
	}
	return offset ? data.subarray(0, offset) : EMPTY
}
