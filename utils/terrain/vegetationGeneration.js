import { Object3D, Matrix4 } from 'three'
import { createSeededRandom, hashCoords } from '../seededRandom'
import { BLEND_CHANNEL_MAP, BLEND_CHANNEL_REMAP } from '../../config/terrain'

/**
 * Vegetation Generation Utilities
 *
 * Generates vegetation at a FIXED grid resolution (minTileSize) across the world.
 * This ensures vegetation positions are stable regardless of terrain LOD.
 *
 * Each minimum-size cell gets its own deterministic set of vegetation.
 * Larger tiles simply collect vegetation from all the cells they contain.
 */

// Pre-allocated scratch object for matrix generation
const _scratchDummy = new Object3D()

// Pre-allocated matrix pool to avoid per-instance Matrix4.clone() allocations
const MATRIX_POOL_SOFT_CAP = 4096
let _matrixPool = []
let _matrixPoolIndex = 0

function resetMatrixPool() {
	// Trim pool back to the soft cap if it grew during a peak-load frame
	if (_matrixPool.length > MATRIX_POOL_SOFT_CAP) {
		_matrixPool.length = MATRIX_POOL_SOFT_CAP
	}
	_matrixPoolIndex = 0
}

function acquireMatrix() {
	if (_matrixPoolIndex >= _matrixPool.length) {
		_matrixPool.push(new Matrix4())
	}
	return _matrixPool[_matrixPoolIndex++]
}

// GLSL-equivalent smoothstep for CPU blend evaluation
function smoothstep(a, b, x) {
	if (a === b) return x >= a ? 1 : 0
	const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
	return t * t * (3 - 2 * t)
}

// Evaluate a layer's blend weight at a world position, mirroring the GPU material shader.
// Multiplies all blend conditions; returns 0–1.
function computeLayerBlendWeight(worldX, worldZ, layerBlend, sampleChannel, slopeAmount) {
	let weight = 1.0
	for (const cond of layerBlend) {
		let value
		const channel = BLEND_CHANNEL_MAP[cond.input]
		if (channel !== undefined) {
			const raw = sampleChannel(worldX, worldZ, channel)
			const remap = BLEND_CHANNEL_REMAP[cond.input]
			value = remap ? remap(raw) : raw
		} else if (cond.input === 'slope') {
			value = slopeAmount
		} else {
			// Skip view-dependent inputs (cameraDistance) and unknowns
			continue
		}
		if (cond.range) {
			weight *= smoothstep(cond.range[0], cond.range[1], value)
		} else {
			weight *= value
		}
	}
	return weight
}

/**
 * Generate vegetation for a single minimum-size cell.
 * This is the atomic unit - positions within a cell never change.
 *
 * Placement is governed by the parent terrain layer's blend weight (evaluated
 * on CPU from the same heightmap channels the GPU material shader uses).
 * The blend weight acts as a probabilistic gate: 0 → reject, 1 → accept,
 * intermediate values scale acceptance probability for natural density falloff.
 *
 * @param {number} cellX - Cell center X (world coordinates)
 * @param {number} cellZ - Cell center Z (world coordinates)
 * @param {Object} terrain - Terrain query functions from context
 * @param {Object} config - Vegetation type config (includes layerBlend from parent layer)
 * @param {number} typeIndex - Vegetation type index for seeding
 * @param {number} densityMultiplier - Global density scale factor
 * @returns {Array} Array of matrices for this cell
 */
