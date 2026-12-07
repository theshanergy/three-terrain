// Terrain Quadtree LOD System
// Quadtree data structure for terrain level-of-detail management.
// Handles spatial subdivision, view-dependent refinement, and neighbor queries.

const ROOT_HASH_BIAS = 32768
const ROOT_HASH_STRIDE = 65536
const ROOT_TIER_STRIDE = ROOT_HASH_STRIDE * ROOT_HASH_STRIDE // 2^32

// Scratch output object for zero-allocation node bounds / SSE queries
const _nodeBounds = { minY: 0, maxY: 0, minAllowedSize: 32 }

/**
 * Represents a node in the terrain quadtree.
 * Each node covers a square region and can either:
 * - Render itself as a single tile (leaf)
 * - Subdivide into 4 child nodes (NW, NE, SW, SE)
 */
export class QuadtreeNode {
	/**
	 * @param {number} centerX - World X position of node center
	 * @param {number} centerZ - World Z position of node center
	 * @param {number} size - Width/height of this node's region
	 * @param {number} lod - Level of detail (0 = highest res/smallest tiles, MAX = lowest res/largest tiles)
	 */
	constructor(centerX, centerZ, size, lod) {
		this.centerX = centerX
		this.centerZ = centerZ
		this.size = size
		this.lod = lod
		this.children = null // null = leaf node, array = subdivided

		// Unique key for caching and identity
		this.key = `qt_${lod}_${Math.floor(centerX)}_${Math.floor(centerZ)}`
	}

	/**
	 * Squared Euclidean distance from viewerPos to this node's 3D AABB
	 * [centerX ± size/2] × [minY, maxY] × [centerZ ± size/2].
	 * Guarantees dist(viewer, vertex) >= distToAABB(viewer, node) for every vertex,
	 * which makes CDLOD vertex geomorphing mathematically consistent across LOD borders
	 * and preserves full detail on mountain peaks rising near camera altitude.
	 */
	getDistanceSq(viewerPos, minY = 0, maxY = 0) {
		const half = this.size * 0.5
		const minX = this.centerX - half
		const maxX = this.centerX + half
		const minZ = this.centerZ - half
		const maxZ = this.centerZ + half

		const dx = viewerPos.x < minX ? minX - viewerPos.x : viewerPos.x > maxX ? viewerPos.x - maxX : 0
		const dy = viewerPos.y < minY ? minY - viewerPos.y : viewerPos.y > maxY ? viewerPos.y - maxY : 0
		const dz = viewerPos.z < minZ ? minZ - viewerPos.z : viewerPos.z > maxZ ? viewerPos.z - maxZ : 0
		return dx * dx + dy * dy + dz * dz
	}

	/**
	 * Check if this node should subdivide based on 3D AABB distance and geometric error cutoff.
	 */
	shouldSubdivide(viewerPos, splitFactor, minSize, minY = 0, maxY = 0) {
		if (this.size <= minSize) return false
		const distSq = this.getDistanceSq(viewerPos, minY, maxY)
		const splitDist = this.size * splitFactor
		return distSq < splitDist * splitDist
	}

	/**
	 * Check if this node should merge (stop subdividing).
	 * Uses hysteresis to prevent thrashing at boundaries.
	 */
	shouldMerge(viewerPos, splitFactor, hysteresis, minY = 0, maxY = 0) {
		const distSq = this.getDistanceSq(viewerPos, minY, maxY)
		const mergeDist = this.size * splitFactor * hysteresis
		return distSq > mergeDist * mergeDist
	}

	/**
	 * Subdivide this node into 4 children.
	 */
	subdivide() {
		const halfSize = this.size * 0.5
		const quarterSize = halfSize * 0.5
		const childLod = this.lod - 1

		this.children = [
			new QuadtreeNode(this.centerX - quarterSize, this.centerZ + quarterSize, halfSize, childLod),
			new QuadtreeNode(this.centerX + quarterSize, this.centerZ + quarterSize, halfSize, childLod),
			new QuadtreeNode(this.centerX - quarterSize, this.centerZ - quarterSize, halfSize, childLod),
			new QuadtreeNode(this.centerX + quarterSize, this.centerZ - quarterSize, halfSize, childLod),
		]
	}

	/**
	 * Merge children back into this node (become a leaf).
	 */
	merge() {
		this.children = null
	}

	/**
	 * Update the quadtree based on viewer position and optional per-node 3D bounds/SSE query.
	 * Recursively subdivides or merges nodes as needed.
	 */
	update(viewerPos, splitFactor, hysteresis, baseMinSize, queryNodeBounds = null) {
		let minY = 0
		let maxY = 0
		let effectiveMinSize = baseMinSize

		if (queryNodeBounds) {
			queryNodeBounds(this, baseMinSize, _nodeBounds)
			minY = _nodeBounds.minY
			maxY = _nodeBounds.maxY
			effectiveMinSize = _nodeBounds.minAllowedSize
		}

		if (this.children) {
			if (this.size <= effectiveMinSize || this.shouldMerge(viewerPos, splitFactor, hysteresis, minY, maxY)) {
				this.merge()
			} else {
				for (let i = 0; i < 4; i++) {
					this.children[i].update(viewerPos, splitFactor, hysteresis, baseMinSize, queryNodeBounds)
				}
			}
		} else if (this.shouldSubdivide(viewerPos, splitFactor, effectiveMinSize, minY, maxY)) {
			this.subdivide()
			for (let i = 0; i < 4; i++) {
				this.children[i].update(viewerPos, splitFactor, hysteresis, baseMinSize, queryNodeBounds)
			}
		}
	}

