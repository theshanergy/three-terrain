import { SUB_GRID_SIZE } from './rootBounds.js'
import { MAX_HORIZON_TIERS, DETAIL_TIER_ID, DETAIL_ROOT_SIZE } from '../../config/renderer.js'
import { getRootIdFromGrid, querySubGridBounds } from './quadtree.js'

const _bounds = { minH: 0, maxH: 1, hasTrees: false }

function resolveRootEntry(byId, tile) {
	const cx = tile.node.centerX
	const cz = tile.node.centerZ
	if (tile.tier === 0 && tile.node.size <= DETAIL_ROOT_SIZE) {
		const detail = byId.get(getRootIdFromGrid(Math.floor(cx / DETAIL_ROOT_SIZE), Math.floor(cz / DETAIL_ROOT_SIZE), DETAIL_TIER_ID))
		if (detail) return detail
	}
	const direct = byId.get(tile.rootId)
	if (direct) return direct

	let parentTier = tile.tier + 1
	let parentSize = tile.rootSize * 2
	while (parentTier < MAX_HORIZON_TIERS) {
		const candidate = byId.get(getRootIdFromGrid(Math.floor(cx / parentSize), Math.floor(cz / parentSize), parentTier))
		if (candidate) return candidate
		parentTier++
		parentSize *= 2
	}
	return null
}

// The tile's atlas window and its height bounds only change when the LOD
// or a root slot changes. Reuse them across frames and both camera passes.
export function prepareTiles(tiles, byId) {
	for (const tile of tiles) {
		const entry = resolveRootEntry(byId, tile)
		tile.ready = Boolean(entry)
		if (!entry) continue
		const { node } = tile
		const minX = node.centerX - node.size * 0.5
		const minZ = node.centerZ - node.size * 0.5
		querySubGridBounds(entry, minX, minZ, node.size, SUB_GRID_SIZE, _bounds)
		tile.minH = _bounds.minH
		tile.maxH = _bounds.maxH
		const uvScale = entry.slot.atlasUvSpan / entry.size
		tile.atlasU = entry.slot.atlasUvOriginX + (minX - entry.origin[0]) * uvScale
		tile.atlasV = entry.slot.atlasUvOriginY + (minZ - entry.origin[1]) * uvScale
		tile.atlasSpan = node.size * uvScale

		const parent = entry.tier === DETAIL_TIER_ID && byId.get(tile.rootId)
		// The same spill levels apply to every subdivision and both
		// cameras, even when the bed is sampled from a finer atlas slot.
		const basins = entry.tier === 0 ? entry.basins
			: parent && parent.paramsVersion === entry.paramsVersion ? parent.basins : null
		tile.lake = tile.secondLake = null
		if (basins?.length) {
			for (let i = 0; i < basins.length; ++i) {
				const lake = basins[i]
				if (minX >= lake.maxX || minZ >= lake.maxZ ||
					minX + node.size <= lake.minX || minZ + node.size <= lake.minZ) continue
				if (tile.lake) tile.secondLake = lake
				else tile.lake = lake
			}
		}
		if (parent && parent.paramsVersion === entry.paramsVersion) {
			const scale = parent.slot.atlasUvSpan / parent.size
			tile.parentU = parent.slot.atlasUvOriginX + (minX - parent.origin[0]) * scale
			tile.parentV = parent.slot.atlasUvOriginY + (minZ - parent.origin[1]) * scale
			tile.parentSpan = node.size * scale
			querySubGridBounds(parent, minX, minZ, node.size, SUB_GRID_SIZE, _bounds)
			tile.parentMin = _bounds.minH
			tile.parentMax = _bounds.maxH
		} else {
			tile.parentU = tile.parentV = tile.parentSpan = 0
		}
	}
}
