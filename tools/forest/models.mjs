// Offline only. Install the optional tools and prepare CC0 sources as in README.md.
import { Document, NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTMeshoptCompression, EXTTextureWebP } from '@gltf-transform/extensions'
import draco3d from 'draco3d'
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer'
import sharp from 'sharp'

import { aspen } from './aspen.mjs'
import { bakeBoughs, bakeBark } from './boughs.mjs'

export async function modelIO() {
	await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready])
	return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
		'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder,
		'draco3d.decoder': await draco3d.createDecoderModule(),
	})
}

const webp = (source, size) => sharp(source).resize(size).webp({ quality: 86, effort: 5 }).toBuffer()
const texture = (doc, data) => doc.createTexture().setMimeType('image/webp').setImage(data)

async function makePine(io, src) {
	const doc = await io.read(src + '/pine-original.glb')
	const root = doc.getRoot()
	root.listExtensionsUsed().find(e => e.extensionName === 'KHR_draco_mesh_compression').dispose()
	doc.createExtension(EXTMeshoptCompression).setRequired(true)
	const bark = root.listMaterials().find(m => m.getName() === 'M_pine01_tr')
	bark.getBaseColorTexture().setImage(await webp(src + '/pine_bark_Diffuse.jpg', 1024))
	bark.setBaseColorFactor([0.52, 0.54, 0.58, 1])
	bark.setNormalTexture(texture(doc, await webp(src + '/pine_bark_nor_gl.jpg', 512))).setNormalScale(0.74)
	const transform = bark.getBaseColorTextureInfo().getExtension('KHR_texture_transform')
	bark.getNormalTextureInfo().setExtension('KHR_texture_transform', transform.clone())
	return doc
}

async function makeAspen(src) {
	const doc = new Document()
	doc.createExtension(EXTMeshoptCompression).setRequired(true)
	doc.createExtension(EXTTextureWebP).setRequired(true)
	const buffer = doc.createBuffer()
	const scene = doc.createScene()
	doc.getRoot().setDefaultScene(scene)
	const attribute = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer)
	const [leafColor, leafNormal] = await bakeBoughs(src)
	const [barkColor, barkNormal] = await bakeBark(src)
	const materials = [
		doc.createMaterial('Papery bark').setMetallicFactor(0).setRoughnessFactor(0.95)
			.setBaseColorTexture(texture(doc, barkColor))
			.setNormalTexture(texture(doc, barkNormal)).setNormalScale(0.65),
		doc.createMaterial('Aspen shoots').setMetallicFactor(0).setRoughnessFactor(0.83)
			.setDoubleSided(true).setAlphaMode('MASK').setAlphaCutoff(0.35)
			.setBaseColorTexture(texture(doc, leafColor)).setBaseColorFactor([0.75, 0.76, 0.75, 1])
			.setNormalTexture(texture(doc, leafNormal)).setNormalScale(0.77),
	]

	for (const [name, seed, spreading] of [['Aspen', 31, false], ['AspenOpen', 105, true]]) {
		for (let lod = 0; lod < 3; ++lod) {
			const parent = doc.createNode(name + (lod ? '_lod' + lod : ''))
			scene.addChild(parent)
			const surfaces = aspen(lod, seed, spreading)
			for (const [i, { p, n, uv, color, indices }] of surfaces.entries()) {
				const primitive = doc.createPrimitive().setMaterial(materials[i])
					.setAttribute('POSITION', attribute('VEC3', new Float32Array(p)))
					.setAttribute('NORMAL', attribute('VEC3', new Float32Array(n)))
					.setAttribute('TEXCOORD_0', attribute('VEC2', new Float32Array(uv)))
					.setAttribute('COLOR_0', attribute('VEC3', Uint8Array.from(color, c => Math.round(255 * c))).setNormalized(true))
					.setIndices(attribute('SCALAR', new Uint16Array(indices)))
				parent.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(primitive)))
			}
		}
	}
	return doc
}

export async function makeModels(io, src, out) {
	await io.write(out + '/pine_trees.glb', await makePine(io, src))
	await io.write(out + '/quaking_aspen.glb', await makeAspen(src))
}