	/**
	 * Collect all leaf nodes (nodes that should render).
	 * Also registers all nodes in a spatial map for neighbor lookup.
	 */
	collectLeaves(leaves = [], allNodes = new Map()) {
		allNodes.set(this.key, this)

		if (this.children) {
			for (let i = 0; i < 4; i++) {
				this.children[i].collectLeaves(leaves, allNodes)
			}
		} else {
			leaves.push(this)
		}

		return { leaves, allNodes }
	}
}

/**
 * Deep equality check for two edgeStitchInfo objects.
 */
export const edgeStitchEqual = (a, b) => {
	if (a === b) return true
	if (!a || !b) return false
	return (
		a.northRatio === b.northRatio &&
		a.southRatio === b.southRatio &&
		a.eastRatio === b.eastRatio &&
		a.westRatio === b.westRatio
	)
}

/**
 * Get edge stitching ratios for a quadtree leaf node.
 * Returns integer step ratios (1 = same/finer neighbor, 2/4/8 = coarser neighbor)
 * for north (+Z), south (-Z), east (+X), west (-X) edges across all nested tiers.
 */
export const getEdgeStitchInfo = (node, allNodes, minSize, tileResolution, maxNodeSize) => {
	const halfSize = node.size * 0.5
	const probeOffset = 1
	const baseStep = node.size / tileResolution

	let northRatio = 1
	let southRatio = 1
	let eastRatio = 1
	let westRatio = 1

	const checkEdge = (x, z) => {
		let checkSize = node.size * 2
		while (checkSize <= maxNodeSize) {
			const nodeX = Math.floor(x / checkSize) * checkSize + checkSize * 0.5
			const nodeZ = Math.floor(z / checkSize) * checkSize + checkSize * 0.5
			const lod = Math.round(Math.log2(checkSize / minSize))
			const neighbor = allNodes.get(`qt_${lod}_${Math.floor(nodeX)}_${Math.floor(nodeZ)}`)
			if (neighbor && !neighbor.children) {
				return Math.round(checkSize / node.size)
			}
			checkSize *= 2
		}
		return 1
	}

	northRatio = checkEdge(node.centerX, node.centerZ + halfSize + probeOffset)
	southRatio = checkEdge(node.centerX, node.centerZ - halfSize - probeOffset)
	eastRatio = checkEdge(node.centerX + halfSize + probeOffset, node.centerZ)
	westRatio = checkEdge(node.centerX - halfSize - probeOffset, node.centerZ)

	return {
		northRatio,
		southRatio,
		eastRatio,
		westRatio,
		north: { needsStitch: northRatio > 1, neighborStep: baseStep * northRatio },
		south: { needsStitch: southRatio > 1, neighborStep: baseStep * southRatio },
		east: { needsStitch: eastRatio > 1, neighborStep: baseStep * eastRatio },
		west: { needsStitch: westRatio > 1, neighborStep: baseStep * westRatio },
	}
}

// Allocation-free integer root ID for hot spatial queries (sampleHeight, grass, vegetation).
// Tier defaults to 0 so existing Tier-0 callers remain 100% compatible with zero collisions across tiers.
export const getRootIdFromGrid = (gridX, gridZ, tier = 0) =>
	tier * ROOT_TIER_STRIDE + (gridX + ROOT_HASH_BIAS) * ROOT_HASH_STRIDE + (gridZ + ROOT_HASH_BIAS)

export const getRootIdForWorld = (worldX, worldZ, rootSize, tier = 0) =>
	getRootIdFromGrid(Math.floor(worldX / rootSize), Math.floor(worldZ / rootSize), tier)

// Returns the integer root-grid coordinates for a world position.
export const getWorldRootGridCoords = (worldX, worldZ, rootSize) => ({
	x: Math.floor(worldX / rootSize),
	z: Math.floor(worldZ / rootSize),
})

const getRootKeyForOrigin = (originX, originZ, rootSize) => `root_${rootSize}_${Math.floor(originX)}_${Math.floor(originZ)}`

export const getRootKeyForWorld = (worldX, worldZ, rootSize) => {
	const originX = Math.floor(worldX / rootSize) * rootSize
	const originZ = Math.floor(worldZ / rootSize) * rootSize
	return getRootKeyForOrigin(originX, originZ, rootSize)
}

export const getRootDescriptorForGrid = (gridX, gridZ, size, tier = 0) => {
	const originX = gridX * size
	const originZ = gridZ * size
	return {
		id: getRootIdFromGrid(gridX, gridZ, tier),
		tier,
		gridX,
		gridZ,
		key: getRootKeyForOrigin(originX, originZ, size),
		origin: [originX, originZ],
		size,
	}
}

export const getRootDescriptorForWorld = (worldX, worldZ, rootSize, tier = 0) => {
	const gridX = Math.floor(worldX / rootSize)
	const gridZ = Math.floor(worldZ / rootSize)
	return getRootDescriptorForGrid(gridX, gridZ, rootSize, tier)
}

/**
 * Compute the guaranteed minimum world-space horizon radius covered by N nested
 * 6×6 tiers starting from baseRootSize.
 * Tier k has size S_k = baseRootSize * 2^k and guarantees at least 2*S_k margin
 * in every cardinal direction.
 */
export const getNestedHorizonRadius = (baseRootSize, tierCount) => {
	const clampedTiers = Math.max(1, Math.floor(tierCount))
	return baseRootSize * Math.pow(2, clampedTiers)
}
