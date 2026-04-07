// Terrain Quadtree LOD System
// Quadtree data structure for terrain level-of-detail management.
// Handles spatial subdivision, view-dependent refinement, and neighbor queries.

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

		// Unique key for React reconciliation
		this.key = `qt_${lod}_${Math.floor(centerX)}_${Math.floor(centerZ)}`
	}

	/**
	 * Calculate squared XZ distance from viewer to this node's center.
	 * Uses XZ-only distance — camera height is irrelevant for horizontal terrain LOD.
	 * Uses squared distance for performance (avoids sqrt).
	 */
	getDistanceSq(viewerPos) {
		const dx = viewerPos.x - this.centerX
		const dz = viewerPos.z - this.centerZ
		return dx * dx + dz * dz
	}

	/**
	 * Check if this node should subdivide based on distance to viewer.
	 * Uses squared distance for performance.
	 */
	shouldSubdivide(viewerPos, splitFactor, minSize) {
		// Don't subdivide if we're at minimum size
		if (this.size <= minSize) return false

		const distSq = this.getDistanceSq(viewerPos)

		// Split threshold based on node size
		const splitDist = this.size * splitFactor
		const splitDistSq = splitDist * splitDist

		return distSq < splitDistSq
	}

	/**
	 * Check if this node should merge (stop subdividing).
	 * Uses hysteresis to prevent popping at boundaries.
	 */
	shouldMerge(viewerPos, splitFactor, hysteresis) {
		const distSq = this.getDistanceSq(viewerPos)

		// Merge threshold is further than split threshold
		const mergeDist = this.size * splitFactor * hysteresis
		const mergeDistSq = mergeDist * mergeDist

		return distSq > mergeDistSq
	}

	/**
	 * Subdivide this node into 4 children.
	 */
	subdivide() {
		const halfSize = this.size / 2
		const quarterSize = halfSize / 2
		const childLod = this.lod - 1 // Children have higher resolution (lower LOD number)

		this.children = [
			// NW (negative X, positive Z)
			new QuadtreeNode(this.centerX - quarterSize, this.centerZ + quarterSize, halfSize, childLod),
			// NE (positive X, positive Z)
			new QuadtreeNode(this.centerX + quarterSize, this.centerZ + quarterSize, halfSize, childLod),
			// SW (negative X, negative Z)
			new QuadtreeNode(this.centerX - quarterSize, this.centerZ - quarterSize, halfSize, childLod),
			// SE (positive X, negative Z)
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
	 * Update the quadtree based on viewer position.
	 * Recursively subdivides or merges nodes as needed.
	 */
	update(viewerPos, splitFactor, hysteresis, minSize) {
		if (this.children) {
			// Already subdivided - check if we should merge
			if (this.shouldMerge(viewerPos, splitFactor, hysteresis)) {
				this.merge()
			} else {
				// Update children recursively
				for (const child of this.children) {
					child.update(viewerPos, splitFactor, hysteresis, minSize)
				}
			}
		} else {
			// Leaf node - check if we should subdivide
			if (this.shouldSubdivide(viewerPos, splitFactor, minSize)) {
				this.subdivide()
				// Immediately update new children
				for (const child of this.children) {
					child.update(viewerPos, splitFactor, hysteresis, minSize)
				}
			}
		}
	}

	/**
	 * Collect all leaf nodes (nodes that should render).
	 * Also registers all nodes in a spatial map for neighbor lookup.
	 */
	collectLeaves(leaves = [], allNodes = new Map()) {
		// Register this node in the spatial map for neighbor lookup
		allNodes.set(this.key, this)

		if (this.children) {
			// Not a leaf - collect from children
			for (const child of this.children) {
				child.collectLeaves(leaves, allNodes)
			}
		} else {
			// This is a leaf - add to render list
			leaves.push(this)
		}

		return { leaves, allNodes }
	}
}

/**
 * Deep equality check for two edgeStitchInfo objects.
 * Returns true if both objects have identical needsStitch and neighborStep for all four edges.
 *
 * @param {Object|null} a
 * @param {Object|null} b
 * @returns {boolean}
 */
export const edgeStitchEqual = (a, b) => {
	if (a === b) return true
	if (!a || !b) return false
	return (
		a.north.needsStitch === b.north.needsStitch &&
		a.south.needsStitch === b.south.needsStitch &&
		a.east.needsStitch === b.east.needsStitch &&
		a.west.needsStitch === b.west.needsStitch &&
		a.north.neighborStep === b.north.neighborStep &&
		a.south.neighborStep === b.south.neighborStep &&
		a.east.neighborStep === b.east.neighborStep &&
		a.west.neighborStep === b.west.neighborStep
	)
}

/**
 * Get edge stitching info for a quadtree node.
 * Checks if neighboring nodes are at a coarser LOD level.
 *
 * In a quadtree, a neighbor at a coarser level means we need to
 * interpolate our edge vertices to match their grid to avoid cracks.
 *
 * @param {QuadtreeNode} node - The node to check
 * @param {Map} allNodes - Map of all nodes by key
 * @param {number} minSize - Minimum tile size in world units
 * @param {number} tileResolution - Resolution of each tile
 * @param {number} rootSize - Maximum root chunk size in world units (upper bound for neighbor search)
 * @returns {Object} Edge stitching info for each direction
 */
export const getEdgeStitchInfo = (node, allNodes, minSize, tileResolution, rootSize) => {
	const edges = {
		north: { needsStitch: false, neighborStep: node.size / tileResolution },
		south: { needsStitch: false, neighborStep: node.size / tileResolution },
		east: { needsStitch: false, neighborStep: node.size / tileResolution },
		west: { needsStitch: false, neighborStep: node.size / tileResolution },
	}

	const halfSize = node.size / 2
	const probeOffset = 1 // Small offset outside our boundary

	// Probe points just outside each edge
	const probes = [
		{ edge: 'north', x: node.centerX, z: node.centerZ + halfSize + probeOffset },
		{ edge: 'south', x: node.centerX, z: node.centerZ - halfSize - probeOffset },
		{ edge: 'east', x: node.centerX + halfSize + probeOffset, z: node.centerZ },
		{ edge: 'west', x: node.centerX - halfSize - probeOffset, z: node.centerZ },
	]

	// Check each edge for coarser neighbors
	for (const { edge, x, z } of probes) {
		// Look for nodes at coarser levels (larger sizes) that contain this point.
		// Stop at rootSize: no node in allNodes can be larger than one root chunk.
		let checkSize = node.size * 2

		while (checkSize <= rootSize) {
			// Calculate which node at this size would contain the probe point
			const nodeX = Math.floor(x / checkSize) * checkSize + checkSize / 2
			const nodeZ = Math.floor(z / checkSize) * checkSize + checkSize / 2
			const lod = Math.log2(checkSize / minSize) // LOD based on tile size
			const neighborKey = `qt_${lod}_${Math.floor(nodeX)}_${Math.floor(nodeZ)}`

			// Check if this coarser node exists and is a leaf
			const neighbor = allNodes.get(neighborKey)
			if (neighbor && !neighbor.children) {
				// Found a coarser leaf neighbor - we need to stitch
				edges[edge].needsStitch = true
				edges[edge].neighborStep = checkSize / tileResolution
				break
			}

			checkSize *= 2
		}
	}

	return edges
}

const getRootOriginForWorld = (worldX, worldZ, rootSize) => ([
	Math.floor(worldX / rootSize) * rootSize,
	Math.floor(worldZ / rootSize) * rootSize,
])

// Returns the integer root-grid coordinates for a world position.
export const getWorldRootGridCoords = (worldX, worldZ, rootSize) => ({
	x: Math.floor(worldX / rootSize),
	z: Math.floor(worldZ / rootSize),
})

const getRootKeyForOrigin = (originX, originZ, rootSize) => `root_${rootSize}_${Math.floor(originX)}_${Math.floor(originZ)}`

// Fast path: returns only the cache key string — no object/array allocation.
// Used on hot paths (sampleHeight/sampleChannel) that are called thousands of times per tile.
export const getRootKeyForWorld = (worldX, worldZ, rootSize) => {
	const originX = Math.floor(worldX / rootSize) * rootSize
	const originZ = Math.floor(worldZ / rootSize) * rootSize
	return getRootKeyForOrigin(originX, originZ, rootSize)
}

export const getRootDescriptorForWorld = (worldX, worldZ, rootSize) => {
	const [originX, originZ] = getRootOriginForWorld(worldX, worldZ, rootSize)
	return {
		key: getRootKeyForOrigin(originX, originZ, rootSize),
		origin: [originX, originZ],
		size: rootSize,
	}
}
