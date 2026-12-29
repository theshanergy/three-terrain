// Orthographic alpha-tested captures in object space. This software bake reads
// the final compressed GLBs, independent of a GPU, browser, lighting or weather.
import { Matrix3, Matrix4, Vector3 } from 'three'
import sharp from 'sharp'

const linear = x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
const srgb = x => 255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)
const lut = Array.from({ length: 256 }, (_, i) => linear(i / 255))
const wrap = x => x - Math.floor(x)
const azimuths = [0, 45, 90, 135, 180, 225, 270, 315]
const elevations = [0, 30, 60, 90]
const tileSize = 128
const padding = 4
const samples = 4

export async function readTree(doc, mesh) {
	const parent = doc.getRoot().listNodes().find(node => node.getName() === mesh)
	const surfaces = []
	const min = new Vector3(Infinity, Infinity, Infinity)
	const max = new Vector3(-Infinity, -Infinity, -Infinity)
	for (const node of parent.listChildren()) {
		const matrix = new Matrix4().fromArray(node.getWorldMatrix())
		const normalMatrix = new Matrix3().getNormalMatrix(matrix)
		for (const primitive of node.getMesh().listPrimitives()) {
			const material = primitive.getMaterial()
			const texture = material.getBaseColorTexture()
			const [width, height] = texture.getSize()
			const pixels = await sharp(texture.getImage()).ensureAlpha().raw().toBuffer()
			const factor = material.getBaseColorFactor()
			const uvScale = material.getBaseColorTextureInfo().getExtension('KHR_texture_transform')?.getScale() ?? [1, 1]
			const position = primitive.getAttribute('POSITION')
			const normals = primitive.getAttribute('NORMAL')
			const uv = primitive.getAttribute('TEXCOORD_0')
			const color = primitive.getAttribute('COLOR_0')
			const vertices = []
			for (let i = 0; i < position.getCount(); ++i) {
				const p = new Vector3(...position.getElement(i, [])).applyMatrix4(matrix)
				const n = new Vector3(...normals.getElement(i, [])).applyNormalMatrix(normalMatrix)
				const [u, v] = uv.getElement(i, [])
				const tint = color?.getElement(i, []) ?? [1, 1, 1]
				min.min(p)
				max.max(p)
				vertices.push({
					p, n, u: u * uvScale[0], v: v * uvScale[1],
					r: tint[0] * factor[0], g: tint[1] * factor[1], b: tint[2] * factor[2],
					x: 0, y: 0, z: 0,
				})
			}
			surfaces.push({
				vertices, indices: primitive.getIndices().getArray(),
				width, height, pixels, foliage: material.getAlphaMode() !== 'OPAQUE',
			})
		}
	}
	const centre = min.clone().lerp(max, 0.5)
	let radius = 0, horizontal = 0
	for (const surface of surfaces) for (const { p } of surface.vertices) {
		radius = Math.max(radius, p.distanceTo(centre))
		horizontal = Math.max(horizontal, Math.hypot(p.x - centre.x, p.z - centre.z))
	}
	const frameSize = Math.max(radius / 0.43, horizontal / 0.27)
	const halfWidth = horizontal / frameSize + padding / tileSize
	return { surfaces, centre, frameSize, halfWidth }
}

// Barycentric interpolation at supersampled pixel centres. Keep the closest
// visible sample, including through the small gaps within each spray of leaves.
function rasterize(surface, size, depth, samplesOut, view) {
	const { vertices, indices, width, height, pixels, foliage } = surface
	for (let t = 0; t < indices.length; t += 3) {
		const a = vertices[indices[t]], b = vertices[indices[t + 1]], c = vertices[indices[t + 2]]
		const abx = b.x - a.x, aby = b.y - a.y
		const acx = c.x - a.x, acy = c.y - a.y
		const area = abx * acy - acx * aby
		if (Math.abs(area) < 1e-7) continue
		const left = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x)))
		const right = Math.min(size - 1, Math.floor(Math.max(a.x, b.x, c.x)))
		const top = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y)))
		const bottom = Math.min(size - 1, Math.floor(Math.max(a.y, b.y, c.y)))
		for (let y = top; y <= bottom; ++y) for (let x = left; x <= right; ++x) {
			const j = ((x - a.x) * acy - (y - a.y) * acx) / area
			const k = ((y - a.y) * abx - (x - a.x) * aby) / area
			const i = 1 - j - k
			if (i < 0 || j < 0 || k < 0) continue
			const z = i * a.z + j * b.z + k * c.z
			const pixel = y * size + x
			if (depth[pixel] >= z) continue
			const u = Math.floor(width * wrap(i * a.u + j * b.u + k * c.u))
			const v = Math.floor(height * wrap(i * a.v + j * b.v + k * c.v))
			const p = 4 * (v * width + u)
			if (pixels[p + 3] < 96) continue
			depth[pixel] = z
			const dst = 6 * pixel
			samplesOut[dst] = lut[pixels[p]] * (i * a.r + j * b.r + k * c.r)
			samplesOut[dst + 1] = lut[pixels[p + 1]] * (i * a.g + j * b.g + k * c.g)
			samplesOut[dst + 2] = lut[pixels[p + 2]] * (i * a.b + j * b.b + k * c.b)
			const nx = i * a.n.x + j * b.n.x + k * c.n.x
			const ny = i * a.n.y + j * b.n.y + k * c.n.y
			const nz = i * a.n.z + j * b.n.z + k * c.n.z
			const sign = foliage && view.x * nx + view.y * ny + view.z * nz < 0 ? -1 : 1
			samplesOut[dst + 3] = sign * nx
			samplesOut[dst + 4] = sign * ny
			samplesOut[dst + 5] = sign * nz
		}
	}
}

