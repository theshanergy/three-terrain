import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { BoxGeometry, Group, Matrix4, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera } from 'three'

import { TERRAIN_DEFAULTS } from '../config/terrain.js'
import {
	ROOT_SLOT_SIZE, ROOT_APRON_TEXELS, DETAIL_ROOT_SIZE, DETAIL_TIER_ID, DETAIL_BLEND_START, DETAIL_BLEND_END,
} from '../config/renderer.js'
import { getModelVegetation } from '../utils/terrain/layerUtils.js'
import { PATCH_SIZE, STEM_STRIDE, populatePatch, prepareStands, rootOffsets } from '../utils/terrain/vegetationGeneration.js'
import { createForest } from '../utils/forest/stream.js'

const atlas = JSON.parse(readFileSync(new URL('../config/treeImpostorAtlas.json', import.meta.url)))
const models = getModelVegetation(TERRAIN_DEFAULTS.terrainLayers).map(definition => ({
	definition, row: atlas.types.findIndex(type => type.name === definition.name),
}))
const stands = prepareStands(models)

function root(origin = [0, 0], size = 512, channels = [0.41, 0.5, 1, 1]) {
	const texel = size / (ROOT_SLOT_SIZE - 1 - 2 * ROOT_APRON_TEXELS)
	const pixels = new Float32Array(ROOT_SLOT_SIZE ** 2 * 4)
	for (let i = 0; i < pixels.length; i += 4) pixels.set(channels, i)
	return {
		origin, size, pixels, sampleSize: texel * ROOT_SLOT_SIZE,
		sampleOrigin: origin.map(x => x - texel * (ROOT_APRON_TEXELS + 0.5)),
		hasReadback: true, paramsVersion: 0, tier: 0,
		hasTrees: true, maxHeight: channels[0],
		treeGrid: new Uint8Array(64).fill(1), maxHeightGrid: new Float32Array(64).fill(channels[0]),
	}
}

function sample(entry, settings = {}, x = entry.origin[0], z = entry.origin[1]) {
	return populatePatch(x, z, entry, stands, { ...TERRAIN_DEFAULTS, ...settings })
}

test('seeds, root resolution and density preserve a stable population of anchored trees', () => {
	const entry = root([-512, -512])
	const full = sample(entry, {}, -256, -256)
	assert.ok(full.length > 100 * STEM_STRIDE)
	assert.deepEqual(full, sample(root([-2048, -2048], 2048), {}, -256, -256))
	assert.notDeepEqual(full, sample(entry, { worldSeed: 8 }, -256, -256))
	const sites = new Map()
	for (let i = 0; i < full.length; i += STEM_STRIDE) {
		const [x, y, z, width, height, yaw, row] = full.subarray(i, i + STEM_STRIDE)
		assert.ok(x >= -256 && x < 0 && z >= -256 && z < 0 && !sites.has(x + ',' + z))
		assert.ok(Math.abs(y - (0.41 * TERRAIN_DEFAULTS.terrainHeightScale - 0.10)) < 0.001)
		assert.ok(width > 0 && height > 0 && yaw >= 0 && yaw < 2 * Math.PI)
		assert.ok(atlas.types[Math.floor(row)])
		sites.set(x + ',' + z, full.subarray(i, i + STEM_STRIDE))
	}
	const sparse = sample(entry, { vegetationDensity: 0.35 }, -256, -256)
	assert.ok(sparse.length && sparse.length < full.length)
	for (let i = 0; i < sparse.length; i += STEM_STRIDE) {
		assert.deepEqual(sparse.subarray(i, i + STEM_STRIDE), sites.get(sparse[i] + ',' + sparse[i + 2]))
	}
})

test('the shared habitat mask rejects dunes, bare rock, steep slopes, water and snow', () => {
	for (const site of [[0.41, 0.5, 1, 0.55], [0.41, 0.5, 0, 1], [0.35, 0, 1, 1], [0.50, 0.5, 1, 1]]) {
		assert.equal(sample(root([0, 0], 512, site)).length, 0)
	}
	const cliff = root()
	for (let i = 0; i < cliff.pixels.length; i += 8) cliff.pixels[i] += 0.002
	assert.equal(sample(cliff).length, 0)
	const barren = root()
	barren.treeGrid.fill(0)
	assert.equal(sample(barren).length, 0)
	assert.equal(sample(root(), { vegetationDensity: 0 }).length, 0)
})

