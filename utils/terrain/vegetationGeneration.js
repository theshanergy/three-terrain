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
 * ensuring tree positions remain 100% stable across quadtree LOD splits/merges.
 *
 * Optimizations:
 * - O(1) root and 8×8 sub-block empty skipping (skips ocean/desert/alpine instantly).
 * - Direct Float32 pixel sampling against the owning root entry (zero Map/string overhead).
 * - Direct inline 4×4 TRS matrix writes (replaces Object3D Euler→Quaternion→Matrix4).
 */

const EMPTY_MATRICES = new Float32Array(0)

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

const generateCellVegetation = (
	cellX,
	cellZ,
	sampleCh,
	terrainHeightScale,
	waterHeight,
	config,
	typeIndex,
	minTileSize,
	slopeEps,
	needsSlope,
	scaledInv2Eps,
	densityMultiplier,
	buf
) => {
	const {
		scale,
		density,
		layerBlend = [],
		edgeScaleMin = 1,
		edgeScalePower = 1,
		radialScaleJitter = 0,
		heightScaleJitter = 0,
	} = config

	const halfCell = minTileSize * 0.5
	const minX = cellX - halfCell
	const minZ = cellZ - halfCell

	const gridX = Math.floor(cellX / minTileSize)
	const gridZ = Math.floor(cellZ / minTileSize)
	const cellSeed = hashCoords(gridX, gridZ, 88888 + typeIndex * 1000)
	const random = createSeededRandom(cellSeed)

	const cellArea = minTileSize * minTileSize
	const expectedCount = (density || 1.0) * densityMultiplier * (cellArea / 1000000)
	const targetCount = expectedCount * (0.8 + random() * 0.4)

	let count = Math.floor(targetCount)
	if (random() < targetCount - count) count++
	if (count === 0) return

	const startCount = buf.count
	const maxAttempts = count * 10
	let attempts = 0
	const scaleSpan = scale.max - scale.min
	const powerClamped = Math.max(0.001, edgeScalePower)

	while (buf.count - startCount < count && attempts < maxAttempts) {
		attempts++

		const vegX = minX + random() * minTileSize
		const vegZ = minZ + random() * minTileSize

		const normalizedHeight = sampleCh(vegX, vegZ, 0)
		if (normalizedHeight <= waterHeight) continue
		const vegY = normalizedHeight * terrainHeightScale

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

		const base = buf.count * 16
		if (base + 16 > buf.data.length) {
			const next = new Float32Array(buf.data.length * 2)
			next.set(buf.data)
			buf.data = next
		}
		writeTreeMatrix(buf.data, base, vegX, vegY, vegZ, rotY, scaleXZ, scaleY)
		buf.count++
	}
}

/**
 * Generate vegetation matrices for a quadtree tile.
 * Returns a Float32Array of flattened 4×4 matrices (16 floats per instance).
 */
export const generateVegetationForType = (node, terrain, vegetationTypeConfig, typeIndex, minTileSize, densityMultiplier = 1) => {
	const { centerX, centerZ, size } = node
	const { terrainSize, terrainHeightScale, waterHeight, getEntryForWorld, sampleChannel } = terrain

	// Fast root-level skip: if this root has zero forest suitability or is completely submerged, bail in O(1)
	const rootEntry = getEntryForWorld ? getEntryForWorld(centerX, centerZ) : null
	if (rootEntry) {
		if (!rootEntry.hasTrees || rootEntry.maxHeight <= waterHeight) {
			return EMPTY_MATRICES
		}
	}

	const slopeEps = terrainSize / 512
	const layerBlend = vegetationTypeConfig.layerBlend || []
	const needsSlope = layerBlend.some((c) => c.input === 'slope')
	const scaledInv2Eps = needsSlope ? terrainHeightScale / (2 * slopeEps) : 0

	// Direct sampler bound to the owning root's pixels (apron covers slopeEps = 8m past edges!)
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

	const initialCapacity = Math.max(16, Math.min(cellsPerSide * cellsPerSide * 2, 4096))
	const buf = { data: new Float32Array(initialCapacity * 16), count: 0 }

	for (let cx = 0; cx < cellsPerSide; cx++) {
		const cellX = minX + (cx + 0.5) * minTileSize
		const bx = rootEntry ? Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((cellX - rootOriginX) / blockWorld))) : 0

		for (let cz = 0; cz < cellsPerSide; cz++) {
			const cellZ = minZ + (cz + 0.5) * minTileSize

			// O(1) 256m sub-block occupancy skip for barren/submerged parts of the tile
			if (treeGrid) {
				const bz = Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((cellZ - rootOriginZ) / blockWorld)))
				const bIdx = bz * SUB_GRID_SIZE + bx
				if (!treeGrid[bIdx] || maxHeightGrid[bIdx] <= waterHeight) continue
			}

			generateCellVegetation(
				cellX,
				cellZ,
				sampleCh,
				terrainHeightScale,
				waterHeight,
				vegetationTypeConfig,
				typeIndex,
				minTileSize,
				slopeEps,
				needsSlope,
				scaledInv2Eps,
				densityMultiplier,
				buf
			)
		}
	}

	if (buf.count === 0) return EMPTY_MATRICES
	return buf.data.subarray(0, buf.count * 16)
}
