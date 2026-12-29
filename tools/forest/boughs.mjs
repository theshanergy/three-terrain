// Bake four compound shoots from individual leaves instead of drawing thousands
// of quads per tree. The leaf UV landmarks reference Poly Haven's Tree Small 02.
import sharp from 'sharp'
import { createSeededRandom } from '../../utils/seededRandom.js'

const SIDE = 2048
const TILE = SIDE / 2
const MAX = 255
const leaves = [
	// petiole, tip and half-width in source texels
	[184, 126, 65, 72, 35],
	[178, 191, 36, 279, 37],
	[206, 341, 65, 395, 40],
	[362, 343, 253, 306, 30],
	[416, 574, 270, 602, 39],
	[700, 226, 569, 179, 34],
	[715, 403, 866, 369, 35],
	[708, 357, 588, 309, 33],
]

export async function bakeBoughs(source) {
	const read = path => sharp(path).removeAlpha().raw().toBuffer()
	const [albedo, normals] = await Promise.all(['diff', 'nor_gl'].map(suffix => read(source + '/leaves_' + suffix + '.png')))
	const color = new Uint8ClampedArray(SIDE * SIDE * 4)
	const normal = new Uint8ClampedArray(SIDE * SIDE * 3)
	const random = createSeededRandom(81769)
	const range = (a, b) => a + (b - a) * random()

	function paint(x, y, r, g, b, nx, ny) {
		const i = (SIDE - 1 - y) * SIDE + x
		color[i * 4] = r
		color[i * 4 + 1] = g
		color[i * 4 + 2] = b
		color[i * 4 + 3] = MAX
		normal[i * 3] = 127.5 * (1 + nx)
		normal[i * 3 + 1] = 127.5 * (1 + ny)
		normal[i * 3 + 2] = 127.5 * (1 + Math.sqrt(Math.max(0.01, 1 - nx * nx - ny * ny)))
	}

	function stem(x0, y0, x1, y1, width) {
		const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0))
		for (let i = 0; i <= n; ++i) {
			const t = i / n
			const x = Math.round(x0 * (1 - t) + x1 * t)
			const y = Math.round(y0 * (1 - t) + y1 * t)
			const r = Math.max(1, Math.round(width * (1 - 0.38 * t)))
			for (let a = -r; a <= r; ++a) for (let b = -r; b <= r; ++b) {
				if (a * a + b * b <= r * r) paint(x + a, y + b, 73, 61, 35, a / (2 * r), b / (2 * r))
			}
		}
	}

	function leaf(x, y, angle, size, tone) {
		const [ax, ay, bx, by, hw] = leaves[Math.floor(random() * leaves.length)]
		const c = Math.cos(angle), s = Math.sin(angle)
		const length = Math.hypot(bx - ax, by - ay)
		const radius = size * range(0.25, 0.42)
		const tiltX = range(-0.51, 0.51), tiltY = range(-0.51, 0.51)
		const gain = tone * range(0.84, 1.19)
		const offX = (by - ay) * hw / length, offY = (ax - bx) * hw / length
		const ox = Math.round(x + c * size * 0.5), oy = Math.round(y + s * size * 0.5)
		const box = Math.ceil(size * 0.65)
		for (let j = oy - box; j <= oy + box; ++j) for (let i = ox - box; i <= ox + box; ++i) {
			const t = ((i - x) * c + (j - y) * s) / size
			if (t <= 0 || t >= 1) continue
			const u = ((j - y) * c - (i - x) * s) / radius
			// Broad, rounded blade tapering into a short serrated tip.
			const profile = Math.pow(4 * t * (1 - t), 0.64) * (1.30 - 0.70 * t)
			if (Math.abs(u) > profile * (1 + 0.04 * Math.sin(81 * t))) continue
			const r = u / profile
			const v = r * Math.sqrt(4 * t * (1 - t)) * 0.71
			const sampleT = 0.09 + 0.84 * t
			const a = Math.round(ax + (bx - ax) * sampleT + v * offX)
			const b = Math.round(ay + (by - ay) * sampleT + v * offY)
			const k = (a + b * 1024) * 3
			const fold = r * 0.24
			const nx = (normals[k] / 127.5 - 1) * 0.5 + tiltX - s * fold
			const ny = (normals[k + 1] / 127.5 - 1) * 0.5 + tiltY + c * fold
			paint(i, j, albedo[k] * gain * 1.11, albedo[k + 1] * gain * 1.06, albedo[k + 2] * gain * 1.09, nx, ny)
		}
	}

	for (let cell = 0; cell < 4; ++cell) {
		const x0 = (cell % 2 + 0.50) * TILE
		const y0 = (cell >> 1) * TILE
		const curve = range(-105, 105)
		const at = t => [x0 + curve * t * t + Math.sin(8 * t) * 18, y0 + 6 + t * 855]
		for (let i = 0; i < 10; ++i) stem(...at(i / 10), ...at((i + 1) / 10), 7 - 0.45 * i)

		const blades = []
		for (let i = 0; i < 10; ++i) {
			const t = (i + range(1.0, 1.7)) / 12
			const [x, y] = at(t)
			const side = i % 2 ? 1 : -1
			const dx = side * range(218, 328) * (1 - 0.58 * t ** 2)
			const dy = Math.min(range(150, 285), y0 + 842 - y)
			const branch = h => [x + dx * h, y + dy * (0.62 * h + 0.38 * h * h)]
			let prev = branch(0)
			for (let j = 0; j < 6; ++j) {
				const next = branch((j + 1) / 6)
				stem(...prev, ...next, 4 - 0.39 * j)
				const [a, b] = next
				const turn = (j % 2 ? 1 : -1) * side
				const angle = Math.atan2(dy, dx) + turn * range(0.49, 1.37)
				const tx = Math.cos(angle) * range(61, 110), ty = Math.sin(angle) * range(49, 94)
				const farX = Math.max(x0 - 396, Math.min(x0 + 396, a + tx))
				const farY = Math.max(y0 + 105, Math.min(y0 + 916, b + ty))
				stem(a, b, farX, farY, 2)
				for (let k = 0; k < 3; ++k) {
					const p = range(0.14, 1.0)
					const theta = angle + (k % 2 ? 1 : -1) * range(0.32, 1.71)
					blades.push([a + (farX - a) * p, b + (farY - b) * p, theta, range(42, 80), range(0.73, 1.13)])
				}
				prev = next
			}
		}
		for (let i = 0; i < 16; ++i) blades.push([...at(0.66 + 0.34 * random()), range(0, Math.PI), range(44, 86), range(1, 1.24)])
		for (const args of blades) leaf(...args)
	}

	const encode = (data, channels) => sharp(data, { raw: { width: SIDE, height: SIDE, channels } })
		.resize(1024).webp({ quality: 87, effort: 5, alphaQuality: 96 }).toBuffer()
	// Fill empty tangent-space texels with the neutral normal before mipmapping.
	for (let i = 0; i < SIDE * SIDE; ++i) {
		if (color[i * 4 + 3] === 0) {
			normal[i * 3] = normal[i * 3 + 1] = 128
			normal[i * 3 + 2] = 255
		}
	}
	return Promise.all([encode(color, 4), encode(normal, 3)])
}

