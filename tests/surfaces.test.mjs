import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TERRAIN_DEFAULTS } from '../config/terrain.js'

const ids = JSON.parse(readFileSync(new URL('../config/surfaces.json', import.meta.url)))
test('each surface has a matching albedo and relief slice at every mip level', () => {
	const layers = TERRAIN_DEFAULTS.terrainLayers.filter(layer => layer.surface)
	assert.deepEqual(new Set(layers.map(layer => layer.surface)), new Set(Object.keys(ids)))
	for (const [name, size] of [['albedo', 1024], ['detail', 512]]) {
		const file = readFileSync(new URL('../public/assets/surfaces/' + name + '.ktx2', import.meta.url))
		assert.equal(file.toString('ascii', 1, 7), 'KTX 20')
		assert.equal(file.readUInt32LE(20), size)
		assert.equal(file.readUInt32LE(24), size)
		assert.equal(file.readUInt32LE(32), Object.keys(ids).length)
		assert.equal(file.readUInt32LE(40), Math.log2(size) + 1)
		const descriptor = file.readUInt32LE(48)
		assert.equal(file[descriptor + 14], name === 'albedo' ? 2 : 1, 'sRGB or linear transfer')
	}
})
