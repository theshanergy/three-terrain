// Usage: node tools/forest/bake.mjs <source folder> [output folder]
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

import { TERRAIN_DEFAULTS } from '../../config/terrain.js'
import { getModelVegetation } from '../../utils/terrain/layerUtils.js'
import { bakeAtlas } from './impostors.mjs'
import { makeModels, modelIO } from './models.mjs'

if (!process.argv[2]) throw Error('Prepare source textures as described in tools/forest/README.md')
const src = resolve(process.argv[2])
const staging = process.argv[3]
const models = staging || 'public/assets/models/environment'
const images = staging || 'public/assets/images/forest'
const config = staging || 'config'
await mkdir(models, { recursive: true })
await mkdir(images, { recursive: true })
const io = await modelIO()
await makeModels(io, src, models)

const definitions = getModelVegetation(TERRAIN_DEFAULTS.terrainLayers).filter(model => model.impostor)
const docs = new Map()
const sources = []
for (const { model } of definitions) {
	if (docs.has(model)) continue
	const path = models + '/' + basename(model)
	const sha256 = createHash('sha256').update(await readFile(path)).digest('hex')
	sources.push({ model, sha256 })
	docs.set(model, await io.read(path))
}
const types = definitions.map(({ name, model, meshes }) => ({ name, mesh: meshes.lod0, doc: docs.get(model) }))
const atlas = await bakeAtlas(types, sources, images)
await writeFile(config + '/treeImpostorAtlas.json', JSON.stringify(atlas, null, 2) + '\n')
