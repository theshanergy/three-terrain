import { Object3D, Matrix4 } from 'three'
import { createSeededRandom, hashCoords } from '../seededRandom'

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
let _matrixPool = []
let _matrixPoolIndex = 0

function resetMatrixPool() {
	_matrixPoolIndex = 0
}

function acquireMatrix() {
	if (_matrixPoolIndex >= _matrixPool.length) {
		_matrixPool.push(new Matrix4())
	}
	return _matrixPool[_matrixPoolIndex++]
}

/**
 * Generate vegetation for a single minimum-size cell.
 * This is the atomic unit - positions within a cell never change.
 *
 * @param {number} cellX - Cell center X (world coordinates)
 * @param {number} cellZ - Cell center Z (world coordinates)
 * @param {Object} terrain - Terrain query functions from context
 * @param {Object} config - Vegetation type config
 * @param {number} typeIndex - Vegetation type index for seeding
 * @returns {Array} Array of matrices for this cell
 */
const generateCellVegetation = (cellX, cellZ, terrain, config, typeIndex, minTileSize, slopeEps) => {
	const { sampleHeight, terrainHeightScale } = terrain
	const { scale, slope, height, density } = config

	const dummy = _scratchDummy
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

	// Convert slope range to normal Y threshold
	const slopeMinNormalY = 1 - slope.max
	const slopeMaxNormalY = 1 - slope.min

	// Pre-compute scaled inverse for normal calculation:
	// folds terrainHeightScale into the constant so slope samples skip the per-sample multiply
	const scaledInv2Eps = terrainHeightScale / (2 * slopeEps)

	// Calculate expected count for this cell
	// density = items per square kilometer (1,000,000 sq m)
	// Each cell is 32m × 32m = 1,024 sq m
	const cellArea = minTileSize * minTileSize
	const expectedCount = (density || 1.0) * (cellArea / 1000000)

	// Add natural variation (±20%)
	const targetCount = expectedCount * (0.8 + random() * 0.4)

	// Use Poisson sampling to determine actual count
	// This handles fractional expectedCount values properly
	let count = Math.floor(targetCount)
	if (random() < targetCount - count) {
		count++ // Probabilistically round up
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

		const vegY = sampleHeight(vegX, vegZ) * terrainHeightScale
		if (vegY < height.min || vegY > height.max) continue

		// Slope check (inlined to avoid getNormal overhead)
		const hL = sampleHeight(vegX - slopeEps, vegZ)
		const hR = sampleHeight(vegX + slopeEps, vegZ)
		const hD = sampleHeight(vegX, vegZ - slopeEps)
		const hU = sampleHeight(vegX, vegZ + slopeEps)
		const nx = -(hR - hL) * scaledInv2Eps
		const nz = -(hU - hD) * scaledInv2Eps
		const normalY = 1 / Math.sqrt(nx * nx + 1 + nz * nz)
		if (normalY < slopeMinNormalY || normalY > slopeMaxNormalY) continue

		// Random scale and rotation
		const vegScale = scale.min + random() * (scale.max - scale.min)
		const rotY = random() * Math.PI * 2

		dummy.position.set(vegX, vegY, vegZ)
		dummy.rotation.set(0, rotY, 0)
		dummy.scale.setScalar(vegScale)
		dummy.updateMatrix()
		const mat = acquireMatrix()
		mat.copy(dummy.matrix)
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

	// Apply density multiplier to the config without mutating the original
	const effectiveConfig = densityMultiplier === 1 ? vegetationTypeConfig : { ...vegetationTypeConfig, density: vegetationTypeConfig.density * densityMultiplier }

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
			const cellMatrices = generateCellVegetation(cellX, cellZ, terrain, effectiveConfig, typeIndex, minTileSize, slopeEps)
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
