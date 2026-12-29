// Offline cutout baker. Coordinates in a 256 x 512 panel, y down, angles
// clockwise from the growing tip. Preserve the direction of the midrib when
// projecting the source normal into a new leaf orientation.
import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { createSeededRandom } from '../../utils/seededRandom.js'

const COLS = 8, ROWS = 4
const W = 256, H = 512
const size = COLS * W
const scale = 2
const clamp = v => Math.max(0, Math.min(255, Math.round(v)))
const channel = args => execFileSync('magick', args, { maxBuffer: 8 << 20 })

function download(file, url) {
	if (!existsSync(file)) execFileSync('curl', ['-fsSL', '--retry', '2', '-A', 'ThreeTerrain Backcountry/1.0', url, '-o', file])
	return file
}

export function source(cache, id) {
	const data = JSON.parse(readFileSync(download(join(cache, id + '.json'), 'https://api.polyhaven.com/files/' + id)))
	const get = (field, key, format) => {
		const url = data[field]['1k'][format].url
		return download(join(cache, id + '-' + key), url)
	}
	const rgb = get('Diffuse', 'preview.jpg', 'jpg')
	const opacity = get(data.Alpha ? 'Alpha' : 'opacity', 'alpha', 'png')
	const bump = get('nor_gl', 'normal', 'jpg')
	const diffuse = channel([rgb, opacity, '-alpha', 'off', '-compose', 'CopyOpacity', '-composite', '-depth', '8', 'rgba:-'])
	const normal = channel([bump, '-depth', '8', 'rgb:-'])
	if (diffuse.length !== 1024 ** 2 * 4 || normal.length !== 1024 ** 2 * 3) throw new Error('Unexpected scan size: ' + id)
	return (x0, y0, x1, y1) => {
		// Some of the source islands interlock. Retain only the connected
		// leaf, anchored at its petiole even when that is off centre.
		const w = x1 - x0, h = y1 - y0
		const rgba = Buffer.alloc(w * h * 4)
		const relief = Buffer.alloc(w * h * 3)
		const seen = new Uint8Array(w * h), queue = new Int32Array(w * h)
		let count = 0, island
		for (let i = 0; i < seen.length; i++) {
			if (seen[i] || diffuse[4 * ((y0 + Math.floor(i / w)) * 1024 + x0 + i % w) + 3] < 128) continue
			let last = 1
			queue[0] = i
			seen[i] = 1
			for (let k = 0; k < last; k++) {
				const q = queue[k], x = q % w, y = Math.floor(q / w)
				for (let b = Math.max(0, y - 1); b <= Math.min(h - 1, y + 1); b++) {
					for (let a = Math.max(0, x - 1); a <= Math.min(w - 1, x + 1); a++) {
						const j = b * w + a
						if (seen[j] || diffuse[4 * ((y0 + b) * 1024 + x0 + a) + 3] < 128) continue
						seen[j] = 1
						queue[last++] = j
					}
				}
			}
			if (last > count) {
				count = last
				island = queue.slice(0, last)
			}
		}
		let base = 0, total = 0
		for (const i of island) {
			const x = i % w, y = Math.floor(i / w), j = (y + y0) * 1024 + x + x0
			rgba.set(diffuse.subarray(4 * j, 4 * j + 4), 4 * i)
			relief.set(normal.subarray(3 * j, 3 * j + 3), 3 * i)
			if (y > h * 0.975) {
				base += x / w
				total++
			}
		}
		return { diffuse: rgba, normal: relief, w, h, anchor: total ? base / total - 0.5 : 0 }
	}
}

const albedo = Buffer.alloc(size * size * 4)
const detail = Buffer.alloc(size * size * 3)
const pixels = new Float32Array(W * H * scale * scale * 6)