test('sheltered groves retain their planting sites and use the original pines and snags', () => {
	const entry = root([-512, -512])
	const names = new Set()
	assert.equal(stands[0].density, 4480)
	for (let z = -512; z < 0; z += PATCH_SIZE) for (let x = -512; x < 0; x += PATCH_SIZE) {
		const data = sample(entry, {}, x, z)
		for (let i = 0; i < data.length; i += STEM_STRIDE) {
			const packed = data[i + 6]
			const name = atlas.types[Math.floor(packed)].name
			if (packed % 1 >= 0.5) assert.equal(name, 'pine_medium')
			else names.add(name)
		}
	}
	assert.deepEqual([...names].sort(), ['pine_dead', 'pine_large', 'pine_large_02', 'pine_medium'])
})

test('sea stacks stay bare at both terrain resolutions while wider uplands support stands', () => {
	for (const size of [512, 2048]) {
		const entry = root([0, 0], size)
		const center = size / 2 - PATCH_SIZE / 2
		const texel = entry.sampleSize / ROOT_SLOT_SIZE
		const island = radius => {
			for (let z = 0; z < ROOT_SLOT_SIZE; ++z) for (let x = 0; x < ROOT_SLOT_SIZE; ++x) {
				const dx = entry.sampleOrigin[0] + (x + 0.5) * texel - center
				const dz = entry.sampleOrigin[1] + (z + 0.5) * texel - center
				entry.pixels[(z * ROOT_SLOT_SIZE + x) * 4] = Math.hypot(dx, dz) < radius ? 0.40 : 0.34
			}
			return sample(entry, {}, center - PATCH_SIZE / 2, center - PATCH_SIZE / 2)
		}
		assert.equal(island(36).length, 0)
		const stand = island(124)
		assert.ok(stand.length > 24 * STEM_STRIDE)
		for (let i = 0; i < stand.length; i += STEM_STRIDE) {
			assert.ok(Math.hypot(stand[i] - center, stand[i + 2] - center) < 119)
		}
	}
})

test('saplings occupy unclaimed sites, retain mature stems and vary in height even within one patch', () => {
	const entry = root()
	const settings = { ...TERRAIN_DEFAULTS, vegetationDensity: 2 }
	const canopy = populatePatch(0, 0, entry, stands, settings, false)
	const grove = populatePatch(0, 0, entry, stands, settings, true)
	const heights = []
	let adult = 0
	for (let i = 0; i < grove.length; i += STEM_STRIDE) {
		const x = grove[i], z = grove[i + 2]
		for (let j = 0; j < i; j += STEM_STRIDE) {
			const dx = x - grove[j], dz = z - grove[j + 2]
			assert.ok(dx * dx + dz * dz >= 1.4 ** 2)
		}
		if (x === canopy[adult] && z === canopy[adult + 2]) {
			assert.deepEqual(grove.subarray(i, i + STEM_STRIDE), canopy.subarray(adult, adult + STEM_STRIDE))
			adult += STEM_STRIDE
		} else {
			const type = atlas.types[Math.floor(grove[i + 6])]
			heights.push(grove[i + 4] * type.frameSize * 0.82)
		}
	}
	assert.equal(adult, canopy.length)
	assert.ok(Math.min(...heights) < 3 && Math.max(...heights) > 7)
})

test('all atlas rows match the embedded model LODs and the precise GLBs used in the bake', () => {
	assert.equal(atlas.width, atlas.tileSize * atlas.azimuths.length)
	assert.equal(atlas.height, atlas.tileSize * atlas.elevations.length * models.length)
	for (const { model, sha256 } of atlas.sources) {
		const data = readFileSync(new URL('../public' + model, import.meta.url))
		assert.equal(createHash('sha256').update(data).digest('hex'), sha256)
		const gltf = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)))
		assert.ok(gltf.extensionsRequired.includes('KHR_draco_mesh_compression'))
		assert.equal(gltf.images.some(image => image.uri), false)
		for (const { definition, row } of models.filter(m => m.definition.model === model)) {
			assert.equal(atlas.types[row].mesh, definition.meshes.lod0)
			assert.ok(atlas.types[row].halfWidth > 0 && atlas.types[row].halfWidth < 0.5)
			for (const name of Object.values(definition.meshes)) assert.ok(gltf.nodes.some(node => node.name === name))
		}
	}
})

