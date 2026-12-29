import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BoxGeometry, Group, Matrix4, MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three'
import { WIND } from '../config/environment.js'
import { TERRAIN_DEFAULTS } from '../config/terrain.js'
import { LOD_DEFAULTS, ROOT_APRON_TEXELS, ROOT_SLOT_SIZE } from '../config/renderer.js'
import { LEAN, COAST_LEAN, createForest } from '../utils/forest/stream.js'
import { getModelVegetation } from '../utils/terrain/layerUtils.js'
import { PATCH_SIZE, STEM_STRIDE, prepareStands, populatePatch } from '../utils/terrain/vegetationGeneration.js'

const atlas = JSON.parse(readFileSync(new URL('../config/treeImpostorAtlas.json', import.meta.url)))
const models = getModelVegetation(TERRAIN_DEFAULTS.terrainLayers).map(definition => ({
	definition, row: atlas.types.findIndex(t => t.name === definition.name),
}))
const stands = prepareStands(models)

function hillside(height) {
	const size = LOD_DEFAULTS.rootSize
	const step = size / (ROOT_SLOT_SIZE - 2 * ROOT_APRON_TEXELS - 1)
	const pixels = new Float32Array(ROOT_SLOT_SIZE ** 2 * 4)
	for (let i = 0; i < pixels.length; i += 4) pixels.set([height, 0.5, 1, 1], i)
	return {
		pixels, sampleOrigin: Array(2).fill(-(0.5 + ROOT_APRON_TEXELS) * step),
		size, sampleSize: ROOT_SLOT_SIZE * step, origin: [0, 0],
		hasReadback: true, paramsVersion: 0, hasTrees: true,
		maxHeight: height, maxHeightGrid: [height], treeGrid: [1],
	}
}

test('the cohort bit separates recruits from short adults of the same species', () => {
	for (const elevation of [0.405, 0.457]) {
		const tile = hillside(elevation)
		const close = populatePatch(0, 0, tile, stands, TERRAIN_DEFAULTS, true)
		const far = populatePatch(0, 0, tile, stands, TERRAIN_DEFAULTS, false)
		let count = 0, recruits = 0, shortAdults = 0
		for (let i = 0; i < close.length; i += STEM_STRIDE) {
			const packed = close[i + 6]
			const row = Math.floor(packed)
			const young = packed - row >= 0.5
			if (young) {
				assert.equal(atlas.types[row].name, 'pine_medium')
				++recruits
				continue
			}
			assert.deepEqual(close.subarray(i, i + STEM_STRIDE), far.subarray(count, count + STEM_STRIDE))
			if (atlas.types[row].name === 'pine_medium' && close[i + 4] * atlas.types[row].frameSize < 15) ++shortAdults
			count += STEM_STRIDE
		}
		assert.equal(count, far.length)
		assert.ok(shortAdults > 0 && recruits > 0)
	}
})

test('exposed coastal stands grow more densely and lower than matching inland terrain', () => {
	function grove(height) {
		const tile = hillside(height)
		const { pixels } = tile
		// Low, well-supported undulations, identical at both elevations.
		for (let i = 0; i < pixels.length; i += 4) pixels[i] += (i % 8 ? 2.4 : -2.4) / TERRAIN_DEFAULTS.terrainHeightScale
		let trees = 0, sum = 0
		for (let x = 0; x < 4 * PATCH_SIZE; x += PATCH_SIZE) {
			const data = populatePatch(x, 0, tile, stands, TERRAIN_DEFAULTS, false)
			for (let i = 0; i < data.length; i += STEM_STRIDE) {
				sum += data[i + 4] * atlas.types[Math.floor(data[i + 6])].frameSize
				++trees
			}
		}
		return { trees, mean: sum / trees }
	}
	const coastal = grove(0.373)
	const inland = grove(0.405)
	assert.ok(coastal.trees > inland.trees * 1.1)
	assert.ok(coastal.mean < inland.mean * 0.9)
	assert.equal(grove(TERRAIN_DEFAULTS.waterHeight).trees, 0)
})

