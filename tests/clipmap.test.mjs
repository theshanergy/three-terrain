import test from 'node:test'
import assert from 'node:assert/strict'
import { ATLAS_MAX_SLOTS, DETAIL_TIER_ID, LOD_DEFAULTS, MIRROR_RANGE } from '../config/renderer.js'
import { getNestedHorizonRadius } from '../utils/terrain/quadtree.js'
import { clipmapRoots, transitionRoots, resident } from '../utils/terrain/clipmap.js'

const { rootSize, viewRange } = LOD_DEFAULTS
const windowAt = (x, z) => clipmapRoots(x, z, rootSize, viewRange)

test('staggered rings still cover a single rectangle without gaps or overlap', () => {
	for (const [x, z] of [[0, 0], [-0.1, 0.1], [4095, -8100], [126722, -734441], [-49153, 38912]]) {
		const roots = Array.from(windowAt(x, z).values())
		const map = roots.filter(root => root.tier !== DETAIL_TIER_ID)
		assert.equal(new Set(roots.map(r => r.id)).size, 214)
		let area = 0
		for (let i = 0; i < map.length; i++) {
			const a = map[i]
			area += a.size * a.size
			for (let j = 0; j < i; j++) {
				const b = map[j]
				const apart = a.origin.some((min, axis) => min + a.size <= b.origin[axis] || b.origin[axis] + b.size <= min)
				assert.ok(apart, 'overlap between ' + a.key + ' and ' + b.key)
			}
		}
		assert.equal(area, (6 * rootSize * 2 ** (viewRange - 1)) ** 2)
		for (const tier of [0, viewRange - 1]) {
			const layer = map.filter(r => r.tier === tier)
			const minimum = tier ? getNestedHorizonRadius(rootSize, viewRange) : MIRROR_RANGE
			for (const [axis, coordinate] of [x, z].entries()) {
				const low = Math.min(...layer.map(r => r.origin[axis]))
				const high = Math.max(...layer.map(r => r.origin[axis] + r.size))
				assert.ok(coordinate - low >= minimum && high - coordinate >= minimum)
			}
		}
	}
})

test('every combination of two crossing axes leaves headroom for in-flight reads', () => {
	const crossings = [-512, 0]
	for (let i = 0; i < viewRange; i++) {
		const s = rootSize * 2 ** i
		crossings.push(-s / 8, s * 1.875)
	}
	for (const x of crossings) for (const z of crossings) {
		const before = windowAt(x - 3, z - 5)
		const after = windowAt(x + 3, z + 5)
		const staging = transitionRoots(before, after)
		assert.ok(staging && staging.size < ATLAS_MAX_SLOTS, 'overflow at ' + x + ',' + z)
		const loaded = new Set(Array.from(before.values(), r => r.id))
		assert.equal(resident(after, loaded), false)
		for (const root of staging.values()) loaded.add(root.id)
		assert.ok(resident(before, loaded) && resident(after, loaded))
	}
	assert.equal(transitionRoots(windowAt(0, 0), windowAt(40000, -50000)), null)
})
