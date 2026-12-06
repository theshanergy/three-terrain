// Terrain Quadtree LOD System
// Quadtree data structure for terrain level-of-detail management.
// Handles spatial subdivision, view-dependent refinement, and neighbor queries.

const ROOT_HASH_BIAS = 32768
const ROOT_HASH_STRIDE = 65536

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
	 * Calculate squared XZ distance from viewer to this node's center.
	 * Uses XZ-only distance — camera height is irrelevant for horizontal terrain LOD.
	 */
	getDistanceSq(viewerPos) {
		const dx = viewerPos.x - this.centerX
		const dz = viewerPos.z - this.centerZ
		return dx * dx + dz * dz
	}

	/**
	 * Check if this node should subdivide based on distance to viewer.
	 */
	shouldSubdivide(viewerPos, splitFactor, minSize) {
		if (this.size <= minSize) return false
		const distSq = this.getDistanceSq(viewerPos)
		const splitDist = this.size * splitFactor
		return distSq < splitDist * splitDist
	}

	/**
	 * Check if this node should merge (stop subdividing).
	 * Uses hysteresis to prevent popping at boundaries.
	 */
	shouldMerge(viewerPos, splitFactor, hysteresis) {
		const distSq = this.getDistanceSq(viewerPos)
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
	 * Update the quadtree based on viewer position.
	 * Recursively subdivides or merges nodes as needed.
	 */
	update(viewerPos, splitFactor, hysteresis, minSize) {
		if (this.children) {
			if (this.shouldMerge(viewerPos, splitFactor, hysteresis)) {
				this.merge()
			} else {
				for (let i = 0; i < 4; i++) {
					this.children[i].update(viewerPos, splitFactor, hysteresis, minSize)
				}
			}
		} else if (this.shouldSubdivide(viewerPos, splitFactor, minSize)) {
			this.subdivide()
			for (let i = 0; i < 4; i++) {
				this.children[i].update(viewerPos, splitFactor, hysteresis, minSize)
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
 * for north (+Z), south (-Z), east (+X), west (-X) edges.
 */
export const getEdgeStitchInfo = (node, allNodes, minSize, tileResolution, rootSize) => {
	const halfSize = node.size * 0.5
	const probeOffset = 1
	const baseStep = node.size / tileResolution

	let northRatio = 1
	let southRatio = 1
	let eastRatio = 1
	let westRatio = 1

	const checkEdge = (x, z) => {
		let checkSize = node.size * 2
		while (checkSize <= rootSize) {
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
export const getRootIdFromGrid = (gridX, gridZ) =>
	(gridX + ROOT_HASH_BIAS) * ROOT_HASH_STRIDE + (gridZ + ROOT_HASH_BIAS)

export const getRootIdForWorld = (worldX, worldZ, rootSize) =>
	getRootIdFromGrid(Math.floor(worldX / rootSize), Math.floor(worldZ / rootSize))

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

export const getRootDescriptorForWorld = (worldX, worldZ, rootSize) => {
	const gridX = Math.floor(worldX / rootSize)
	const gridZ = Math.floor(worldZ / rootSize)
	const originX = gridX * rootSize
	const originZ = gridZ * rootSize
	return {
		id: getRootIdFromGrid(gridX, gridZ),
		gridX,
		gridZ,
		key: getRootKeyForOrigin(originX, originZ, rootSize),
		origin: [originX, originZ],
		size: rootSize,
	}
}
