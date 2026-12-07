// Terrain Quadtree LOD System
// Spatial subdivision, 3D AABB SSE refinement, bitpacked neighbor edge stitching,
// and zero-allocation sub-grid bounds queries.

const ROOT_HASH_BIAS = 32768
const ROOT_HASH_STRIDE = 65536
const ROOT_TIER_STRIDE = ROOT_HASH_STRIDE * ROOT_HASH_STRIDE // 2^32

const _nodeBounds = { minY: 0, maxY: 0, minAllowedSize: 32 }

export class QuadtreeNode {
	constructor(centerX, centerZ, size, lod) {
		this.centerX = centerX
		this.centerZ = centerZ
		this.size = size
		this.lod = lod
		this.children = null
		this.key = `qt_${lod}_${Math.floor(centerX)}_${Math.floor(centerZ)}`
	}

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
			const mergeDist = this.size * splitFactor * hysteresis
			if (this.size <= effectiveMinSize || this.getDistanceSq(viewerPos, minY, maxY) > mergeDist * mergeDist) {
				this.children = null
			} else {
				for (let i = 0; i < 4; i++) {
					this.children[i].update(viewerPos, splitFactor, hysteresis, baseMinSize, queryNodeBounds)
				}
			}
		} else if (this.size > effectiveMinSize) {
			const splitDist = this.size * splitFactor
			if (this.getDistanceSq(viewerPos, minY, maxY) < splitDist * splitDist) {
				const halfSize = this.size * 0.5
				const q = halfSize * 0.5
				const childLod = this.lod - 1
				this.children = [
					new QuadtreeNode(this.centerX - q, this.centerZ + q, halfSize, childLod),
					new QuadtreeNode(this.centerX + q, this.centerZ + q, halfSize, childLod),
					new QuadtreeNode(this.centerX - q, this.centerZ - q, halfSize, childLod),
					new QuadtreeNode(this.centerX + q, this.centerZ - q, halfSize, childLod),
				]
				for (let i = 0; i < 4; i++) {
					this.children[i].update(viewerPos, splitFactor, hysteresis, baseMinSize, queryNodeBounds)
				}
			}
		}
	}

	collectLeaves(leaves, allNodes) {
		allNodes.set(this.key, this)
		if (this.children) {
			for (let i = 0; i < 4; i++) {
				this.children[i].collectLeaves(leaves, allNodes)
			}
		} else {
			leaves.push(this)
		}
	}
}

/**
 * Bitpacked edge stitch ratios for a quadtree leaf node (zero heap allocations):
 * bits 0..7 = north (+Z), 8..15 = south (-Z), 16..23 = east (+X), 24..31 = west (-X).
 */
export function getEdgeStitchMask(node, allNodes, maxNodeSize) {
	const halfSize = node.size * 0.5

	const checkEdge = (x, z) => {
		let checkSize = node.size * 2
		let checkLod = node.lod + 1
		while (checkSize <= maxNodeSize) {
			const nodeX = Math.floor(x / checkSize) * checkSize + checkSize * 0.5
			const nodeZ = Math.floor(z / checkSize) * checkSize + checkSize * 0.5
			const neighbor = allNodes.get(`qt_${checkLod}_${Math.floor(nodeX)}_${Math.floor(nodeZ)}`)
			if (neighbor && !neighbor.children) {
				return Math.round(checkSize / node.size)
			}
			checkSize *= 2
			checkLod++
		}
		return 1
	}

	const n = checkEdge(node.centerX, node.centerZ + halfSize + 1)
	const s = checkEdge(node.centerX, node.centerZ - halfSize - 1)
	const e = checkEdge(node.centerX + halfSize + 1, node.centerZ)
	const w = checkEdge(node.centerX - halfSize - 1, node.centerZ)
	return (n & 0xff) | ((s & 0xff) << 8) | ((e & 0xff) << 16) | ((w & 0xff) << 24)
}

/**
 * Zero-allocation sub-grid height & tree occupancy query for a world-space tile rect.
 * Writes `out.minH`, `out.maxH`, and `out.hasTrees`; returns false if readback unavailable.
 */
export function querySubGridBounds(entry, minX, minZ, tileSize, subGridSize, out) {
	if (!entry || !entry.hasReadback) {
		out.minH = entry ? entry.minHeight : 0
		out.maxH = entry ? entry.maxHeight : 1
		out.hasTrees = false
		return false
	}
	const blockWorld = entry.size / subGridSize
	const last = subGridSize - 1
	const ox = entry.origin[0]
	const oz = entry.origin[1]
	const bx0 = Math.max(0, Math.min(last, Math.floor((minX - ox) / blockWorld)))
	const bz0 = Math.max(0, Math.min(last, Math.floor((minZ - oz) / blockWorld)))
	const bx1 = Math.max(bx0, Math.min(last, Math.floor((minX + tileSize - 0.001 - ox) / blockWorld)))
	const bz1 = Math.max(bz0, Math.min(last, Math.floor((minZ + tileSize - 0.001 - oz) / blockWorld)))

	const minGrid = entry.minHeightGrid
	const maxGrid = entry.maxHeightGrid
	const treeGrid = entry.treeGrid
	let minH = Infinity
	let maxH = -Infinity
	let hasTrees = false

	for (let bz = bz0; bz <= bz1; bz++) {
		const row = bz * subGridSize
		for (let bx = bx0; bx <= bx1; bx++) {
			const idx = row + bx
			if (minGrid[idx] < minH) minH = minGrid[idx]
			if (maxGrid[idx] > maxH) maxH = maxGrid[idx]
			if (treeGrid[idx] === 1) hasTrees = true
		}
	}

	if (!Number.isFinite(minH)) {
		out.minH = entry.minHeight
		out.maxH = entry.maxHeight
		out.hasTrees = false
		return false
	}
	out.minH = minH
	out.maxH = maxH
	out.hasTrees = hasTrees
	return true
}

export const getRootIdFromGrid = (gridX, gridZ, tier = 0) =>
	tier * ROOT_TIER_STRIDE + (gridX + ROOT_HASH_BIAS) * ROOT_HASH_STRIDE + (gridZ + ROOT_HASH_BIAS)

export const getWorldRootGridCoords = (worldX, worldZ, rootSize) => ({
	x: Math.floor(worldX / rootSize),
	z: Math.floor(worldZ / rootSize),
})

export const getRootDescriptorForGrid = (gridX, gridZ, size, tier = 0) => {
	const originX = gridX * size
	const originZ = gridZ * size
	return {
		id: getRootIdFromGrid(gridX, gridZ, tier),
		tier,
		gridX,
		gridZ,
		key: `root_${size}_${Math.floor(originX)}_${Math.floor(originZ)}`,
		origin: [originX, originZ],
		size,
	}
}

export const getNestedHorizonRadius = (baseRootSize, tierCount) =>
	baseRootSize * Math.pow(2, Math.max(1, Math.floor(tierCount)))
