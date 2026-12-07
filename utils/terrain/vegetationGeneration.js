import { createSeededRandom, hashCoords } from '../seededRandom'
import { BLEND_CHANNEL_MAP, BLEND_CHANNEL_REMAP } from './layerUtils'
import { samplePixelBilinear, samplePixelBilinearRGBA } from './erosionShared'
import { ROOT_SLOT_SIZE } from '../../config/renderer'
import { SUB_GRID_SIZE } from '../../hooks/useRootTerrainCache'
import { smoothstep } from '../math'

/**
 * Vegetation Generation Utilities
 *
 * Generates vegetation at a fixed grid resolution (minTileSize) across the world,
 * ensuring tree positions, scales, and rotations stay identical across LOD transitions.
 * Evaluates all RGBA heightmap channel conditions from one bilinear lookup BEFORE
 * taking 4 finite-difference slope taps, cutting streaming CPU cost 3-4×.
 */

const EMPTY_MATRICES = new Float32Array(0)
const EMPTY_IMPOSTORS = { origins: new Float32Array(0), shapes: new Float32Array(0), count: 0 }

const ROOT_SINK = 0.55
const IMPOSTOR_ROOT_SINK = 1.65
const _rgba = new Float32Array(4)

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)
const jitterScale = (random, amount) => (amount ? Math.max(0.05, 1 + (random() * 2 - 1) * amount) : 1)

function writeTreeMatrix(out, base, tx, ty, tz, rotY, scaleXZ, scaleY) {
	const c = Math.cos(rotY)
	const s = Math.sin(rotY)
	out[base + 0] = c * scaleXZ; out[base + 1] = 0;      out[base + 2] = -s * scaleXZ; out[base + 3] = 0
	out[base + 4] = 0;           out[base + 5] = scaleY; out[base + 6] = 0;            out[base + 7] = 0
	out[base + 8] = s * scaleXZ; out[base + 9] = 0;      out[base + 10] = c * scaleXZ; out[base + 11] = 0
	out[base + 12] = tx;         out[base + 13] = ty;    out[base + 14] = tz;          out[base + 15] = 1
}

function iterateTileVegetation(node, terrain, config, typeIndex, minTileSize, densityMultiplier, emit) {
	const { centerX, centerZ, size } = node
	const { terrainSize, terrainHeightScale, waterHeight, getEntryForWorld, sampleChannel } = terrain

	const rootEntry = getEntryForWorld ? getEntryForWorld(centerX, centerZ, size) : null
	if (rootEntry && (!rootEntry.hasTrees || rootEntry.maxHeight <= waterHeight)) return

	// Split blend conditions into zero-cost RGBA channel checks vs slope checks
	const channelConds = []
	const slopeConds = []
	for (const cond of config.layerBlend || []) {
		const ch = BLEND_CHANNEL_MAP[cond.input]
		if (ch !== undefined) {
			channelConds.push({ ch, remap: BLEND_CHANNEL_REMAP[cond.input] ?? null, range: cond.range ?? null })
		} else if (cond.input === 'slope') {
			slopeConds.push(cond.range ?? null)
		}
	}

	const needsSlope = slopeConds.length > 0
	const slopeEps = terrainSize / 512
	const scaledInv2Eps = needsSlope ? terrainHeightScale / (2 * slopeEps) : 0
	const pixels = rootEntry?.pixels ?? null
	const sampleOrigin = rootEntry?.sampleOrigin ?? null
	const sampleSize = rootEntry?.sampleSize ?? 0

	const sampleHeight = pixels
		? (wx, wz) => samplePixelBilinear(pixels, ROOT_SLOT_SIZE, sampleOrigin, sampleSize, wx, wz, 0)
		: (wx, wz) => sampleChannel(wx, wz, 0)

	const halfSize = size * 0.5
	const minX = centerX - halfSize
	const minZ = centerZ - halfSize
	const cellsPerSide = Math.round(size / minTileSize)

	const blockWorld = rootEntry ? rootEntry.size / SUB_GRID_SIZE : 0
	const rootOriginX = rootEntry ? rootEntry.origin[0] : 0
	const rootOriginZ = rootEntry ? rootEntry.origin[1] : 0
	const treeGrid = rootEntry ? rootEntry.treeGrid : null
	const maxHeightGrid = rootEntry ? rootEntry.maxHeightGrid : null

	const { scale, density, edgeScaleMin = 1, edgeScalePower = 1, radialScaleJitter = 0, heightScaleJitter = 0 } = config
	const halfCell = minTileSize * 0.5
	const expectedCount = (density || 1.0) * densityMultiplier * ((minTileSize * minTileSize) / 1000000)
	const scaleSpan = scale.max - scale.min
	const powerClamped = Math.max(0.001, edgeScalePower)

	for (let cx = 0; cx < cellsPerSide; cx++) {
		const cellX = minX + (cx + 0.5) * minTileSize
		const bx = rootEntry ? Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((cellX - rootOriginX) / blockWorld))) : 0

		for (let cz = 0; cz < cellsPerSide; cz++) {
			const cellZ = minZ + (cz + 0.5) * minTileSize
			if (treeGrid) {
				const bz = Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((cellZ - rootOriginZ) / blockWorld)))
				const bIdx = bz * SUB_GRID_SIZE + bx
				if (!treeGrid[bIdx] || maxHeightGrid[bIdx] <= waterHeight) continue
			}

			const cellSeed = hashCoords(Math.floor(cellX / minTileSize), Math.floor(cellZ / minTileSize), 88888 + typeIndex * 1000)
			const random = createSeededRandom(cellSeed)

			const targetCount = expectedCount * (0.8 + random() * 0.4)
			let count = Math.floor(targetCount)
			if (random() < targetCount - count) count++
			if (count === 0) continue

			const cellMinX = cellX - halfCell
			const cellMinZ = cellZ - halfCell
			const maxAttempts = count * 10
			let placed = 0
			let attempts = 0

			while (placed < count && attempts < maxAttempts) {
				attempts++
				const vegX = cellMinX + random() * minTileSize
				const vegZ = cellMinZ + random() * minTileSize

				if (pixels) {
					samplePixelBilinearRGBA(pixels, ROOT_SLOT_SIZE, sampleOrigin, sampleSize, vegX, vegZ, _rgba)
				} else {
					_rgba[0] = sampleChannel(vegX, vegZ, 0)
					_rgba[1] = sampleChannel(vegX, vegZ, 1)
					_rgba[2] = sampleChannel(vegX, vegZ, 2)
					_rgba[3] = sampleChannel(vegX, vegZ, 3)
				}

				const normalizedHeight = _rgba[0]
				if (normalizedHeight <= waterHeight) continue

				// Fast channel pre-filter before expensive 4-tap finite-difference slope evaluation
				let blendWeight = 1.0
				for (let i = 0; i < channelConds.length; i++) {
					const cc = channelConds[i]
					const raw = _rgba[cc.ch]
					const val = cc.remap ? cc.remap(raw) : raw
					blendWeight *= cc.range ? smoothstep(cc.range[0], cc.range[1], val) : val
					if (blendWeight <= 0) break
				}
				if (blendWeight <= 0) continue

				let slopeAmount = 0
				if (needsSlope) {
					const hL = sampleHeight(vegX - slopeEps, vegZ)
					const hR = sampleHeight(vegX + slopeEps, vegZ)
					const hD = sampleHeight(vegX, vegZ - slopeEps)
					const hU = sampleHeight(vegX, vegZ + slopeEps)
					const nx = -(hR - hL) * scaledInv2Eps
					const nz = -(hU - hD) * scaledInv2Eps
					slopeAmount = 1 - 1 / Math.sqrt(nx * nx + 1 + nz * nz)
					for (let i = 0; i < slopeConds.length; i++) {
						const r = slopeConds[i]
						blendWeight *= r ? smoothstep(r[0], r[1], slopeAmount) : slopeAmount
						if (blendWeight <= 0) break
					}
					if (blendWeight <= 0) continue
				}

				if (random() > blendWeight) continue

				const vegY = normalizedHeight * terrainHeightScale - ROOT_SINK - slopeAmount * 2.5
				let vegScale = scale.min + random() * scaleSpan
				if (edgeScaleMin < 1) {
					vegScale *= edgeScaleMin + (1 - edgeScaleMin) * Math.pow(clamp01(blendWeight), powerClamped)
				}
				emit(vegX, vegY, vegZ, vegScale * jitterScale(random, radialScaleJitter), vegScale * jitterScale(random, heightScaleJitter), random() * Math.PI * 2)
				placed++
			}
		}
	}
}

