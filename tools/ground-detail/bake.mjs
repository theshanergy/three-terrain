// Offline tool. Run from the project root with "node tools/ground-detail/bake.mjs".
// The runtime needs only the resulting local GLB. See the asset credits alongside it.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MeshoptSimplifier } from 'meshoptimizer'

const cache = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'ground-detail-'))
mkdirSync(cache, { recursive: true })
const output = 'public/assets/ground-detail/field.glb'
const size = 2048
// Each source occupies one rectangle. The order also defines the scan IDs.
const scans = [
	['rock_moss_set_02', 0, 0, 1024],
	['namaqualand_boulders_01', 1024, 0, 512],
	['namaqualand_boulder_03', 1024, 1024, 512],
	['namaqualand_boulder_05', 1536, 1024, 512],
	['namaqualand_boulder_06', 1024, 1536, 512],
	['namaqualand_boulder_04', 1536, 0, 512],
	['dead_tree_trunk_02', 0, 1024, 1024],
	['dry_branches_medium_01', 1536, 1536, 512],
	['dead_tree_trunk', 1024, 512, 512],
	['dead_quiver_trunk', 1536, 512, 512],
]

function download(file, url) {
	const path = join(cache, file)
	if (!existsSync(path)) {
		execFileSync('curl', ['-fsSL', '--retry', '2', '-A', 'ThreeTerrain Ground-Detail/1.0', url, '-o', path])
	}
	return path
}

function magick(args) {
	return execFileSync('magick', args, { maxBuffer: size * size * 4 })
}

function sourceMaps(name) {
	return JSON.parse(readFileSync(download(name + '.json', 'https://api.polyhaven.com/files/' + name)))
}

function texture(manifest, channel) {
	const url = manifest[channel]['1k'].jpg.url
	return download(url.split('/').pop(), url)
}

// Keep the scanned grain at real-world scale even on the largest outcrops.
// RG holds tangent-space XY. B holds mean-centred, high-pass mineral colour.
function bakeMinerals() {
	const material = sourceMaps('rock_surface')
	const bytes = magick([
		'(', texture(material, 'nor_gl'), '-channel', 'RG', '-separate', '+channel', ')',
		'(', texture(material, 'Diffuse'), '-colorspace', 'Gray', '(', '+clone', '-blur', '0x8', ')',
		'-compose', 'Mathematics', '-define', 'compose:args=0,-2,2,0.5', '-composite', ')',
		'-combine', '-set', 'colorspace', 'sRGB', '-resize', '512x512', '-strip',
		'-quality', '86', '-define', 'webp:method=6', 'webp:-',
	])
	writeFileSync('public/assets/ground-detail/minerals.webp', bytes)
}

const gltf = {
	asset: { version: '2.0', generator: 'Three Terrain ground-detail bake' },
	extensionsUsed: ['EXT_texture_webp'],
	extensionsRequired: ['EXT_texture_webp'],
	scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [],
	buffers: [{ byteLength: 0 }],
	images: [], textures: [],
	materials: [{
		name: 'Field',
		pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 },
		normalTexture: { index: 1 },
	}],
}

const parts = []
function append(bytes) {
	const view = { buffer: 0, byteLength: bytes.byteLength, byteOffset: gltf.buffers[0].byteLength }
	const pad = (-bytes.byteLength) & 3
	parts.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), Buffer.alloc(pad))
	gltf.buffers[0].byteLength += bytes.byteLength + pad
	return gltf.bufferViews.push(view) - 1
}

function accessor(values, size, bounds = {}) {
	return gltf.accessors.push({
		bufferView: append(values), count: values.length / size,
		type: ['SCALAR', 'VEC2', 'VEC3'][size - 1],
		componentType: values instanceof Uint16Array ? 5123 : 5126,
		...bounds,
	}) - 1
}