function capTile(radius, meters, surrounding) {
	const { waterHeight, terrainHeightScale } = TERRAIN_DEFAULTS
	const tile = hillside(waterHeight + meters / terrainHeightScale)
	const step = tile.sampleSize / ROOT_SLOT_SIZE
	for (let j = 0; j < ROOT_SLOT_SIZE; ++j) for (let i = 0; i < ROOT_SLOT_SIZE; ++i) {
		const x = tile.sampleOrigin[0] + (i + 0.5) * step - PATCH_SIZE / 2
		const z = tile.sampleOrigin[1] + (j + 0.5) * step - PATCH_SIZE / 2
		if (Math.hypot(x, z) > radius) tile.pixels[4 * (j * ROOT_SLOT_SIZE + i)] = waterHeight + surrounding / terrainHeightScale
	}
	return tile
}

function cap(radius, meters, surrounding, density = 1) {
	const tile = capTile(radius, meters, surrounding)
	return populatePatch(0, 0, tile, stands, { ...TERRAIN_DEFAULTS, vegetationDensity: density }, false)
}

test('broad coastal shelves carry groves while low narrow islets stay bare above shallow water', () => {
	assert.equal(cap(35, 15, -0.5).length, 0)
	assert.equal(cap(35, 55, -4).length, 0)
	const broad = cap(82, 55, -4)
	assert.ok(broad.length >= 10 * STEM_STRIDE)
	for (let i = 0; i < broad.length; i += STEM_STRIDE) {
		assert.ok(Math.hypot(broad[i] - PATCH_SIZE / 2, broad[i + 2] - PATCH_SIZE / 2) < 76)
	}
})

test('marine exposure produces compact, wind-pruned stands on suitable caps only', () => {
	// A plateau at the same elevation with dry land in the surrounding
	// valley must not receive the extra stems of an offshore island.
	assert.deepEqual(cap(82, 150, -4), cap(82, 150, 3))
	const island = cap(82, 55, -4)
	const plateau = cap(82, 55, 3)
	assert.ok(island.length > 2.5 * plateau.length && island.length < 4.5 * plateau.length)
	function meanHeight(data) {
		let height = 0
		for (let i = 0; i < data.length; i += STEM_STRIDE) {
			height += data[i + 4] * atlas.types[Math.floor(data[i + 6])].frameSize
		}
		return height * STEM_STRIDE / data.length
	}
	assert.ok(meanHeight(island) < 0.9 * meanHeight(plateau))
	const sites = new Map()
	let downwind = 0
	for (let i = 0; i < island.length; i += STEM_STRIDE) {
		const tint = (2 * island[i + 6]) % 1
		assert.ok(island[i + 3] < 2.45 * island[i + 4])
		if (Math.cos(island[i + 5] - WIND.heading) * (tint - 0.5) > 0) ++downwind
		sites.set(island[i] + ',' + island[i + 2], island.subarray(i, i + STEM_STRIDE))
	}
	assert.equal(sites.size, island.length / STEM_STRIDE)
	assert.ok(downwind > 0.9 * sites.size)
	const sparse = cap(82, 55, -4, 0.5)
	assert.ok(sparse.length > 0 && sparse.length < island.length)
	for (let i = 0; i < sparse.length; i += STEM_STRIDE) {
		assert.deepEqual(sparse.subarray(i, i + STEM_STRIDE), sites.get(sparse[i] + ',' + sparse[i + 2]))
	}
})

function meshFixture(tile) {
	const terrain = {
		paramsVersion: 0, computeVersion: 0,
		getEntryForWorld: (x, z) => x === PATCH_SIZE / 2 && z === PATCH_SIZE / 2 ? tile : null,
	}
	const group = new Group()
	const camera = new PerspectiveCamera(52, 1.6)
	camera.position.set(PATCH_SIZE / 2, tile.maxHeight * TERRAIN_DEFAULTS.terrainHeightScale + 35, PATCH_SIZE / 2)
	camera.rotation.x = -Math.PI / 2
	const material = new MeshBasicMaterial()
	const geometry = new BoxGeometry()
	const leaf = { geometry, material, transform: new Matrix4(), foliage: true }
	const assets = models.map(m => ({ ...m, lods: [[{ ...leaf, depthMaterial: material }], [leaf], [leaf]] }))
	const forest = createForest(group, assets, atlas, { color: material, depth: material })
	const update = () => forest.update(camera, terrain, { ...TERRAIN_DEFAULTS, invalidateShadows() {} }, 4600)
	const dispose = () => {
		forest.dispose()
		material.dispose()
		geometry.dispose()
	}
	return { group, camera, update, dispose }
}

