import test from 'node:test'
import assert from 'node:assert/strict'
import { Mesh, PerspectiveCamera } from 'three'
import { TERRAIN_DEFAULTS } from '../config/terrain.js'
import { DETAIL_TIER_ID, LOD_DEFAULTS } from '../config/renderer.js'
import { contactGeometry } from '../utils/groundDetail/scans.js'
import { reedGeometry } from '../utils/understory/geometry.js'
import { growCell } from '../utils/understory/placement.js'
import { createUnderstory } from '../utils/understory/stream.js'

const state = { ...TERRAIN_DEFAULTS, ...LOD_DEFAULTS, invalidateShadows() {} }
const sea = state.terrainHeightScale * state.waterHeight
const shore = {
	coreReady: true, paramsVersion: 1,
	getHeight: (x, z) => sea + 0.55 + 0.001 * x + 0.002 * z,
	sampleChannel: (x, z, i) => i === 3 ? 0.98 : 1,
}

test('both reed LODs retain the same stems, pigments, tip positions and nondegenerate normals', () => {
	const close = reedGeometry(true, 10), wide = reedGeometry(false, 10)
	assert.ok(close.index.count >= wide.index.count * 4)
	const ends = geometry => {
		const { position, normal, uv, aPart } = geometry.attributes
		const points = []
		for (let i = 0; i < position.count; i++) {
			const length = Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i))
			assert.ok(Math.abs(length - 1) < 0.00001)
			if (uv.getX(i) === 0 && uv.getY(i) % 1 === 0) {
				points.push(position.getX(i), position.getY(i), position.getZ(i), aPart.getX(i), aPart.getY(i))
			}
		}
		return points
	}
	assert.deepEqual(ends(close), ends(wide))
})

test('plant populations are deterministic, rooted on the terrain and stable under thinning', () => {
	const plants = growCell(-2, -3, shore, state)
	assert.ok(plants.items.length > 25)
	assert.deepEqual(growCell(-2, -3, shore, state), plants)
	assert.notDeepEqual(growCell(-2, -3, shore, { ...state, worldSeed: 9 }), plants)
	for (const plant of plants.items) {
		assert.ok(Math.abs(plant.y - shore.getHeight(plant.x, plant.z)) < 1e-6)
		assert.ok(plant.range <= plants.reach)
		assert.ok(plant.color >= 0 && plant.color <= 1)
		assert.equal(plant.range > 85, plants.tall.includes(plant))
	}
	const thin = growCell(-2, -3, shore, { ...state, vegetationDensity: 0.5 })
	assert.ok(thin.items.length < plants.items.length && thin.items.length > 0)
	assert.deepEqual(plants.items.filter(p => thin.items.some(t => t.x === p.x)), thin.items)
})

test('reeds require shelter, steep or submerged rock stays bare', () => {
	const flat = getHeight => ({ ...shore, getHeight, sampleChannel: () => 0 })
	const reedbed = growCell(0, 0, flat(() => sea + 0.8), state)
	assert.ok(reedbed.items.length > 10)
	assert.ok(reedbed.items.every(p => p.panel === 24))
	for (const ground of [
		(x, z) => Math.hypot(x, z) > 55 ? sea - 8 : sea + 0.5,
		() => sea - 25,
		() => sea + 1200,
		x => sea + 110 + x,
	]) {
		assert.equal(growCell(0, 0, flat(ground), state).items.length, 0)
	}
})

test('dry benches, meadows and forest floors have no extra understory', () => {
	for (const canopy of [0, 1]) {
		const site = { getHeight: () => sea + 91, sampleChannel: (x, z, i) => i === 3 ? canopy : 1 }
		assert.equal(growCell(0, 0, site, state).items.length, 0)
		assert.equal(growCell(-565, 72, site, state).items.length, 0)
	}
})

test('view changes reuse uploads and a round trip through a cache eviction restores the plants', () => {
	const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 40000)
	const near = new Mesh(reedGeometry(true, 25))
	const far = new Mesh(reedGeometry(false, 40))
	const shadow = new Mesh(contactGeometry(45))
	const field = createUnderstory(near, far, shadow)
	const root = { tier: DETAIL_TIER_ID, paramsVersion: 1 }
	const parent = { tier: 0, paramsVersion: 1, origin: [-4096, -4096], size: 8192, basins: [] }
	const terrain = { ...shore, getEntryForWorld: (x, z, minSize) => minSize ? parent : root }
	function visit(x, elevation, settings = state) {
		camera.position.set(x, sea + elevation, 8)
		camera.rotation.x = -0.2
		camera.updateMatrixWorld()
		for (let i = 0; i < 60; i++) field(camera, terrain, settings)
		return [near, far, shadow].map(mesh => mesh.geometry.instanceCount)
	}
	// The detail readback can arrive before the basin survey or while
	// the height query still falls back to a neighbouring root's apron.
	parent.basins = null
	assert.ok(visit(4, 3).every(n => n === 0))
	parent.basins = []
	parent.origin[0] = 2048
	assert.ok(visit(4, 3).every(n => n === 0))
	parent.origin[0] = -4096
	const atHome = visit(4, 3)
	assert.ok(atHome[0] > 0 && atHome[1] > 0)
	assert.ok(atHome[0] <= 25 && atHome[1] <= 40 && atHome[2] <= 45)
	const attr = near.geometry.attributes.aRoot
	const home = attr.array.slice(), version = attr.version
	visit(4.02, 94)
	assert.equal(attr.version, version)
	assert.ok(visit(4, 700).every(n => n === 0))
	assert.ok(visit(4, 3, { ...state, vegetationDensity: 0 }).every(n => n === 0))
	visit(1256, 120)
	assert.deepEqual(visit(4, 3), atHome)
	assert.deepEqual(attr.array, home)
	terrain.paramsVersion++
	assert.ok(visit(4, 3).every(n => n === 0))
})

test('reeds follow the local lake level', () => {
	const level = state.waterHeight + 102 / state.terrainHeightScale
	const lake = { minX: -55, minZ: -55, maxX: 70, maxZ: 70, level }
	const parent = { tier: 0, basins: [lake] }
	const flooded = { ...shore, getEntryForWorld: () => parent }
	assert.ok(growCell(0, 0, shore, state).items.length)
	assert.equal(growCell(0, 0, flooded, state).items.length, 0)
	const bank = { ...flooded, getHeight: () => sea + 102.5 }
	assert.ok(growCell(0, 0, bank, state).items.length > 0)
})
