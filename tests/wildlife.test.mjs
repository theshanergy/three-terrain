import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { DETAIL_ROOT_SIZE, LOD_DEFAULTS, ROOT_APRON_TEXELS, ROOT_SLOT_SIZE } from '../config/renderer.js'
import { CAPACITY, RANGE, REACH, createTerritories, flightPose, soaringWeather } from '../utils/wildlife/flight.js'
import { hawkGeometry } from '../utils/wildlife/hawkGeometry.js'

function landscape(height = 0.4, trees = 0) {
	const size = LOD_DEFAULTS.rootSize
	const step = size / (ROOT_SLOT_SIZE - 1 - 2 * ROOT_APRON_TEXELS)
	const pixels = new Float32Array(4 * ROOT_SLOT_SIZE ** 2)
	for (let i = 0; i < pixels.length; i += 4) {
		pixels[i] = height
		pixels[i + 3] = trees
	}
	return {
		terrainHeightScale: 4096, waterHeight: 0.36, computeVersion: 0, paramsVersion: 0,
		pixels, reads: 0,
		getEntryForWorld(x, z, cover) {
			assert.ok(cover > DETAIL_ROOT_SIZE)
			++this.reads
			return {
				pixels: this.pixels, paramsVersion: 0, sampleSize: step * ROOT_SLOT_SIZE,
				sampleOrigin: [x, z].map(n => size * Math.floor(n / size) - (ROOT_APRON_TEXELS + 0.5) * step),
			}
		},
	}
}

const eye = { x: -3, z: 162 }

test('hunting grounds favour open terrain and avoid water and alpine ice', () => {
	const sum = site => {
		const territories = createTerritories()
		let count = 0
		for (let seed = 0; seed < 40; ++seed) count += territories(eye, site, seed).length
		return count
	}
	const meadow = sum(landscape())
	assert.ok(meadow > 120 && meadow < 400)
	assert.ok(meadow > 2 * sum(landscape(0.4, 1)))
	assert.equal(sum(landscape(0.35)), 0)
	assert.equal(sum(landscape(0.63)), 0)
})

test('streaming and return visits preserve occupied territories and reject stale terrain', () => {
	const site = landscape()
	const routes = createTerritories()
	const initial = routes(eye, site, 3).slice()
	assert.ok(initial.length > 1 && initial.length <= CAPACITY)
	const reads = site.reads
	for (let i = 0; i < 80; ++i) {
		++site.computeVersion
		routes(eye, site, 3)
	}
	assert.equal(site.reads, reads)
	let last = initial
	for (const x of [2, 500, 900, 902, 1800, -10400, -148]) {
		const at = { x, z: eye.z }
		const visible = routes(at, site, 3).slice()
		assert.deepEqual(visible, createTerritories()(at, site, 3))
		for (const r of last) {
			if (Math.hypot(r.x - x, r.z - eye.z) < RANGE + REACH) assert.ok(visible.includes(r))
		}
		last = visible
	}
	assert.deepEqual(routes(eye, site, 3), initial)
	assert.notDeepEqual(routes(eye, site, 71), initial)
	site.paramsVersion++
	assert.equal(routes(eye, site, 3).length, 0)
	const late = landscape()
	const pixels = late.pixels
	late.pixels = null
	assert.equal(routes(eye, late, 3).length, 0)
	late.pixels = pixels
	late.computeVersion++
	assert.deepEqual(routes(eye, late, 3), initial)
})

test('ridge turns and thermals stay inside the surveyed clearance envelope at gliding speed', () => {
	const site = landscape()
	// Intermittent outcrops throughout the site should affect the whole
	// flight envelope, never cause abrupt height changes over an outcrop.
	for (let i = 0; i < site.pixels.length; i += 4 * 7) site.pixels[i] = 0.43
	const routes = createTerritories()
	let total = 0, flapping = 0, ridge = 0, thermal = 0
	for (let seed = 0; seed < 5; ++seed) for (const r of routes(eye, site, seed)) {
		if (r.ridge) ++ridge
		else ++thermal
		assert.ok(r.span >= 1.14 && r.span <= 1.33)
		let prev = flightPose({}, r, 0, 0, 0)
		for (let i = 1; i <= 900; ++i) {
			const p = flightPose({}, r, i / 8, 0, 0)
			assert.ok(Math.hypot(p.x - r.x, p.z - r.z) < REACH)
			assert.ok(p.y > 0.43 * site.terrainHeightScale + 29)
			assert.ok(Math.abs(p.y - prev.y) * 8 < 2.4)
			const speed = Math.hypot(p.x - prev.x, p.z - prev.z) * 8
			assert.ok(speed > 6 && speed < 20)
			assert.ok(Math.abs(p.bank) < 0.75 && Math.abs(p.pitch) < 0.32)
			assert.ok(Math.cos(p.yaw - Math.atan2(p.x - prev.x, p.z - prev.z)) > 0.995)
			assert.ok(Math.abs(p.bank - prev.bank) < 0.06)
			if (Math.abs(p.shoulder) > 0.16) flapping++
			total++
			prev = p
		}
	}
	assert.ok(ridge && thermal)
	assert.ok(flapping / total > 0.01 && flapping / total < 0.12)
})

test('soaring fades out in darkness, driving rain and gales', () => {
	assert.equal(soaringWeather(0.6, 0, 3), 1)
	assert.equal(soaringWeather(-0.1, 0, 3), 0)
	assert.equal(soaringWeather(0.6, 1, 3), 0)
	assert.equal(soaringWeather(0.6, 0, 18), 0)
	const dawn = soaringWeather(0.07, 0, 3)
	assert.ok(dawn > 0 && dawn < 1)
})

test('bind pose spans one metre before scaling and both detail levels retain the full wings', async t => {
	const file = await readFile(new URL('../public/assets/models/environment/hawk.glb', import.meta.url))
	// No DOM or texture decode is required for the geometry check.
	const { self, createImageBitmap } = globalThis
	globalThis.self = globalThis
	globalThis.createImageBitmap = async () => ({})
	t.after(() => {
		if (self === undefined) delete globalThis.self
		else globalThis.self = self
		if (createImageBitmap === undefined) delete globalThis.createImageBitmap
		else globalThis.createImageBitmap = createImageBitmap
	})
	const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
	const gltf = await loader.parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.length), '')
	const { geometry, map, bodyIndices } = hawkGeometry(gltf.scene)
	assert.ok(map?.isTexture && bodyIndices < geometry.index.count / 2)
	const p = geometry.attributes.position
	for (const length of [bodyIndices, geometry.index.count]) {
		let left = 0, right = 0
		for (let i = 0; i < length; ++i) {
			const x = p.getX(geometry.index.getX(i))
			left = Math.min(left, x)
			right = Math.max(right, x)
		}
		assert.ok(Math.abs(left + 0.5) < 0.002 && Math.abs(right - 0.5) < 0.002)
	}
})