test('streaming retains each color tree once as a camera rises, then releases an abandoned patch', () => {
	const entry = root()
	const group = new Group()
	const camera = new PerspectiveCamera(52, 1.6)
	camera.rotation.x = -Math.PI / 2
	const terrain = {
		paramsVersion: 0, computeVersion: 1,
		getEntryForWorld: (x, z) => (x === 128 && z === 128 ? entry : undefined),
	}
	const settings = { ...TERRAIN_DEFAULTS, invalidateShadows() {} }
	const material = new MeshBasicMaterial()
	const geometry = new BoxGeometry()
	const mock = models.map(model => ({ ...model, lods: [0, 1, 2].map(lod => [{
		geometry, material, depthMaterial: lod === 0 ? material : null, foliage: true, transform: new Matrix4(),
	}]) }))
	const stream = createForest(group, mock, atlas, { color: material, depth: material })
	const expected = sample(entry).length / STEM_STRIDE
	for (const agl of [2, 140, 600]) {
		camera.position.set(128, 0.41 * settings.terrainHeightScale + agl, 128)
		stream.update(camera, terrain, settings, 4600)
		let count = 0
		for (const mesh of group.children) {
			if (!mesh.visible) continue
			if (mesh.isInstancedMesh) count += mesh.count
			else {
				const shape = mesh.geometry.getAttribute('aTreeShape')
				for (let i = 0; i < mesh.geometry.instanceCount; ++i) if (shape.getX(i) > 0) ++count
			}
		}
		assert.equal(count, expected)
	}
	const cards = group.children.find(mesh => mesh.geometry.isInstancedBufferGeometry)
	const shadow = new OrthographicCamera(-50, 50, 50, -50, 1, 3000)
	shadow.position.copy(camera.position)
	shadow.quaternion.copy(camera.quaternion)
	for (const x of [8000, 128]) {
		shadow.position.x = x
		shadow.updateMatrixWorld()
		cards.onBeforeShadow(null, cards, camera, shadow)
		assert.equal(cards.geometry.instanceCount, x === 128 ? expected : 0)
		cards.onAfterShadow()
		assert.equal(cards.geometry.instanceCount, expected)
	}
	camera.position.x += 8000
	stream.update(camera, terrain, settings, 4600)
	assert.equal(group.children.some(mesh => mesh.visible), false)
	stream.dispose()
	assert.equal(group.children.length, 0)
	geometry.dispose()
	material.dispose()
})

test('wet and dry roots interpolate both grids at the same world coordinates', () => {
	const coarse = root([-2048, 0], 2048)
	const detail = root([-DETAIL_ROOT_SIZE, 0], DETAIL_ROOT_SIZE)
	const { terrainHeightScale, waterHeight } = TERRAIN_DEFAULTS
	const water = waterHeight * terrainHeightScale
	const bed = (entry, x, z) => water + (entry === coarse ? 10 : 3) + x * 0.04 + z * 0.02
	for (const entry of [coarse, detail]) {
		const texel = entry.sampleSize / ROOT_SLOT_SIZE
		for (let j = 0; j < ROOT_SLOT_SIZE; ++j) for (let i = 0; i < ROOT_SLOT_SIZE; ++i) {
			const x = entry.sampleOrigin[0] + (i + 0.5) * texel
			const z = entry.sampleOrigin[1] + (j + 0.5) * texel
			entry.pixels[(j * ROOT_SLOT_SIZE + i) * 4] = bed(entry, x, z) / terrainHeightScale
		}
	}
	const roots = new Float32Array([-232.25, 0, 0.5, 1, 1, 0, 0, -0.25, 0, 248.75, 1, 1, 0, 0])
	const [wet, wetChange, dry, dryChange] = rootOffsets(roots, coarse, detail, TERRAIN_DEFAULTS)
	assert.ok(Math.abs(wet - water) < 0.0005)
	assert.ok(Math.abs(dry - bed(detail, roots[7], roots[9])) < 0.0005)
	assert.ok(Math.abs(wetChange + 7) < 0.0005 && Math.abs(dryChange + 7) < 0.0005)
})

