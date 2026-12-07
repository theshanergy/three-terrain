import { createSeededRandom, hashCoords } from '../seededRandom'
import { BLEND_CHANNEL_MAP, BLEND_CHANNEL_REMAP } from './layerUtils'
import { samplePixelBilinear } from './erosionShared'
import { ROOT_SLOT_SIZE } from '../../config/renderer'
import { SUB_GRID_SIZE } from '../../hooks/useRootTerrainCache'
import { smoothstep } from '../math'

/**
 * Vegetation Generation Utilities
 *
 * Generates vegetation at a FIXED grid resolution (minTileSize) across the world,
 * ensuring tree positions, scales, and rotations remain 100% identical across
 * quadtree LOD transitions (3D LOD0/1/2 meshes ↔ multi-angle impostor cards).
 */

const EMPTY_MATRICES = new Float32Array(0)
const EMPTY_IMPOSTORS = { origins: new Float32Array(0), shapes: new Float32Array(0), count: 0 }

// Sink trunk base below sampled ground so sloped terrain and coarse-LOD distant ridge
// silhouettes never expose floating roots.
const ROOT_SINK = 0.55
const IMPOSTOR_ROOT_SINK = 1.65

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)
const jitterScale = (random, amount) => {
	if (!amount) return 1
	return Math.max(0.05, 1 + (random() * 2 - 1) * amount)
}

function computeLayerBlendWeight(worldX, worldZ, layerBlend, sampleCh, slopeAmount) {
	let weight = 1.0
	for (let i = 0; i < layerBlend.length; i++) {
		const cond = layerBlend[i]
		let value
		const channel = BLEND_CHANNEL_MAP[cond.input]
		if (channel !== undefined) {
			const raw = sampleCh(worldX, worldZ, channel)
			const remap = BLEND_CHANNEL_REMAP[cond.input]
			value = remap ? remap(raw) : raw
		} else if (cond.input === 'slope') {
			value = slopeAmount
		} else {
			continue
		}
		weight *= cond.range ? smoothstep(cond.range[0], cond.range[1], value) : value
		if (weight <= 0) return 0
	}
	return weight
}

// Write a Y-rotation + (scaleXZ, scaleY, scaleXZ) + translation 4×4 matrix directly in column-major order.
function writeTreeMatrix(out, base, tx, ty, tz, rotY, scaleXZ, scaleY) {
	const c = Math.cos(rotY)
	const s = Math.sin(rotY)
	out[base + 0] = c * scaleXZ
	out[base + 1] = 0
	out[base + 2] = -s * scaleXZ
	out[base + 3] = 0

	out[base + 4] = 0
	out[base + 5] = scaleY
	out[base + 6] = 0
	out[base + 7] = 0

	out[base + 8] = s * scaleXZ
	out[base + 9] = 0
	out[base + 10] = c * scaleXZ
	out[base + 11] = 0

	out[base + 12] = tx
	out[base + 13] = ty
	out[base + 14] = tz
	out[base + 15] = 1
}

