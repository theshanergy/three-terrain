import test from 'node:test'
import assert from 'node:assert/strict'
import { getRootIdFromGrid } from '../utils/terrain/quadtree.js'
import { scoutVistas, vistaWindow } from '../utils/terrain/vistas.js'
import { sampleMeadowNoise } from '../utils/grass/meadowNoiseTexture.js'

function grid() {
	const roots = new Map()
	for (let i = -2; i < 4; i++) {
		for (let j = -2; j < 4; j++) {
			roots.set(getRootIdFromGrid(i, j), { i, j, hasReadback: true, pixels: {} })
		}
	}
	return roots
}

test('a detail tile or an outer-ring tile cannot replace a missing core root', () => {
	const roots = grid()
	roots.delete(getRootIdFromGrid(-2, -2))
	roots.set(getRootIdFromGrid(-2, -2, 7), { hasReadback: true, pixels: {} })
	assert.equal(vistaWindow(roots, 2048, 0, 0), null)
	assert.equal(vistaWindow(roots, 2048, 1270, 1270).entries.length, 16)
})

test('tour sampling stays inside the selected seed window and ignores completion order', () => {
	const roots = grid()
	const sample = ({ i, j }, x, z, ch) => {
		assert.equal(i, Math.floor(x / 2048))
		assert.equal(j, Math.floor(z / 2048))
		if (ch === 2) return 0.78
		if (ch === 3) return 0.5
		return 0.38 + Math.sin(x / 1500) * 0.064 + z / 180000
	}
	const run = (roots, waterHeight = 0.36) =>
		scoutVistas(vistaWindow(roots, 2048, 0, 0), sample, { terrainHeightScale: 4096, waterHeight }, { x: 1, z: 0 })
	const spots = run(roots)
	assert.ok(spots.length >= 4)
	assert.deepEqual(spots, run(new Map([...roots].reverse())))
	assert.deepEqual(run(roots, 0.7), [])
	for (const { x, y, z, pitch } of spots) {
		assert.ok(y > 0.36 * 4096 && pitch < 0)
		assert.ok(Math.abs(x) < 4096 && Math.abs(z) < 4096)
	}
})

const state = { terrainHeightScale: 4096, waterHeight: 0.36 }
const sun = { x: 0.63, z: 0.4 }
const plain = 0.38
const tour = (sample, settings = {}, aspect = 16 / 9) =>
	scoutVistas(vistaWindow(grid(), 2048, 0, 0), sample, { ...state, ...settings }, sun, 52, aspect)

test('a promising grove against the sun does not wash out the opening ridge', () => {
	const alignment = (dx, dz) => (sun.x * dx + sun.z * dz) / Math.hypot(sun.x, sun.z)
	const facing = spot => alignment(-Math.sin(spot.yaw), -Math.cos(spot.yaw))
	const spots = tour((_, x, z, ch) => {
		if (ch === 0) return plain
		if (ch !== 3) return 0
		const dx = x - 128, dz = z - 128
		const d = Math.hypot(dx, dz)
		if (d < 1) return 1
		return Math.abs(d - 140) < 1 && alignment(dx, dz) > 0.9 * d ? 0.8 : 0
	})
	assert.deepEqual([spots[0].x, spots[0].z], [128, 128])
	assert.ok(facing(spots[0]) < 0.52)
	assert.ok(spots.some(spot => facing(spot) > 0.95))
})

test('the first excursion finds a flowering meadow close to the ground, without moving the opening view', () => {
	const meadow = (_, x, z, ch) => ch === 0 ? plain : ch === 2 ? 1 : 0
	const spots = tour(meadow)
	const [first, walk] = spots
	const disabled = tour(meadow, { vegetationEnabled: false })
	assert.deepEqual(first, disabled[0])
	assert.ok(spots.length > disabled.length)
	assert.ok(Math.abs(walk.y - plain * state.terrainHeightScale - 1.72) < 1e-6)
	assert.ok(walk.pitch < 0)
	for (let i = 1; i < spots.length; i++) {
		for (const previous of spots.slice(0, i)) {
			assert.ok(Math.hypot(previous.x - spots[i].x, previous.z - spots[i].z) >= 850)
		}
	}
	// Sample the grass shader's flower field across the foreground.
	const dx = -Math.sin(walk.yaw), dz = -Math.cos(walk.yaw)
	let flowers = 0
	for (let d = 5; d < 18; d++) for (let side = -5; side <= 5; side++) {
		const x = walk.x + dx * d + dz * side, z = walk.z + dz * d - dx * side
		const drift = sampleMeadowNoise(x * 0.036 + 0.19, z * 0.036 + 0.83)
		const detail = sampleMeadowNoise(x * 0.047 + 0.37, z * 0.047 + 0.71)
		if (0.75 * drift + 0.25 * detail > 0.59) flowers++
	}
	assert.ok(flowers > 5)
})

test('a bare plain, a steep bank or trees across the path rule out walking stops', () => {
	const distance = (x, z) => Math.hypot(x - 128 - 256 * Math.round((x - 128) / 256),
		z - 128 - 256 * Math.round((z - 128) / 256))
	for (const sample of [
		(_, x, z, ch) => ch === 0 ? plain : 0,
		(_, x, z, ch) => ch === 0 ? plain + (distance(x, z) > 24 ? 0.001 : 0) : ch === 2 ? 1 : 0,
		(_, x, z, ch) => ch === 0 ? plain : ch === 2 || distance(x, z) > 24 ? 1 : 0,
	]) {
		const spots = tour(sample)
		assert.ok(spots.length > 0)
		assert.ok(spots.every(s => s.y >= plain * state.terrainHeightScale + 8))
	}
})

test('a ridge at the edge of a wide display gets headroom only when it is in frame', () => {
	const [first, view] = tour((_, x, z, ch) => ch === 0 ? plain : 0)
	const angle = view.yaw + 39 * Math.PI / 180
	const mx = view.x - 650 * Math.sin(angle)
	const mz = view.z - 650 * Math.cos(angle)
	const ridge = (_, x, z, ch) => ch === 0 ? plain + (Math.hypot(x - mx, z - mz) < 20 ? 0.06 : 0) : 0
	const wide = tour(ridge)
	assert.deepEqual(wide[0], first)
	assert.deepEqual(tour(ridge, {}, 0.6)[1], view)
	assert.ok(wide[1].pitch > view.pitch + 0.1)
	assert.deepEqual({ ...wide[1], pitch: view.pitch }, view)
})

test('a narrow headland between range samples redirects the low coastal view', () => {
	const shore = (_, x, z, ch) => ch === 0 ? (z > 0 ? 0.361 : 0.35) : 0
	const [first, low] = tour(shore)
	const mx = low.x - 78 * Math.sin(low.yaw)
	const mz = low.z - 78 * Math.cos(low.yaw)
	const withHeadland = (entry, x, z, ch) =>
		ch === 0 && Math.hypot(x - mx, z - mz) < 18 ? 0.372 : shore(entry, x, z, ch)
	const [opening, alternate] = tour(withHeadland)
	assert.deepEqual(opening, first)
	assert.equal(alternate.y, low.y)
	assert.ok(Math.hypot(alternate.x - low.x, alternate.z - low.z) > 200)
})