const generateCellVegetation = (cellX, cellZ, terrain, config, typeIndex, minTileSize, slopeEps, densityMultiplier) => {
	const { sampleHeight, sampleChannel, terrainHeightScale, waterHeight } = terrain
	const { scale, density, layerBlend = [] } = config

	const matrices = []

	// Cell bounds
	const halfCell = minTileSize / 2
	const minX = cellX - halfCell
	const minZ = cellZ - halfCell

	// Deterministic seed based on cell grid position
	const gridX = Math.floor(cellX / minTileSize)
	const gridZ = Math.floor(cellZ / minTileSize)
	const cellSeed = hashCoords(gridX, gridZ, 88888 + typeIndex * 1000)
	const random = createSeededRandom(cellSeed)

	// Only compute slope derivatives if a blend condition actually uses slope
	const needsSlope = layerBlend.some((c) => c.input === 'slope')
	const scaledInv2Eps = needsSlope ? terrainHeightScale / (2 * slopeEps) : 0

	// Calculate expected count for this cell
	// density = items per square kilometer (1,000,000 sq m)
	// Each cell is 32m × 32m = 1,024 sq m
	const cellArea = minTileSize * minTileSize
	const expectedCount = (density || 1.0) * densityMultiplier * (cellArea / 1000000)

	// Add natural variation (±20%)
	const targetCount = expectedCount * (0.8 + random() * 0.4)

	// Stochastic rounding: pick floor or ceil with probability equal to the fractional part,
	// so the expected count is preserved even for fractional values.
	let count = Math.floor(targetCount)
	if (random() < targetCount - count) {
		count++
	}

	// Skip if no vegetation for this cell
	if (count === 0) return matrices

	// Try to place vegetation (max 10 attempts per item)
	const maxAttempts = count * 10
	let attempts = 0

	while (matrices.length < count && attempts < maxAttempts) {
		attempts++

		// Random position within cell
		const vegX = minX + random() * minTileSize
		const vegZ = minZ + random() * minTileSize

		const normalizedHeight = sampleHeight(vegX, vegZ)
		if (normalizedHeight <= waterHeight) continue
		const vegY = normalizedHeight * terrainHeightScale

		// Compute slope only if a blend condition needs it
		let slopeAmount = 0
		if (needsSlope) {
			const hL = sampleHeight(vegX - slopeEps, vegZ)
			const hR = sampleHeight(vegX + slopeEps, vegZ)
			const hD = sampleHeight(vegX, vegZ - slopeEps)
			const hU = sampleHeight(vegX, vegZ + slopeEps)
			const nx = -(hR - hL) * scaledInv2Eps
			const nz = -(hU - hD) * scaledInv2Eps
			const normalY = 1 / Math.sqrt(nx * nx + 1 + nz * nz)
			slopeAmount = 1 - normalY
		}

		// Evaluate parent layer's blend weight — single source of truth for placement.
		// The blend weight mirrors the GPU material shader's layer compositing.
		const blendWeight = computeLayerBlendWeight(vegX, vegZ, layerBlend, sampleChannel, slopeAmount)
		if (blendWeight <= 0 || random() > blendWeight) continue

		// Random scale and rotation
		const vegScale = scale.min + random() * (scale.max - scale.min)
		const rotY = random() * Math.PI * 2

		_scratchDummy.position.set(vegX, vegY, vegZ)
		_scratchDummy.rotation.set(0, rotY, 0)
		_scratchDummy.scale.setScalar(vegScale)
		_scratchDummy.updateMatrix()
		const mat = acquireMatrix()
		mat.copy(_scratchDummy.matrix)
		matrices.push(mat)
	}

	return matrices
}

/**
 * Generate vegetation matrices for a terrain tile.
 *
 * Iterates over all minimum-size cells within the tile bounds and
 * collects vegetation from each cell. This ensures positions are
 * stable regardless of tile LOD.
 *
 * Returns a Float32Array of flattened 4×4 matrices (16 floats per instance)
 * suitable for caching and direct use with InstancedMesh.setMatrixAt.
 *
 * @param {Object} node - Quadtree node (tile) with centerX, centerZ, size
 * @param {Object} terrain - Terrain query functions from context
 * @param {Object} vegetationTypeConfig - Configuration for this vegetation type
 * @param {number} typeIndex - Index of this vegetation type (used for seeding)
 * @param {number} minTileSize - Minimum tile size in world units
 * @param {number} [densityMultiplier=1] - Global density scale factor
 * @returns {Float32Array} Flattened matrix data (n * 16 floats)
 */
export const generateVegetationForType = (node, terrain, vegetationTypeConfig, typeIndex, minTileSize, densityMultiplier = 1) => {
	const { centerX, centerZ, size } = node

	const slopeEps = terrain.terrainSize / 512
	resetMatrixPool()

	// Calculate tile bounds
	const halfSize = size / 2
	const minX = centerX - halfSize
	const minZ = centerZ - halfSize

	// Calculate how many cells this tile contains
	const cellsPerSide = Math.round(size / minTileSize)

	// Collect matrices from all cells
	const matrices = []
	for (let cx = 0; cx < cellsPerSide; cx++) {
		for (let cz = 0; cz < cellsPerSide; cz++) {
			const cellX = minX + (cx + 0.5) * minTileSize
			const cellZ = minZ + (cz + 0.5) * minTileSize
			const cellMatrices = generateCellVegetation(cellX, cellZ, terrain, vegetationTypeConfig, typeIndex, minTileSize, slopeEps, densityMultiplier)
			for (let i = 0; i < cellMatrices.length; i++) {
				matrices.push(cellMatrices[i])
			}
		}
	}

	// Serialize to Float32Array so the result is self-contained and cache-safe
	// (the matrix pool used internally will be reused on the next call)
	const result = new Float32Array(matrices.length * 16)
	for (let i = 0; i < matrices.length; i++) {
		result.set(matrices[i].elements, i * 16)
	}
	return result
}