export function capture(tree, azimuth, elevation, size = tileSize, ratio = samples) {
	const { centre, frameSize, surfaces } = tree
	const n = size * ratio
	const a = azimuth * Math.PI / 180, e = elevation * Math.PI / 180
	const view = new Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e))
	const right = new Vector3(Math.cos(a), 0, -Math.sin(a))
	const up = view.clone().cross(right)
	const depth = new Float32Array(n * n).fill(-Infinity)
	const patches = new Float32Array(n * n * 6)
	const local = new Vector3()
	for (const surface of surfaces) {
		for (const vertex of surface.vertices) {
			local.subVectors(vertex.p, centre)
			vertex.x = (0.5 + local.dot(right) / frameSize) * n - 0.5
			vertex.y = (0.5 - local.dot(up) / frameSize) * n - 0.5
			vertex.z = local.dot(view)
		}
		rasterize(surface, n, depth, patches, view)
	}

	const albedo = new Uint8ClampedArray(4 * size * size)
	const normal = new Uint8ClampedArray(3 * size * size)
	const mean = new Vector3()
	const rgb = new Vector3()
	const direction = new Vector3()
	let count = 0
	for (let y = 0; y < size; ++y) for (let x = 0; x < size; ++x) {
		let coverage = 0
		rgb.setScalar(0)
		direction.setScalar(0)
		for (let i = 0; i < ratio; ++i) for (let j = 0; j < ratio; ++j) {
			const pixel = (y * ratio + i) * n + x * ratio + j
			if (depth[pixel] === -Infinity) continue
			const d = pixel * 6
			rgb.x += patches[d]
			rgb.y += patches[d + 1]
			rgb.z += patches[d + 2]
			direction.x += patches[d + 3]
			direction.y += patches[d + 4]
			direction.z += patches[d + 5]
			++coverage
		}
		if (!coverage) continue
		const k = y * size + x
		mean.add(rgb)
		count += coverage
		rgb.divideScalar(coverage)
		albedo[4 * k] = srgb(rgb.x)
		albedo[4 * k + 1] = srgb(rgb.y)
		albedo[4 * k + 2] = srgb(rgb.z)
		albedo[4 * k + 3] = 255 * coverage / (ratio * ratio)
		direction.normalize().addScalar(1).multiplyScalar(127.5).toArray(normal, 3 * k)
	}
	mean.divideScalar(count)
	// Transparent texels contribute to mip RGB. Keep a one-byte coverage floor
	// so lossy WebP doesn't replace the surrounding foliage colour with black.
	for (let k = 0; k < size * size; ++k) {
		if (albedo[k * 4 + 3]) continue
		albedo[k * 4] = srgb(mean.x)
		albedo[k * 4 + 1] = srgb(mean.y)
		albedo[k * 4 + 2] = srgb(mean.z)
		albedo[k * 4 + 3] = 1
		normal[k * 3] = normal[k * 3 + 2] = 128
		normal[k * 3 + 1] = 255
	}
	return { albedo, normal }
}

export async function bakeAtlas(models, sources, out) {
	const width = tileSize * azimuths.length
	const height = tileSize * elevations.length * models.length
	const diffuse = new Uint8ClampedArray(4 * width * height)
	const normals = new Uint8ClampedArray(3 * width * height)
	const types = []
	for (const { name, mesh, doc } of models) {
		const tree = await readTree(doc, mesh)
		const top = types.length * elevations.length * tileSize
		types.push({ name, mesh, centre: tree.centre.toArray(), frameSize: tree.frameSize, halfWidth: tree.halfWidth })
		for (const [row, el] of elevations.entries()) for (const [column, az] of azimuths.entries()) {
			const { albedo, normal } = capture(tree, az, el)
			for (let y = 0; y < tileSize; ++y) {
				const dst = (top + row * tileSize + y) * width + column * tileSize
				const src = y * tileSize
				diffuse.set(albedo.subarray(4 * src, 4 * (src + tileSize)), 4 * dst)
				normals.set(normal.subarray(3 * src, 3 * (src + tileSize)), 3 * dst)
			}
		}
	}
	const encode = (data, channels, filename) => sharp(data, { raw: { width, height, channels } })
		.webp({ quality: 90, alphaQuality: 100, effort: 5 }).toFile(out + '/' + filename)
	await encode(diffuse, 4, 'tree-impostors-albedo.webp')
	await encode(normals, 3, 'tree-impostors-normal.webp')
	return {
		generatorVersion: 4, sources, width, height, tileSize, padding, azimuths, elevations,
		albedo: '/assets/images/forest/tree-impostors-albedo.webp',
		normal: '/assets/images/forest/tree-impostors-normal.webp',
		types,
	}
}
