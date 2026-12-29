import { ATLAS_MAX_SLOTS, DETAIL_TIER_ID, DETAIL_ROOT_SIZE, DETAIL_GRID_SIZE } from '../../config/renderer.js'
import { getRootDescriptorForGrid } from './quadtree.js'

// Crossing a multiple of the world origin used to shift all seven rings at
// once. Offset each boundary by 1/8 of its tile width. Because tiers double,
// the shifted boundaries cannot coincide, yet still fall on a 256 m grid.
export function clipmapRoots(x, z, rootSize, tiers) {
	const roots = new Map()
	let innerX = 0
	let innerZ = 0
	const add = (gx, gz, width, tier) => {
		const root = getRootDescriptorForGrid(gx, gz, width, tier)
		roots.set(root.key, root)
	}
	for (let tier = 0; tier < tiers; tier++) {
		const width = rootSize * 2 ** tier
		const parentX = Math.floor(x / (2 * width) + 1 / 16) - 1
		const parentZ = Math.floor(z / (2 * width) + 1 / 16) - 1
		for (let i = 0; i < 6; i++) {
			for (let j = 0; j < 6; j++) {
				const gx = parentX * 2 + i
				const gz = parentZ * 2 + j
				if (tier && gx >= innerX && gx < innerX + 3 && gz >= innerZ && gz < innerZ + 3) continue
				add(gx, gz, width, tier)
			}
		}
		innerX = parentX
		innerZ = parentZ
	}

	const x0 = Math.floor(x / DETAIL_ROOT_SIZE) - (DETAIL_GRID_SIZE >> 1)
	const z0 = Math.floor(z / DETAIL_ROOT_SIZE) - (DETAIL_GRID_SIZE >> 1)
	for (let i = 0; i < DETAIL_GRID_SIZE; i++) {
		for (let j = 0; j < DETAIL_GRID_SIZE; j++) add(x0 + i, z0 + j, DETAIL_ROOT_SIZE, DETAIL_TIER_ID)
	}
	return roots
}

export function resident(roots, atlas) {
	for (const root of roots.values()) if (!atlas.has(root.id)) return false
	return true
}

// Pin the current window while streaming replacements. Very large teleports
// can exceed the pool and instead use the normal center-first startup queue.
export function transitionRoots(current, next) {
	if (!current) return null
	const combined = new Map(current)
	for (const [key, root] of next) combined.set(key, root)
	return combined.size <= ATLAS_MAX_SLOTS ? combined : null
}
