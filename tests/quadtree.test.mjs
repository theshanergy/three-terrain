import test from 'node:test'
import assert from 'node:assert/strict'
import { QuadtreeNode, getEdgeStitchMask, getRootIdFromGrid, querySubGridBounds, reliefRange } from '../utils/terrain/quadtree.js'

test('IDs remain distinct across negative coordinates, tiers and long flights', () => {
	const ids = new Set()
	for (const x of [-189302, -3, -2, -1, 0, 1, 2, 189302]) {
		for (const z of [-196608, -65536, -1, 0, 1, 65536, 196608]) {
			for (let lod = 0; lod < 15; lod++) {
				const id = getRootIdFromGrid(x, z, lod)
				assert.ok(Number.isSafeInteger(id))
				assert.equal(ids.has(id), false)
				ids.add(id)
			}
		}
	}
})

test('only the finer side stitches, including across negative root boundaries', () => {
	const roots = []
	const nodes = new Map()
	const leaves = []
	for (let gx = -2; gx < 2; gx++) {
		for (let gz = -2; gz < 2; gz++) roots.push(new QuadtreeNode(gx * 512 + 256, gz * 512 + 256, 512, 4))
	}
	const camera = { x: -45, y: 10, z: 130 }
	for (const root of roots) {
		root.update(camera, 2.5, 1.1, 32)
		root.collectLeaves(leaves, nodes)
	}
	let seams = 0
	for (const node of leaves) {
		const actual = getEdgeStitchMask(node, nodes, 512)
		const directions = [[0, 1], [0, -1], [1, 0], [-1, 0]]
		for (let i = 0; i < directions.length; i++) {
			const [dx, dz] = directions[i]
			const x = node.centerX + dx * (node.size / 2 + 1)
			const z = node.centerZ + dz * (node.size / 2 + 1)
			const neighbor = leaves.find(n => Math.abs(x - n.centerX) < n.size / 2 && Math.abs(z - n.centerZ) < n.size / 2)
			const ratio = neighbor ? Math.max(1, neighbor.size / node.size) : 1
			if (ratio > 1) seams++
			assert.equal((actual >> (i * 8)) & 255, ratio)
		}
	}
	assert.ok(seams > 0)
})

test('bounds include every intersected subcell, preserving dry and wet patches', () => {
	const entry = {
		hasReadback: true, origin: [-64, 0], size: 64,
		minHeightGrid: [0.4, 0.3, 0.5, 0.6], maxHeightGrid: [0.6, 0.4, 0.8, 0.7], treeGrid: [0, 0, 1, 0],
	}
	const out = {}
	assert.ok(querySubGridBounds(entry, -64, 0, 32, 2, out))
	assert.deepEqual(out, { minH: 0.4, maxH: 0.6, hasTrees: false })
	querySubGridBounds(entry, -56, 8, 32, 2, out)
	assert.deepEqual(out, { minH: 0.3, maxH: 0.8, hasTrees: true })
})

test('relief refinement stays monotone with a bounded near-field boost', () => {
	let previous = 0
	for (let width = 32; width <= 262144; width *= 2) {
		const distance = reliefRange(width, 2.5)
		assert.ok(distance > previous)
		if (width <= 128) assert.ok(distance > 4 * width)
		if (width >= 1024) assert.equal(distance, width * 2.5)
		previous = distance
	}
})