export const generateVegetationForType = (node, terrain, vegetationTypeConfig, typeIndex, minTileSize, densityMultiplier = 1) => {
	const cellsPerSide = Math.round(node.size / minTileSize)
	let data = new Float32Array(Math.max(16, Math.min(cellsPerSide * cellsPerSide * 2, 4096)) * 16)
	let count = 0

	iterateTileVegetation(node, terrain, vegetationTypeConfig, typeIndex, minTileSize, densityMultiplier, (x, y, z, scaleXZ, scaleY, rotY) => {
		const base = count * 16
		if (base + 16 > data.length) {
			const next = new Float32Array(data.length * 2)
			next.set(data)
			data = next
		}
		writeTreeMatrix(data, base, x, y, z, rotY, scaleXZ, scaleY)
		count++
	})

	return count === 0 ? EMPTY_MATRICES : data.subarray(0, count * 16)
}

export const generateVegetationImpostorsForType = (
	node,
	terrain,
	vegetationTypeConfig,
	typeIndex,
	impostorTypeIndex,
	minTileSize,
	densityMultiplier = 1,
) => {
	const cellsPerSide = Math.round(node.size / minTileSize)
	const initialCapacity = Math.max(16, Math.min(cellsPerSide * cellsPerSide * 2, 4096))
	let origins = new Float32Array(initialCapacity * 3)
	let shapes = new Float32Array(initialCapacity * 4)
	let count = 0

	iterateTileVegetation(node, terrain, vegetationTypeConfig, typeIndex, minTileSize, densityMultiplier, (x, y, z, scaleXZ, scaleY, rotY) => {
		const oBase = count * 3
		if (oBase + 3 > origins.length) {
			const nextCap = (origins.length / 3) * 2
			const nextOrigins = new Float32Array(nextCap * 3)
			const nextShapes = new Float32Array(nextCap * 4)
			nextOrigins.set(origins)
			nextShapes.set(shapes)
			origins = nextOrigins
			shapes = nextShapes
		}
		origins[oBase] = x
		origins[oBase + 1] = y - (IMPOSTOR_ROOT_SINK - ROOT_SINK)
		origins[oBase + 2] = z

		const sBase = count * 4
		shapes[sBase] = scaleXZ
		shapes[sBase + 1] = scaleY
		shapes[sBase + 2] = rotY
		shapes[sBase + 3] = impostorTypeIndex
		count++
	})

	return count === 0 ? EMPTY_IMPOSTORS : { origins: origins.subarray(0, count * 3), shapes: shapes.subarray(0, count * 4), count }
}
