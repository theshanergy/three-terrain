import test from 'node:test'
import assert from 'node:assert/strict'
import { ROOT_SLOT_SIZE, ROOT_APRON_TEXELS, DETAIL_ROOT_SIZE, DETAIL_TIER_ID } from '../config/renderer.js'
import { TERRAIN_DEFAULTS } from '../config/terrain.js'
import { findBasins, basinAt } from '../utils/terrain/basins.js'
import { analyzeRootPixels } from '../utils/terrain/rootBounds.js'
import { getRootIdFromGrid } from '../utils/terrain/quadtree.js'
import { prepareTiles } from '../utils/terrain/tileWindows.js'

const sea = 0.375
const W = ROOT_SLOT_SIZE
const spans = W - 1 - 2 * ROOT_APRON_TEXELS
const step = 2048 / spans
const height = metres => sea + metres / TERRAIN_DEFAULTS.terrainHeightScale

function root(terrain, origin = [-2048, 0]) {
	const pixels = new Float32Array(W * W * 4)
	for (let z = 0; z < W; z++) {
		for (let x = 0; x < W; x++) {
			pixels[(z * W + x) * 4] = height(terrain(x - ROOT_APRON_TEXELS, z - ROOT_APRON_TEXELS))
		}
	}
	return { origin, size: 2048, tier: 0, pixels, ...analyzeRootPixels(pixels) }
}

function at(entry, x, z) {
	const ix = Math.round((x - entry.origin[0]) / step) + ROOT_APRON_TEXELS
	const iz = Math.round((z - entry.origin[1]) / step) + ROOT_APRON_TEXELS
	return entry.pixels[(iz * W + ix) * 4]
}

function hollow(x, z) {
	const hill = Math.min(300, 120 + 0.25 * ((x - 62) ** 2 + (z - 62) ** 2))
	// A broad, low pass to the east determines the high-water mark.
	return x > 78 ? Math.min(hill, 216 + 0.25 * (z - 62) ** 2) : hill
}

function checkBounds(entry, b) {
	let wet = 0
	const lakes = [b]
	for (let z = 0; z <= spans; z++) {
		for (let x = 0; x <= spans; x++) {
			const wx = entry.origin[0] + x * step
			const wz = entry.origin[1] + z * step
			if (!basinAt(lakes, wx, wz)) continue
			const h = at(entry, wx, wz)
			if (wx === b.minX || wx === b.maxX || wz === b.minZ || wz === b.maxZ) {
				assert.ok(h > b.level)
				assert.ok(x > 0 && z > 0 && x < spans && z < spans)
			}
			if (h < b.level) wet++
		}
	}
	assert.equal(b.area, wet * step * step)
	assert.ok(at(entry, b.x, b.z) < b.level)
	assert.equal(at(entry, b.outletX, b.outletZ), b.spill)
	assert.equal(basinAt(lakes, b.x, b.z), b)
	assert.equal(basinAt(lakes, b.minX - 0.01, b.z), null)
}

test('a tarn follows the lower pass, with a constant datum and a fully dry clipping rectangle', () => {
	const entry = root(hollow)
	const lakes = findBasins(entry, sea)
	assert.equal(lakes.length, 1)
	const b = lakes[0]
	assert.equal(b.spill, height(216))
	assert.equal(b.floor, height(120))
	assert.ok(b.level > height(205) && b.level < b.spill)
	assert.equal(b.relief, entry.maxHeight - b.level)
	checkBounds(entry, b)
	entry.pixels[0] = 1
	assert.deepEqual(findBasins({ ...entry, maxHeight: undefined }, sea), lakes)
})

test('one low channel, even diagonally through a pooled block, drains the entire hollow', () => {
	for (const outlet of [() => 62, x => x]) {
		const entry = root((x, z) => x >= 62 && z === outlet(x) ? 120 : hollow(x, z))
		assert.deepEqual(findBasins(entry, sea), [])
	}
})