// Shared deterministic cell placement kernel — guarantees identical tree placement
// between 3D meshes (LOD 0/1/2) and multi-angle impostors (LOD 3+).
function iterateTileVegetation(node, terrain, config, typeIndex, minTileSize, densityMultiplier, emit) {
	const { centerX, centerZ, size } = node
	const { terrainSize, terrainHeightScale, waterHeight, getEntryForWorld, sampleChannel } = terrain

	const rootEntry = getEntryForWorld ? getEntryForWorld(centerX, centerZ, size) : null
	if (rootEntry && (!rootEntry.hasTrees || rootEntry.maxHeight <= waterHeight)) {
		return
	}

	const slopeEps = terrainSize / 512
	const layerBlend = config.layerBlend || []
	const needsSlope = layerBlend.some((c) => c.input === 'slope')
	const scaledInv2Eps = needsSlope ? terrainHeightScale / (2 * slopeEps) : 0

	const sampleCh = rootEntry
		? (wx, wz, ch) => samplePixelBilinear(rootEntry.pixels, ROOT_SLOT_SIZE, rootEntry.sampleOrigin, rootEntry.sampleSize, wx, wz, ch)
		: sampleChannel

	const halfSize = size * 0.5
	const minX = centerX - halfSize
	const minZ = centerZ - halfSize
	const cellsPerSide = Math.round(size / minTileSize)

	const blockWorld = rootEntry ? rootEntry.size / SUB_GRID_SIZE : 0
	const rootOriginX = rootEntry ? rootEntry.origin[0] : 0
	const rootOriginZ = rootEntry ? rootEntry.origin[1] : 0
	const treeGrid = rootEntry ? rootEntry.treeGrid : null
	const maxHeightGrid = rootEntry ? rootEntry.maxHeightGrid : null

	const {
		scale,
		density,
		edgeScaleMin = 1,
		edgeScalePower = 1,
		radialScaleJitter = 0,
		heightScaleJitter = 0,
	} = config
	const halfCell = minTileSize * 0.5
	const cellArea = minTileSize * minTileSize
	const expectedCount = (density || 1.0) * densityMultiplier * (cellArea / 1000000)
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

			const gridX = Math.floor(cellX / minTileSize)
			const gridZ = Math.floor(cellZ / minTileSize)
			const cellSeed = hashCoords(gridX, gridZ, 88888 + typeIndex * 1000)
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

				const normalizedHeight = sampleCh(vegX, vegZ, 0)
				if (normalizedHeight <= waterHeight) continue

				let slopeAmount = 0
				if (needsSlope) {
					const hL = sampleCh(vegX - slopeEps, vegZ, 0)
					const hR = sampleCh(vegX + slopeEps, vegZ, 0)
					const hD = sampleCh(vegX, vegZ - slopeEps, 0)
					const hU = sampleCh(vegX, vegZ + slopeEps, 0)
					const nx = -(hR - hL) * scaledInv2Eps
					const nz = -(hU - hD) * scaledInv2Eps
					const normalY = 1 / Math.sqrt(nx * nx + 1 + nz * nz)
					slopeAmount = 1 - normalY
				}
				const vegY = normalizedHeight * terrainHeightScale - ROOT_SINK - slopeAmount * 2.5

				const blendWeight = computeLayerBlendWeight(vegX, vegZ, layerBlend, sampleCh, slopeAmount)
				if (blendWeight <= 0 || random() > blendWeight) continue

				let vegScale = scale.min + random() * scaleSpan
				if (edgeScaleMin < 1) {
					const suitability = Math.pow(clamp01(blendWeight), powerClamped)
					vegScale *= edgeScaleMin + (1 - edgeScaleMin) * suitability
				}
				const scaleXZ = vegScale * jitterScale(random, radialScaleJitter)
				const scaleY = vegScale * jitterScale(random, heightScaleJitter)
				const rotY = random() * Math.PI * 2

				emit(vegX, vegY, vegZ, scaleXZ, scaleY, rotY)
				placed++
			}
		}
	}
}

/**
 * Generate flattened 4×4 matrices (16 floats per instance) for near/mid 3D tree LODs.
 */
export const generateVegetationForType = (node, terrain, vegetationTypeConfig, typeIndex, minTileSize, densityMultiplier = 1) => {
	const cellsPerSide = Math.round(node.size / minTileSize)
	const initialCapacity = Math.max(16, Math.min(cellsPerSide * cellsPerSide * 2, 4096))
	let data = new Float32Array(initialCapacity * 16)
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

	if (count === 0) return EMPTY_MATRICES
	return data.subarray(0, count * 16)
}

/**
 * Generate compact multi-angle impostor attributes for distant tiles (7 floats/tree):
 * origins: Float32Array (3 floats: x, y, z)
 * shapes:  Float32Array (4 floats: scaleXZ, scaleY, rotY, impostorTypeIndex)
 */
export const generateVegetationImpostorsForType = (
	node,
	terrain,
	vegetationTypeConfig,
	typeIndex,
	impostorTypeIndex,
	minTileSize,
	densityMultiplier = 1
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

	if (count === 0) return EMPTY_IMPOSTORS
	return {
		origins: origins.subarray(0, count * 3),
		shapes: shapes.subarray(0, count * 4),
		count,
	}
}