function loadAttribute(doc, data, i) {
	const acc = doc.accessors[i]
	const view = doc.bufferViews[acc.bufferView]
	const Type = { 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[acc.componentType]
	const count = acc.count * ({ VEC3: 3, VEC2: 2, SCALAR: 1 }[acc.type])
	if (view.byteStride) throw Error('Interleaved source attributes not supported')
	return new Type(data.buffer, data.byteOffset + (view.byteOffset ?? 0) + (acc.byteOffset ?? 0), count)
}

// Some branches have deliberately split normals. Weld only coincident points
// within half a texel of one another, retaining UV island boundaries.
function weldBranch(indices, pos, uv) {
	const map = new Map()
	for (let i = 0; i < indices.length; i++) {
		const j = indices[i]
		const k = [pos[j * 3], pos[j * 3 + 1], pos[j * 3 + 2], Math.round(uv[j * 2] * 1024), Math.round(uv[j * 2 + 1] * 1024)].join(',')
		if (!map.has(k)) map.set(k, j)
		else indices[i] = map.get(k)
	}
}

// At each possible roll angle, find the lower supporting line that crosses
// the centre of mass. Bounds alone make the crooked logs pivot on one twig.
function restingPoses(p, min, max) {
	const dx = max[0] - min[0], dz = max[2] - min[2]
	const length = Math.max(dx, dz)
	const xs = new Float32Array(p.length / 3), ys = new Float32Array(p.length / 3)
	return Array.from({ length: 12 }, (_, i) => {
		const angle = i * Math.PI / 6
		const c = Math.cos(angle), s = Math.sin(angle)
		for (let j = 0; j < xs.length; j++) {
			const x = p[3 * j] - (min[0] + max[0]) / 2
			const y = p[3 * j + 1] - (min[1] + max[1]) / 2
			const z = p[3 * j + 2] - (min[2] + max[2]) / 2
			xs[j] = (dz > dx ? z : x) / length
			ys[j] = (c * y - s * (dz > dx ? -x : z)) / length
		}
		let left = -1, right = 1, m, b
		for (let k = 0; k < 14; k++) {
			m = (left + right) / 2
			b = Infinity
			let pivot = 0
			for (let j = 0; j < xs.length; j++) {
				const h = ys[j] - m * xs[j]
				if (h < b) {
					b = h
					pivot = xs[j]
				}
			}
			if (pivot < 0) left = m
			else right = m
		}
		return { angle, m, b }
	})
}

function addShape(id, pos, normal, uv, indices, budget, tile) {
	const [name, x, y, side] = tile
	const [triangles] = MeshoptSimplifier.simplifyWithAttributes(
		indices, pos, 3, uv, 2, [0.025, 0.025], null, budget * 3, 1,
	)
	if (triangles.length > budget * 3) throw Error(name + ' exceeds mesh budget')
	const [remap, count] = MeshoptSimplifier.compactMesh(triangles)
	const p = new Float32Array(count * 3)
	const n = new Float32Array(count * 3)
	const t = new Float32Array(count * 2)
	const min = [Infinity, Infinity, Infinity]
	const max = [-Infinity, -Infinity, -Infinity]
	for (let i = 0; i < remap.length; i++) {
		const j = remap[i]
		if (j >= count) continue
		for (let k = 0; k < 3; k++) {
			const v = pos[i * 3 + k]
			min[k] = Math.min(min[k], v)
			max[k] = Math.max(max[k], v)
			p[j * 3 + k] = v
			n[j * 3 + k] = normal[i * 3 + k]
		}
		t[j * 2] = (x + side * uv[i * 2]) / size
		t[j * 2 + 1] = (y + side * uv[i * 2 + 1]) / size
	}
	const mesh = gltf.meshes.length
	gltf.meshes.push({ primitives: [{
		attributes: { POSITION: accessor(p, 3, { min, max }), NORMAL: accessor(n, 3), TEXCOORD_0: accessor(t, 2) },
		indices: accessor(Uint16Array.from(triangles), 1), material: 0,
	}] })
	gltf.scenes[0].nodes.push(gltf.nodes.length)
	const extras = { source: name }
	if (name.includes('trunk') || name.includes('branches')) extras.poses = restingPoses(p, min, max)
	gltf.nodes.push({ mesh, name: id, extras })
}

await MeshoptSimplifier.ready
MeshoptSimplifier.useExperimentalFeatures = true
let shape = 0
const albedo = [], normals = []
for (const tile of scans) {
	const [name, x, y, side] = tile
	console.log(name, 'first scan', shape)
	const manifest = sourceMaps(name)
	const source = manifest.gltf['1k'].gltf
	const doc = JSON.parse(readFileSync(download(name + '.gltf', source.url)))
	const file = doc.buffers[0].uri
	const data = readFileSync(download(file, source.include[file].url))
	const read = i => loadAttribute(doc, data, i)
	for (const node of doc.nodes) {
		const { attributes, indices } = doc.meshes[node.mesh].primitives[0]
		const p = read(attributes.POSITION), n = read(attributes.NORMAL), t = read(attributes.TEXCOORD_0)
		const idx = Uint32Array.from(read(indices))
		if (name.includes('branches')) weldBranch(idx, p, t)
		if (name === 'dead_quiver_trunk') {
			// Reorient the upright snag to its fallen position.
			for (const values of [p, n]) {
				for (let i = 0; i < values.length; i += 3) {
					const x = values[i]
					values[i] = values[i + 1]
					values[i + 1] = -x
				}
			}
		}
		addShape('near' + shape, p, n, t, idx, 1024, tile)
		// Wood fades at shorter range, without dropping its thin silhouette.
		if (!name.includes('trunk') && !name.includes('branches')) addShape('far' + shape, p, n, t, idx, 144, tile)
		shape++
	}

	const bounds = ['-resize', side + 'x' + side, ')', '-geometry', '+' + x + '+' + y, '-compose', 'Over', '-composite']
	// Bake modest cavity occlusion into the sRGB scan. Keep tangent normals linear.
	albedo.push('(', texture(manifest, 'Diffuse'), '(', texture(manifest, 'arm'), '-channel', 'R', '-separate', '+channel',
		'-evaluate', 'Multiply', '0.42', '-evaluate', 'Add', '58%', ')', '-compose', 'Multiply', '-composite', ...bounds)
	normals.push('(', texture(manifest, 'nor_gl'), ...bounds)
}

for (const [index, recipe] of [albedo, normals].entries()) {
	const image = magick(['-size', size + 'x' + size, 'xc:black', ...recipe,
		'-resize', index ? '1536x1536' : '2048x2048', '-strip', '-quality', index ? '77' : '81', '-define', 'webp:method=6', 'webp:-'])
	console.log('webp', image.length)
	gltf.images.push({ mimeType: 'image/webp', bufferView: append(image) })
	gltf.textures.push({ extensions: { EXT_texture_webp: { source: index } } })
}

const binary = Buffer.concat(parts)
bakeMinerals()
const json = JSON.stringify(gltf)
const header = Buffer.from(json.padEnd((json.length + 3) & ~3))
const words = (...data) => Buffer.from(Uint32Array.from(data).buffer)
writeFileSync(output, Buffer.concat([
	words(0x46546c67, 2, header.length + binary.length + 28, header.length, 0x4e4f534a),
	header, words(binary.length, 0x004e4942), binary,
]))