export function panel(id, draw) {
	const random = createSeededRandom(293 + id * 97)
	const range = (a, b) => a + (b - a) * random()
	pixels.fill(0)
	// Origins are anchored at the base of a cutout. Positive bend curves
	// the midrib to the right. Untextured elements have a spindle profile.
	function stamp(scan, x, y, angle, length, width, tint, bend = 0, roll = 0, kind = '') {
		const s = Math.sin(angle), c = Math.cos(angle)
		const extent = 0.53 + Math.abs(bend) + Math.abs(scan?.anchor ?? 0)
		const extentX = Math.abs(c * width * extent) + 1
		const extentY = Math.abs(s * width * extent) + 1
		const xmin = Math.max(2, Math.floor((x + Math.min(0, s * length) - extentX) * scale))
		const xmax = Math.min(W * scale - 2, Math.ceil((x + Math.max(0, s * length) + extentX) * scale))
		const ymin = Math.max(2, Math.floor((y + Math.min(0, -c * length) - extentY) * scale))
		const ymax = Math.min(H * scale - 2, Math.ceil((y + Math.max(0, -c * length) + extentY) * scale))
		const nx = Math.sin(roll) * 0.65
		const ny = Math.cos(roll) * 0.18
		for (let py = ymin; py < ymax; py++) {
			const dy = (py + 0.5) / scale - y
			for (let px = xmin; px < xmax; px++) {
				const dx = (px + 0.5) / scale - x
				const v = (dx * s - dy * c) / length
				if (v < 0 || v > 1) continue
				const u = (dx * c + dy * s) / width - bend * 4 * v * (1 - v) + (scan?.anchor ?? 0) * (1 - v)
				if (Math.abs(u) > 0.5) continue
				const i = (py * W * scale + px) * 6
				let r, g, b, du, dv
				if (scan) {
					const index = Math.round((1 - v) * (scan.h - 1)) * scan.w + Math.round((0.5 + u) * (scan.w - 1))
					const map = scan.diffuse
					if (map[index * 4 + 3] < 128) continue
					r = map[index * 4] * tint[0]
					g = map[index * 4 + 1] * tint[1]
					b = map[index * 4 + 2] * tint[2]
					du = nx + (scan.normal[index * 3] - 128) / 147 + u * 0.36
					dv = ny + (scan.normal[index * 3 + 1] - 128) / 147 + v * 0.23
				} else {
					const profile = kind === 'wood' ? 0.48 - 0.25 * v
						: kind === 'blade' ? 0.49 * (1 - Math.pow(v, 2.3))
						: Math.sqrt(v * (1 - v)) * (kind === 'petal' ? 0.56 + 0.67 * v : 1)
					if (Math.abs(u) > profile) continue
					const rib = u / Math.max(0.01, profile)
					const dim = 1 - 0.23 * rib * rib + 0.045 * Math.cos(rib * 21 + 3 * v)
					r = tint[0] * dim
					g = tint[1] * dim
					b = tint[2] * dim
					du = nx + rib * 0.55
					dv = ny + (v - 0.5) * 0.71
				}
				// Contact darkening where leaves overlap, independent of sunlight.
				const shade = (0.77 + 0.23 * v) * (pixels[i + 3] > 0 ? 0.91 : 1)
				pixels[i] = r * shade
				pixels[i + 1] = g * shade
				pixels[i + 2] = b * shade
				pixels[i + 3] = 1
				pixels[i + 4] = du * c + dv * s
				pixels[i + 5] = dv * c - du * s
			}
		}
	}
	function branch(x, y, x1, y1, width, color, bend = 0) {
		const dx = x1 - x, dy = y - y1
		stamp(null, x, y, Math.atan2(dx, dy), Math.hypot(dx, dy), width, color, bend, 0, 'wood')
	}
	const shape = (...args) => stamp(null, ...args)
	draw({ stamp, branch, range, shape })
	const offset = (id % COLS) * W + Math.floor(id / COLS) * H * size
	for (let y = 0; y < H; y++) {
		for (let x = 0; x < W; x++) {
			let r = 0, g = 0, b = 0, a = 0, du = 0, dv = 0
			for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
				const i = ((y * scale + sy) * W * scale + x * scale + sx) * 6
				r += pixels[i]; g += pixels[i + 1]; b += pixels[i + 2]
				a += pixels[i + 3]; du += pixels[i + 4]; dv += pixels[i + 5]
			}
			if (!a) continue
			const k = offset + y * size + x
			albedo[4 * k] = clamp(r / a)
			albedo[4 * k + 1] = clamp(g / a)
			albedo[4 * k + 2] = clamp(b / a)
			albedo[4 * k + 3] = clamp(a * 255 / (scale * scale))
			detail[3 * k] = clamp(128 + 115 * du / a)
			detail[3 * k + 1] = clamp(128 + 115 * dv / a)
			detail[3 * k + 2] = 128
		}
	}
}

// Bleed leaf colors through the alpha margin before filtering the mip chain.
export function finish(dir) {
	const coverage = Uint8Array.from({ length: size * size }, (_, i) => albedo[4 * i + 3] ? 1 : 0)
	for (let pass = 1; pass <= 7; pass++) {
		for (let i = 0; i < coverage.length; i++) {
			if (coverage[i]) continue
			for (const j of [i - 1, i + 1, i - size, i + size]) {
				if (coverage[j] !== pass) continue
				for (let k = 0; k < 3; k++) {
					albedo[i * 4 + k] = albedo[j * 4 + k]
					detail[i * 3 + k] = detail[j * 3 + k]
				}
				coverage[i] = pass + 1
				break
			}
		}
	}
	for (let i = 0; i < coverage.length; i++) {
		if (!coverage[i]) detail.fill(128, i * 3, i * 3 + 3)
	}
	for (const [data, format, file] of [[albedo, 'rgba', 'sprays'], [detail, 'rgb', 'relief']]) {
		execFileSync('magick', [
			'-size', size + 'x' + size, '-depth', '8', format + ':-',
			'-define', 'webp:exact=true', '-quality', '92', join(dir, file + '.webp'),
		], { input: data })
	}
}