test('an open valley crossing a root edge never gets a half lake on either side', () => {
	for (const side of [-1, 0]) {
		const entry = root((x, z) => Math.min(250, 80 + ((x + spans * side) ** 2 + (z - 60) ** 2) * 0.8), [side * 2048, 0])
		assert.deepEqual(findBasins(entry, sea), [])
	}
})

test('tour targets stay under water when the center of the lake is an island', () => {
	const entry = root((x, z) => Math.min(260, 140 + (Math.hypot(x - 62, z - 62) - 15) ** 2))
	const [b] = findBasins(entry, sea)
	assert.ok(at(entry, entry.origin[0] + 62 * step, 62 * step) > b.level)
	checkBounds(entry, b)
})

test('dry basins, below-sea floors, missing readbacks and non-parent tiers never spawn lakes', () => {
	const entry = root(hollow)
	assert.deepEqual(findBasins(root(hollow, [6144, -4096]), sea), [])
	assert.deepEqual(findBasins(entry, sea, { ...TERRAIN_DEFAULTS, worldSeed: 1 }), [])
	assert.deepEqual(findBasins(root((x, z) => hollow(x, z) - 125), sea), [])
	assert.deepEqual(findBasins({ ...entry, pixels: null }, sea), [])
	assert.deepEqual(findBasins({ ...entry, tier: 1 }, sea), [])
	assert.deepEqual(findBasins(entry, 0), [])
	assert.equal(basinAt(undefined, 0, 0), null)
})

test('independent scans select the two largest pools without mutating or retaining readbacks', () => {
	const entry = root((x, z) => Math.min(260,
		150 + ((x - 25) ** 2 + (z - 33) ** 2),
		150 + 0.70 * ((x - 63) ** 2 + (z - 73) ** 2),
		150 + 0.50 * ((x - 102) ** 2 + (z - 33) ** 2)))
	const before = entry.pixels.slice()
	const lakes = findBasins(entry, sea)
	assert.equal(lakes.length, 2)
	assert.ok(lakes[0].area > lakes[1].area)
	assert.ok(lakes[0].minX > lakes[1].maxX)
	for (const b of lakes) checkBounds(entry, b)
	assert.deepEqual(entry.pixels, before)
	findBasins(root(hollow), sea)
	const again = findBasins(entry, sea, { ...TERRAIN_DEFAULTS, terrainHeightScale: 2048 })
	assert.deepEqual(again, lakes)
	entry.pixels.fill(0)
	assert.deepEqual(findBasins(entry, sea), [])
	assert.deepEqual(again, lakes)
})

test('neighboring detail slots keep the parent lake elevation and reject recycled parents', () => {
	const slot = { atlasUvSpan: 0.0625, atlasUvOriginX: 0, atlasUvOriginY: 0 }
	const parent = { ...root(hollow), hasReadback: true, paramsVersion: 1, slot }
	parent.basins = findBasins(parent, sea)
	const rootId = getRootIdFromGrid(-1, 0)
	const roots = new Map([[rootId, parent]])
	const tiles = [-1056, -992].map(centerX => ({
		rootId, rootSize: parent.size, tier: 0, node: { centerX, centerZ: 992, size: 64 },
	}))
	prepareTiles(tiles, roots)
	const [lake] = parent.basins
	for (const t of tiles) assert.equal(t.lake, lake)
	for (const gx of [-3, -2]) {
		roots.set(getRootIdFromGrid(gx, 1, DETAIL_TIER_ID), {
			origin: [gx * DETAIL_ROOT_SIZE, DETAIL_ROOT_SIZE], size: DETAIL_ROOT_SIZE,
			tier: DETAIL_TIER_ID, paramsVersion: 1, slot,
		})
		prepareTiles(tiles, roots)
		for (const t of tiles) assert.equal(t.lake, lake)
	}
	parent.paramsVersion++
	prepareTiles(tiles, roots)
	for (const t of tiles) {
		assert.equal(t.lake, null)
		assert.equal(t.secondLake, null)
	}
})
