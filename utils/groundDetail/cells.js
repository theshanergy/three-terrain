import { DETAIL_ROOT_SIZE, DETAIL_TIER_ID } from '../../config/renderer.js'
import { CELL_SIZE, MAX_RANGE } from './placement.js'

// Keep the entire near ring resident, including behind the viewer. Turning
// around needs only a fresh cull, never a resample or a queue of visible holes.
const TILE_MARGIN = 14
const RADIUS = Math.ceil((MAX_RANGE + TILE_MARGIN) / CELL_SIZE)
const PLAN = []
for (let z = -RADIUS; z <= RADIUS; z++) {
	for (let x = -RADIUS; x <= RADIUS; x++) {
		if (Math.hypot(Math.max(0, Math.abs(x) - 1), Math.max(0, Math.abs(z) - 1)) > RADIUS) continue
		PLAN.push([x, z])
	}
}
PLAN.sort(([x, z], [a, b]) => x * x + z * z - a * a - b * b)

function canBuild(terrain, x, z) {
	// Detailed heights can arrive before their parent, especially
	// after a teleport. Wait for the spill levels before seeding a cell,
	// or it could cache an entire field of flowers on a submerged bed.
	const cx = (x + 0.5) * CELL_SIZE, cz = (z + 0.5) * CELL_SIZE
	const parent = terrain.getEntryForWorld(cx, cz, DETAIL_ROOT_SIZE + 1)
	if (parent?.tier !== 0 || parent.paramsVersion !== terrain.paramsVersion || !parent.basins) return false
	// An adjacent root's apron can provide a height but not basin data.
	if (cx < parent.origin[0] || cz < parent.origin[1] ||
		cx >= parent.origin[0] + parent.size || cz >= parent.origin[1] + parent.size) return false

	// Include satellites and supporting terrain vertices at root boundaries.
	for (let i = 0; i < 4; i++) {
		const px = x * CELL_SIZE + (i & 1 ? CELL_SIZE + TILE_MARGIN : -TILE_MARGIN)
		const pz = z * CELL_SIZE + (i & 2 ? CELL_SIZE + TILE_MARGIN : -TILE_MARGIN)
		const root = terrain.getEntryForWorld(px, pz)
		if (root?.tier !== DETAIL_TIER_ID || root.paramsVersion !== terrain.paramsVersion) return false
	}
	return true
}

export function flush(mesh) {
	const geometry = mesh.geometry
	mesh.visible = geometry.instanceCount > 0
	if (!mesh.visible) return
	for (const attr of Object.values(geometry.attributes)) {
		if (!attr.isInstancedBufferAttribute) continue
		attr.clearUpdateRanges()
		attr.addUpdateRange(0, geometry.instanceCount * attr.itemSize)
		attr.needsUpdate = true
	}
}

export function surfaceCells(populate, budget = 3) {
	const tiles = new Map()
	const recycle = []
	let gridX = NaN, gridZ = NaN, version = -1, resolution, tileSize, heightScale
	let pending = false, lastRevision

	function refreshTiles(x, z, terrain, state, revision = 0) {
		if (revision !== lastRevision || version !== terrain.paramsVersion || resolution !== state.tileResolution ||
			tileSize !== state.minTileSize || heightScale !== state.terrainHeightScale) {
			tiles.clear()
			lastRevision = revision
			version = terrain.paramsVersion
			resolution = state.tileResolution
			tileSize = state.minTileSize
			heightScale = state.terrainHeightScale
			gridX = NaN
		}
		const cx = Math.floor(x / CELL_SIZE)
		const cz = Math.floor(z / CELL_SIZE)
		const moved = cx !== gridX || cz !== gridZ
		if (moved) {
			const old = new Map(tiles)
			tiles.clear()
			for (const [dx, dz] of PLAN) {
				const ix = cx + dx, iz = cz + dz
				const key = ix + '/' + iz
				const tile = old.get(key) ?? { ix, iz, cell: null }
				tile.detailed = Math.abs(dx) <= 1 && Math.abs(dz) <= 1
				tiles.set(key, tile)
				old.delete(key)
			}
			// Retain at most a strip of evicted instances. This avoids allocating
			// thousands of typed arrays whenever a vehicle crosses a cell.
			for (const { cell } of old.values()) {
				if (cell && recycle.length < 3072) recycle.push(...cell.items)
			}
			gridX = cx
			gridZ = cz
			pending = true
		}
		if (!pending) return false
		pending = false
		let created = 0
		for (const tile of tiles.values()) {
			if (tile.cell && (!tile.detailed || tile.cell.detailed)) continue
			if (!canBuild(terrain, tile.ix, tile.iz)) {
				pending = true
				continue
			}
			if (tile.cell) recycle.push(...tile.cell.items)
			tile.cell = populate(tile.ix, tile.iz, terrain, state, recycle, tile.detailed)
			if (++created === budget) {
				pending = true
				break
			}
		}
		return moved || created > 0
	}

	return { tiles, refreshTiles }
}