test('coastal lean agrees between meshes and shadow cards without tinting the original needles', () => {
	const { group, update, dispose } = meshFixture(capTile(100, 55, -4))
	update()
	const cards = group.children.find(m => m.geometry.isInstancedBufferGeometry).geometry
	const shape = cards.getAttribute('aTreeShape')
	const origin = cards.getAttribute('aTreeOrigin')
	const shadow = new Map()
	for (let i = 0; i < cards.instanceCount; ++i) {
		if (shape.getX(i) < 0) shadow.set(origin.getX(i) + ',' + origin.getZ(i), i)
	}
	const matches = [0, 0]
	let flagged = 0
	const matrix = new Matrix4()
	for (const mesh of group.children) {
		if (!mesh.isInstancedMesh) continue
		for (let i = 0; i < mesh.count; ++i) {
			mesh.getMatrixAt(i, matrix)
			const index = shadow.get(matrix.elements[12] + ',' + matrix.elements[14])
			if (index === undefined) continue
			const packed = shape.getW(index)
			const tint = (2 * packed) % 1
			const yaw = shape.getZ(index)
			if (yaw < 0) ++flagged
			const lean = (tint - 0.5) * (yaw < 0 ? COAST_LEAN : LEAN) * shape.getY(index)
			assert.ok(Math.abs(matrix.elements[4] - lean * Math.sin(yaw)) < 1e-6)
			assert.ok(Math.abs(matrix.elements[6] - lean * Math.cos(yaw)) < 1e-6)
			assert.equal(mesh.instanceColor, null)
			++matches[Math.floor((packed % 1) * 2)]
		}
	}
	assert.ok(flagged > 0 && matches[0] > 0 && matches[1] > 0)
	dispose()
})

test('off-screen meshes still cast, covering turns, wide lenses and water reflections', () => {
	const tile = hillside(0.373)
	const { group, camera, update, dispose } = meshFixture(tile)
	camera.position.z = 148
	const point = new Vector3()
	const water = TERRAIN_DEFAULTS.waterHeight * TERRAIN_DEFAULTS.terrainHeightScale
	const expected = populatePatch(0, 0, tile, stands, TERRAIN_DEFAULTS).length / STEM_STRIDE
	let omitted = 0
	for (const aspect of [0.8, 1.78, 3.2]) {
		camera.aspect = aspect
		camera.rotation.set(-0.18, -0.15, 0, 'YXZ')
		update()
		const meshes = new Set()
		let casters = 0
		const matrix = new Matrix4()
		for (const mesh of group.children) {
			if (!mesh.isInstancedMesh) continue
			if (mesh.castShadow) casters += mesh.count
			for (let i = 0; i < mesh.count; ++i) {
				mesh.getMatrixAt(i, matrix)
				meshes.add(matrix.elements[12] + ',' + matrix.elements[14])
			}
		}
		const { geometry } = group.children.find(m => m.geometry.isInstancedBufferGeometry)
		const shape = geometry.getAttribute('aTreeShape')
		const root = geometry.getAttribute('aTreeOrigin')
		const missing = []
		for (let i = 0; i < geometry.instanceCount; ++i) {
			if (shape.getX(i) < 0 && !meshes.has(root.getX(i) + ',' + root.getZ(i))) missing.push(i)
		}
		omitted += missing.length
		assert.equal(geometry.instanceCount + casters, expected)

		for (const yaw of [-0.39, 0.09]) for (const mirror of [false, true]) {
			const view = camera.clone()
			view.rotation.set(mirror ? 0.18 : -0.18, yaw, 0, 'YXZ')
			view.position.x += 7.9
			if (mirror) {
				view.position.y = 2 * water - camera.position.y
				view.fov = 360 / Math.PI * Math.atan(1.16 * Math.tan(camera.fov * Math.PI / 360))
			}
			view.updateProjectionMatrix()
			view.updateMatrixWorld()
			for (const i of missing) {
				const height = shape.getY(i) * atlas.types[Math.floor(shape.getW(i))].frameSize
				for (const y of [0, 0.45, 0.9]) {
					point.set(root.getX(i), root.getY(i) + y * height, root.getZ(i)).project(view)
					assert.ok(Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) > 1)
				}
			}
		}
	}
	assert.ok(omitted > 0)
	dispose()
})