test('a flight across cached detail roots preserves tier-zero trees and follows the 3D terrain blend', () => {
	const coarse = root([0, 0], 2048)
	const detail = root([0, 0], DETAIL_ROOT_SIZE, [0.415, 0.5, 0, 0])
	detail.tier = DETAIL_TIER_ID
	detail.hasTrees = false // habitat decisions must still use the coarse sample
	let cached = false
	let localReads = 0
	const terrain = {
		paramsVersion: 0, computeVersion: 1,
		getEntryForWorld(x, z, size) {
			if (x !== 128 || z !== 128) return
			if (size > DETAIL_ROOT_SIZE) return coarse
			++localReads
			return cached ? detail : coarse
		},
	}
	const settings = { ...TERRAIN_DEFAULTS, invalidateShadows() {} }
	const group = new Group()
	const camera = new PerspectiveCamera(52, 1.6)
	const material = new MeshBasicMaterial()
	// Force an all-card population so we can inspect the world-space roots
	// directly, independently of the particular mesh LOD selected.
	const stream = createForest(group, models.map(m => ({ ...m, lods: [] })), atlas, { color: material, depth: material })
	const visit = (x, y, z) => {
		camera.position.set(x, y, z)
		stream.update(camera, terrain, settings, 4600)
		const active = group.children.filter(mesh => mesh.visible)
		assert.equal(active.length, 1)
		const { geometry } = active[0]
		return geometry.getAttribute('aTreeOrigin').data.array.slice(0, geometry.instanceCount * STEM_STRIDE)
	}
	const far = visit(1800, 2200, 128)
	assert.deepEqual(far, populatePatch(0, 0, coarse, stands, settings, false))
	assert.equal(localReads, 0)
	const expected = sample(coarse)
	const [x, y, z] = expected
	const surface = detail.pixels[0] * settings.terrainHeightScale
	const change = (detail.pixels[0] - coarse.pixels[0]) * settings.terrainHeightScale
	assert.deepEqual(visit(x, surface + 80, z), expected)
	cached = true
	++terrain.computeVersion
	for (const t of [0, 0.25, 0.5, 0.75, 1]) {
		const d = DETAIL_BLEND_START + t * (DETAIL_BLEND_END - DETAIL_BLEND_START)
		const roots = visit(x, surface + d, z)
		assert.equal(roots.length, expected.length)
		assert.ok(Math.abs(roots[1] - (y + change * (1 - t * t * (3 - 2 * t)))) < 0.0005)
		assert.deepEqual(roots.subarray(2, STEM_STRIDE), expected.subarray(2, STEM_STRIDE))
	}
	const half = (DETAIL_BLEND_START + DETAIL_BLEND_END) / 2
	const oblique = visit(x + 0.6 * half, surface + 0.8 * half, z)
	assert.ok(Math.abs(oblique[1] - (y + 0.5 * change)) < 0.0005)
	assert.deepEqual(visit(x, surface + 900, z), expected)
	localReads = 0
	assert.deepEqual(visit(1800, 2200, 128), far)
	assert.equal(localReads, 0)
	stream.dispose()
	material.dispose()
})

test('an empty patch left by fading saplings cannot corrupt the next shadow draw', () => {
	const settings = { ...TERRAIN_DEFAULTS, vegetationDensity: 0.004, invalidateShadows() {} }
	const east = root([0, 0], 2048), west = root([-2048, 0], 2048)
	const terrain = {
		paramsVersion: 0, computeVersion: 1,
		getEntryForWorld(x, z) {
			if (z === 128 && Math.abs(x) === 128) return x > 0 ? east : west
		},
	}
	// The first patch in a pass to the east has only young trees. The
	// second still contains adults after both leave the recruitment ring.
	assert.ok(sample(east, settings).length)
	assert.equal(populatePatch(0, 0, east, stands, settings, false).length, 0)
	const adults = populatePatch(-256, 0, west, stands, settings, false).length / STEM_STRIDE
	assert.ok(adults)
	const group = new Group()
	const camera = new PerspectiveCamera(52, 1.6)
	const light = new OrthographicCamera(-2200, 2200, 2200, -2200, 1, 5000)
	light.position.set(0, 1600, 2500)
	light.updateMatrixWorld()
	const material = new MeshBasicMaterial()
	const stream = createForest(group, models.map(m => ({ ...m, lods: [] })), atlas, { color: material, depth: material })
	for (const x of [128, 1280, 128, 1280]) {
		camera.position.set(x, 4000, 128)
		for (let i = 0; i < 3; ++i) stream.update(camera, terrain, settings, 4600)
		const [cards] = group.children.filter(mesh => mesh.visible)
		cards.onBeforeShadow(null, cards, camera, light)
		if (x === 1280) assert.equal(cards.geometry.instanceCount, adults)
		cards.onAfterShadow()
	}
	stream.dispose()
	material.dispose()
})