// A four-metre vertical repeat breaks up the bark texture. Old branch unions
// leave pointed calluses around dark eyes in the otherwise pale outer bark.
export async function bakeBark(source) {
	const side = 512, height = 4 * side
	const raw = { width: side, height, channels: 3 }
	const unpack = path => sharp(source + path).removeAlpha().resize(side).raw().toBuffer()
	const diffuse = await unpack('/wood_0027_color_1k.jpg')
	const relief = await unpack('/wood_0027_normal_opengl_1k.png')
	const color = new Uint8ClampedArray(side * height * 3)
	const normal = new Uint8ClampedArray(side * height * 3)
	for (let y = 0; y < height; ++y) for (let x = 0; x < side; ++x) {
		const u = (x + Math.round(41 * Math.sin(y * Math.PI / height * 2))) & (side - 1)
		const src = ((y % side) * side + u) * 3
		for (let i = 0; i < 3; ++i) {
			color[(y * side + x) * 3 + i] = diffuse[src + i]
			normal[(y * side + x) * 3 + i] = relief[src + i]
		}
	}
	const random = createSeededRandom(37912)
	for (let n = 0; n < 14; ++n) {
		const cx = Math.floor((n * side * 0.382 + random() * 111) % side)
		const cy = Math.floor((n + 0.7 * random()) * height / 14)
		const width = 18 + random() * 37
		const depth = width * (0.26 + random() * 0.30)
		const twist = random() * 0.5 - 0.25
		for (let j = -60; j <= 60; ++j) for (let i = -60; i <= 60; ++i) {
			const x = i / width, y = (j + i * twist) / depth
			const d = Math.abs(x) + Math.abs(y + x * x * 0.63) + random() * 0.16
			if (d > 1.1) continue
			const k = (((cy + j + height) % height) * side + (cx + i + side) % side) * 3
			const shade = d < 0.67 ? 0.19 + random() * 0.23 : d < 0.85 ? 0.66 : 1.12
			for (let c = 0; c < 3; ++c) color[k + c] *= shade
			normal[k] -= x * 53
			normal[k + 1] += y * 64
		}
	}
	const encode = (data, scale) => sharp(data, { raw }).resize(scale).webp({ quality: 86, effort: 5 }).toBuffer()
	return Promise.all([encode(color, side), encode(normal, side / 2)])
}
