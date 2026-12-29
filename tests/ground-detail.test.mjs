import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Mesh, PerspectiveCamera } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { TERRAIN_DEFAULTS } from '../config/terrain.js'
import { DETAIL_TIER_ID, LOD_DEFAULTS } from '../config/renderer.js'
import { createField } from '../utils/groundDetail/field.js'
import { buildCell, candidatesAt, surfaceAt } from '../utils/groundDetail/placement.js'
import { contactGeometry, packScans, scanGeometry } from '../utils/groundDetail/scans.js'

// Feed the shipped geometry, LODs and support poses through the actual loader.
// Leave image decoding to the browser and preserve the binary chunk offsets.
async function loadGeometry() {
	const glb = readFileSync(new URL('../public/assets/ground-detail/field.glb', import.meta.url))
	const bytes = glb.readUInt32LE(12)
	const doc = JSON.parse(glb.subarray(20, 20 + bytes))
	for (const key of ['images', 'textures', 'materials', 'extensionsUsed', 'extensionsRequired']) delete doc[key]
	for (const mesh of doc.meshes) delete mesh.primitives[0].material
	glb.write(JSON.stringify(doc).padEnd(bytes), 20)
	const asset = await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), '')
	return Object.fromEntries(asset.scene.children.map(node => [node.name, node]))
}

const nodes = await loadGeometry()
const { profiles, table } = packScans(nodes)
const state = { ...TERRAIN_DEFAULTS, ...LOD_DEFAULTS, invalidateShadows() {} }
const sea = state.terrainHeightScale * state.waterHeight
const noise = () => 0.62
const shore = {
	coreReady: true, paramsVersion: 1,
	getHeight: () => sea + 1.7,
	sampleChannel: (x, z, channel) => channel === 3 ? 0.85 : 0.15,
}

test('both scan LODs fit the vertex table and each piece of wood has a support pose for every roll', () => {
	const near = scanGeometry(true, 1)
	const far = scanGeometry(false, 1)
	assert.equal(profiles.length, Object.keys(nodes).filter(name => name.startsWith('near')).length)
	assert.ok(table.image.data.every(Number.isFinite))
	for (const [id, profile] of profiles.entries()) {
		assert.ok(nodes['near' + id].geometry.index.count <= near.attributes.position.count)
		if (profile.far === null) assert.equal(profile.poses.length, 12)
		else assert.ok(nodes['far' + id].geometry.index.count <= far.attributes.position.count)
	}
})

test('ground sampling interpolates the two triangles separately on a non-planar negative-coordinate tile', () => {
	const terrain = { getHeight: (x, z) => x * z }
	assert.deepEqual(surfaceAt(terrain, -1.5, -1.5, 2), { x: -1.5, z: -1.5, y: 2, dx: -2, dz: -2 })
	assert.equal(surfaceAt(terrain, -0.5, -0.5, 2).y, 0)
	assert.equal(surfaceAt(terrain, -1, -1, 2).y, 0)
})

function assertGrounded({ matrix: m, profile, height }, terrain) {
	const { data, width } = table.image
	for (const lod of ['near', 'far']) {
		if (profile[lod] === null) continue
		const count = nodes[lod + profiles.indexOf(profile)].geometry.index.count
		let min = Infinity, max = -Infinity
		for (let i = 0; i < count; i++) {
			const k = profile[lod] * width * 4 + i * 8
			const x = m[0] * data[k] + m[4] * data[k + 1] + m[8] * data[k + 2] + m[12]
			const y = m[1] * data[k] + m[5] * data[k + 1] + m[9] * data[k + 2] + m[13]
			const z = m[2] * data[k] + m[6] * data[k + 1] + m[10] * data[k + 2] + m[14]
			const clearance = (y - surfaceAt(terrain, x, z, state.minTileSize / state.tileResolution).y) / height
			min = Math.min(min, clearance)
			max = Math.max(max, clearance)
		}
		assert.ok(min < -0.05 && max > 0.1)
	}
}

