import test from 'node:test'
import assert from 'node:assert/strict'
import { ROOT_SLOT_SIZE, ROOT_APRON_TEXELS } from '../config/renderer.js'
import { analyzeRootPixels, SUB_GRID_SIZE } from '../utils/terrain/rootBounds.js'
import { querySubGridBounds } from '../utils/terrain/quadtree.js'
import { getRootIdFromGrid } from '../utils/terrain/quadtree.js'
import { prepareTiles } from '../utils/terrain/tileWindows.js'
import { DETAIL_TIER_ID, DETAIL_ROOT_SIZE, DETAIL_BLEND_END } from '../config/renderer.js'

const width = ROOT_SLOT_SIZE
const spans = width - 1 - 2 * ROOT_APRON_TEXELS
const extent = 512
const step = extent / SUB_GRID_SIZE

test('a single wet, tree-bearing texel just outside a bin affects both sides of the boundary', () => {
	const pixels = new Float32Array(width * width * 4).fill(0.42)
	const x = Math.floor(spans / SUB_GRID_SIZE) + ROOT_APRON_TEXELS
	const index = (x * width + x) * 4
	pixels[index] = 0.1
	pixels[index + 3] = 0.8
	const entry = { ...analyzeRootPixels(pixels), hasReadback: true, size: extent, origin: [-extent, 0] }
	const out = {}
	for (let i = 0; i < 3; i++) {
		for (let j = 0; j < 3; j++) {
			querySubGridBounds(entry, i * step - extent, j * step, step, SUB_GRID_SIZE, out)
			assert.equal(out.minH < 0.25, i < 2 && j < 2)
			assert.equal(out.hasTrees, i < 2 && j < 2)
		}
	}
})

test('all bins bound their complete bilinear footprint but ignore the apron', () => {
	const data = new Float32Array(width * width * 4).fill(-99)
	for (let y = 0; y <= spans; y++) {
		for (let x = 0; x <= spans; x++) {
			const p = ((y + ROOT_APRON_TEXELS) * width + x + ROOT_APRON_TEXELS) * 4
			data[p] = y * width + x
			data[p + 2] = x === spans ? 1 : 0
			data[p + 3] = y === 0 ? 0.51 : 0.5
		}
	}
	const stats = analyzeRootPixels(data)
	assert.equal(stats.minHeight, 0)
	assert.equal(stats.maxHeight, spans * width + spans)
	for (let y = 0; y < SUB_GRID_SIZE; y++) {
		for (let x = 0; x < SUB_GRID_SIZE; x++) {
			const i = y * SUB_GRID_SIZE + x
			const scale = spans / SUB_GRID_SIZE
			assert.equal(stats.minHeightGrid[i], Math.floor(y * scale) * width + Math.floor(x * scale))
			assert.equal(stats.maxHeightGrid[i], Math.ceil((y + 1) * scale) * width + Math.ceil((x + 1) * scale))
			assert.equal(stats.treeGrid[i], y === 0 ? 1 : 0)
			assert.equal(stats.grassGrid[i], x === SUB_GRID_SIZE - 1 ? 1 : 0)
		}
	}
})

test('negative world coordinates resolve both tiers and drop a recycled parent', () => {
	assert.ok(DETAIL_BLEND_END < DETAIL_ROOT_SIZE)
	const tile = {
		node: { centerX: -32, centerZ: 160, size: 64 },
		rootId: getRootIdFromGrid(-1, 0), rootSize: 2048, tier: 0,
	}
	const detailId = getRootIdFromGrid(-1, 0, DETAIL_TIER_ID)
	const slot = { atlasUvOriginX: 0.25, atlasUvOriginY: 0.5, atlasUvSpan: 0.0625 }
	const parent = { origin: [-2048, 0], size: 2048, slot, tier: 0, minHeight: 0.21, maxHeight: 0.67, paramsVersion: 1 }
	const detail = { ...parent, origin: [-512, 0], size: 512, tier: DETAIL_TIER_ID, minHeight: 0.37, maxHeight: 0.42 }
	const entries = new Map([[tile.rootId, parent], [detailId, detail]])
	prepareTiles([tile], entries)
	assert.ok(tile.ready)
	assert.equal(tile.parentMin, 0.21)
	assert.equal(tile.minH, 0.37)
	assert.equal(tile.parentMax, 0.67)
	assert.equal(tile.maxH, 0.42)
	assert.equal(tile.atlasU + tile.atlasSpan, tile.parentU + tile.parentSpan)
	assert.equal(tile.atlasV - 0.5, 4 * (tile.parentV - 0.5))
	assert.equal(tile.atlasSpan, 4 * tile.parentSpan)
	const coarse = tile.parentSpan
	parent.paramsVersion++
	prepareTiles([tile], entries)
	assert.equal(tile.parentSpan, 0)
	entries.delete(detailId)
	prepareTiles([tile], entries)
	assert.equal(tile.atlasSpan, coarse)
	assert.equal(tile.minH, parent.minHeight)
})