test('the transformed scan vertices penetrate the bank without burying the entire model', () => {
	const terrain = { ...shore, getHeight: x => sea + 1.7 + 0.12 * x }
	const seen = new Set()
	for (let cell = 0; cell < 32 && seen.size < profiles.length; cell++) {
		const world = { ...state, worldSeed: cell }
		for (const item of buildCell(0, cell, terrain, world, profiles, noise).items) {
			if (seen.has(item.profile)) continue
			seen.add(item.profile)
			assertGrounded(item, terrain)
		}
	}
	assert.equal(seen.size, profiles.length)
})

test('the same seed regenerates the same clusters while submerged cells remain empty', () => {
	const cell = buildCell(-2, -3, shore, state, profiles, noise)
	assert.ok(cell.items.length > 0)
	assert.deepEqual(buildCell(-2, -3, shore, state, profiles, noise), cell)
	const coarse = buildCell(-2, -3, shore, state, profiles, noise, [], false)
	assert.deepEqual(cell.items.slice(0, coarse.items.length), coarse.items)
	assert.ok(cell.items.length > coarse.items.length)
	const alternate = buildCell(-2, -3, shore, { ...state, worldSeed: 21 }, profiles, noise)
	assert.notDeepEqual(alternate.items[0]?.matrix, cell.items[0].matrix)
	const ocean = { ...shore, getHeight: () => sea - 20 }
	assert.equal(buildCell(-2, -3, ocean, state, profiles, noise).items.length, 0)
})

test('distance bands never skip a visible stone or change instance ordering', () => {
	const cell = buildCell(0, 0, shore, state, profiles, noise)
	for (let d = 0; d <= cell.reach; d++) {
		const visible = item => item.range > d
		assert.deepEqual(candidatesAt(cell, d).filter(visible), cell.items.filter(visible))
	}
})

test('steep alpine rock is seated deeper than loose fragments at the shore', () => {
	const cliff = { ...shore, getHeight: (x, z) => sea + 1200 + x * 0.69 + Math.sin(z) * 0.12 }
	const { items } = buildCell(0, 0, cliff, state, profiles, noise)
	assert.ok(items.length > 0)
	for (const item of items) {
		assert.ok(item.cover > 0.9)
		assert.ok(item.bury > 0.54)
		assertGrounded(item, cliff)
	}
	// Banks like the lee shore can read as suspended boulders even when
	// a rock intersects the slope. Leave the exposed face clear.
	for (const slope of [0.82, 0.96, 1.6]) {
		const wall = { ...shore, getHeight: x => sea + 200 + x * slope }
		assert.equal(buildCell(0, 0, wall, state, profiles, noise).items.length, 0)
	}
})

test('streaming respects draw limits, cache invalidation, altitude and return from a teleport', () => {
	const camera = new PerspectiveCamera(60, 16 / 9, 0.5, 50000)
	const near = new Mesh(scanGeometry(true, 4))
	const far = new Mesh(scanGeometry(false, 12))
	const contact = new Mesh(contactGeometry(8))
	const field = createField(profiles, noise, near, far, contact)
	const entry = { tier: DETAIL_TIER_ID, paramsVersion: 1 }
	const parent = { tier: 0, paramsVersion: 1, origin: [-8192, -8192], size: 16384, basins: [] }
	const terrain = { ...shore, getEntryForWorld: (x, z, minSize) => minSize ? parent : entry }
	function travel(x, altitude = 6) {
		camera.position.set(x, sea + altitude, -5)
		camera.rotation.x = -0.22
		camera.updateMatrixWorld()
		for (let i = 0; i < 64; i++) field(camera, terrain, state)
		return [near, far, contact].map(mesh => mesh.geometry.instanceCount)
	}
	const counts = travel(-2)
	const first = near.geometry.attributes.aTransform.array.slice()
	assert.equal(counts[0], 4)
	assert.equal(counts[1], 12)
	assert.ok(counts[2] > 0 && counts[2] <= 8)
	terrain.paramsVersion = 2
	assert.deepEqual(travel(-2), [0, 0, 0])
	entry.paramsVersion = 2
	assert.deepEqual(travel(-2), [0, 0, 0])
	parent.paramsVersion = 2
	assert.deepEqual(travel(-2, 900), [0, 0, 0])
	travel(5000)
	assert.deepEqual(travel(-2), counts)
	assert.deepEqual(near.geometry.attributes.aTransform.array, first)
})
