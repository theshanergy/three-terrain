import { CanvasTexture, ClampToEdgeWrapping, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three'
import { createSeededRandom } from '../seededRandom'

/**
 * Procedural 512x1024 meadow foliage atlas (Canvas2D, generated once on demand):
 *   - Top half (canvas y 0..512, UV y 0.5..1.0): 2x2 wildflower head sheet
 *       TL: white oxeye daisy, TR: golden dandelion/buttercup,
 *       BL: alpine harebell cluster, BR: pink fireweed/clover spike.
 *   - Bottom half (canvas y 512..1024, UV y 0.0..0.5): feathery golden seed panicle.
 *
 * Transparent texels receive edge-dilated neighbor RGB so bilinear/mipmap
 * filtering never bleeds dark fringes around cutouts.
 */

const TAU = Math.PI * 2
const range = (rand, min, max) => min + (max - min) * rand()
const pick = (rand, items) => items[Math.floor(rand() * items.length)]
const varyRgb = (rgb, spread, rand) => {
	const k = 1 + (rand() - 0.5) * spread
	return `rgb(${Math.round(rgb[0] * k)},${Math.round(rgb[1] * k)},${Math.round(rgb[2] * k)})`
}

function traceCurve(x, y, angle, length, bend, steps) {
	const pts = [{ x, y, a: angle }]
	const stepLen = length / steps
	let a = angle
	let cx = x
	let cy = y
	for (let i = 1; i <= steps; i++) {
		a += bend / steps
		cx += Math.cos(a) * stepLen
		cy += Math.sin(a) * stepLen
		pts.push({ x: cx, y: cy, a })
	}
	return pts
}

function sampleCurve(pts, t) {
	const f = Math.min(pts.length - 1.0001, Math.max(0, t * (pts.length - 1)))
	const i = Math.floor(f)
	const u = f - i
	const a = pts[i]
	const b = pts[i + 1]
	return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, a: a.a + (b.a - a.a) * u }
}

function strokeTapered(ctx, pts, w0, w1, color) {
	ctx.strokeStyle = color
	ctx.lineCap = 'round'
	for (let i = 0; i < pts.length - 1; i++) {
		const t = i / (pts.length - 1)
		ctx.lineWidth = w0 + (w1 - w0) * t
		ctx.beginPath()
		ctx.moveTo(pts[i].x, pts[i].y)
		ctx.lineTo(pts[i + 1].x, pts[i + 1].y)
		ctx.stroke()
	}
}

function drawFlowers(ctx, rand) {
	// 1. Top-left (128, 128): white oxeye daisy
	for (let ring = 0; ring < 2; ring++) {
		for (let i = 0; i < 19; i++) {
			const a = ((i + ring * 0.5) / 19) * TAU + range(rand, -0.07, 0.07)
			ctx.save()
			ctx.translate(128, 128)
			ctx.rotate(a)
			ctx.fillStyle = varyRgb(ring ? [210, 210, 198] : [172, 178, 168], 0.07, rand)
			ctx.beginPath()
			ctx.ellipse(66, 0, range(rand, 44, 54), range(rand, 10, 13), 0, 0, TAU)
			ctx.fill()
			ctx.restore()
		}
	}
	ctx.fillStyle = 'rgb(214,160,26)'
	ctx.beginPath()
	ctx.arc(128, 128, 36, 0, TAU)
	ctx.fill()
	for (let i = 0; i < 90; i++) {
		const a = rand() * TAU
		const r = Math.sqrt(rand()) * 29
		ctx.fillStyle = pick(rand, ['rgb(236,188,34)', 'rgb(190,136,18)', 'rgb(248,204,56)'])
		ctx.beginPath()
		ctx.arc(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 3.2, 0, TAU)
		ctx.fill()
	}

	// 2. Top-right (384, 128): golden dandelion / alpine buttercup
	const goldRings = [104, 84, 56]
	const goldColors = [
		[214, 164, 10],
		[240, 192, 16],
		[250, 212, 42],
	]
	for (let ring = 0; ring < 3; ring++) {
		const radius = goldRings[ring]
		for (let i = 0; i < 46; i++) {
			const a = ((i + rand() * 0.7) / 46) * TAU
			ctx.save()
			ctx.translate(384, 128)
			ctx.rotate(a)
			ctx.fillStyle = varyRgb(goldColors[ring], 0.1, rand)
			ctx.beginPath()
			ctx.ellipse(radius * 0.52, 0, radius * range(rand, 0.4, 0.5), 5.5, 0, 0, TAU)
			ctx.fill()
			ctx.restore()
		}
	}
	ctx.fillStyle = 'rgb(206,144,12)'
	ctx.beginPath()
	ctx.arc(384, 128, 15, 0, TAU)
	ctx.fill()

	// 3. Bottom-left (0..256, 256..512): lavender-blue harebell cluster
	const bells = [
		[70, 330, 1.15],
		[166, 300, 1.0],
		[128, 392, 0.92],
		[196, 404, 0.74],
	]
	ctx.strokeStyle = 'rgb(92,112,54)'
	ctx.lineWidth = 3.5
	for (const [bx, by] of bells) {
		ctx.beginPath()
		ctx.moveTo(128, 508)
		ctx.quadraticCurveTo(128, by - 40, bx, by - 4)
		ctx.stroke()
	}
	for (const [bx, by, sc] of bells) {
		ctx.save()
		ctx.translate(bx, by)
		ctx.rotate(range(rand, -0.35, 0.35))
		ctx.scale(sc, sc)
		ctx.fillStyle = varyRgb([112, 118, 206], 0.16, rand)
		ctx.beginPath()
		ctx.moveTo(0, -4)
		ctx.bezierCurveTo(26, -2, 26, 30, 34, 52)
		ctx.lineTo(18, 44)
		ctx.lineTo(8, 60)
		ctx.lineTo(0, 46)
		ctx.lineTo(-8, 60)
		ctx.lineTo(-18, 44)
		ctx.lineTo(-34, 52)
		ctx.bezierCurveTo(-26, 30, -26, -2, 0, -4)
		ctx.fill()
		ctx.fillStyle = 'rgba(186,192,248,0.55)'
		ctx.beginPath()
		ctx.ellipse(-7, 22, 5, 18, 0.18, 0, TAU)
		ctx.fill()
		ctx.restore()
	}

	// 4. Bottom-right (256..512, 256..512): magenta-pink alpine fireweed spike
	strokeTapered(ctx, traceCurve(384, 508, -Math.PI / 2, 240, range(rand, -0.1, 0.1), 8), 6, 2, 'rgb(150,76,70)')
	for (let i = 0; i < 46; i++) {
		const t = i / 46
		const fx = 384 + range(rand, -1, 1) * (64 * (1 - t) + 7)
		const fy = 492 - t * 218 + range(rand, -9, 9)
		const r = (1 - t * 0.72) * range(rand, 11, 17)
		const tipBud = t > 0.76
		ctx.fillStyle = varyRgb(tipBud ? [154, 48, 98] : [210, 84, 152], 0.18, rand)
		const petals = tipBud ? 1 : 4
		for (let p = 0; p < petals; p++) {
			const a = (p / 4) * TAU + range(rand, -0.3, 0.3)
			ctx.beginPath()
			ctx.ellipse(
				fx + Math.cos(a) * r * (tipBud ? 0 : 0.62),
				fy + Math.sin(a) * r * (tipBud ? 0 : 0.62),
				r * (tipBud ? 0.4 : 0.64),
				r * (tipBud ? 0.7 : 0.46),
				a,
				0,
				TAU,
			)
			ctx.fill()
		}
	}
}

function drawPanicle(ctx, rand) {
	const tones = [
		[188, 164, 108],
		[206, 184, 126],
		[164, 140, 92],
		[176, 148, 96],
	]
	ctx.save()
	ctx.translate(0, 512)
	for (let s = 0; s < 7; s++) {
		const base = 256 + range(rand, -60, 60)
		const pts = traceCurve(
			256 + (base - 256) * 0.2,
			510,
			-Math.PI / 2 + (base - 256) / 240 + range(rand, -0.12, 0.12),
			range(rand, 330, 480),
			range(rand, -0.35, 0.35),
			14,
		)
		strokeTapered(ctx, pts, 4, 1.4, varyRgb(pick(rand, tones), 0.1, rand))
		for (let t = 0.62; t <= 1.0; t += 0.022) {
			const p = sampleCurve(pts, t)
			for (const side of [-1, 1]) {
				if (rand() < 0.25) continue
				const a = p.a + side * range(rand, 0.25, 0.9)
				const len = range(rand, 10, 36) * (1.05 - t)
				const ex = p.x + Math.cos(a) * len * 2
				const ey = p.y + Math.sin(a) * len * 2
				ctx.strokeStyle = varyRgb(pick(rand, tones), 0.12, rand)
				ctx.lineWidth = 1.1
				ctx.beginPath()
				ctx.moveTo(p.x, p.y)
				ctx.lineTo(ex, ey)
				ctx.stroke()
				ctx.fillStyle = varyRgb(pick(rand, tones), 0.18, rand)
				ctx.beginPath()
				ctx.ellipse(ex, ey, 7.5, 2.7, a, 0, TAU)
				ctx.fill()
			}
		}
	}
	ctx.restore()
}

/** Dilate opaque RGB outward into transparent pixels via frontier BFS to prevent dark mip fringes. */
function dilateTransparentRgb(ctx, w, h) {
	const img = ctx.getImageData(0, 0, w, h)
	const d = img.data
	const total = w * h
	const filled = new Uint8Array(total)
	let frontier = []

	for (let i = 0; i < total; i++) {
		if (d[i * 4 + 3] > 16) filled[i] = 1
	}
	for (let y = 0; y < h; y++) {
		const row = y * w
		for (let x = 0; x < w; x++) {
			const idx = row + x
			if (filled[idx]) continue
			if (
				(x > 0 && filled[idx - 1]) ||
				(x + 1 < w && filled[idx + 1]) ||
				(y > 0 && filled[idx - w]) ||
				(y + 1 < h && filled[idx + w])
			) {
				frontier.push(idx)
			}
		}
	}

	const offsets = [-1, 1, -w, w]
	for (let pass = 0; pass < 3 && frontier.length > 0; pass++) {
		const nextFrontier = []
		const newlyFilled = []
		for (let k = 0; k < frontier.length; k++) {
			const idx = frontier[k]
			if (filled[idx]) continue
			const x = idx % w
			const y = (idx - x) / w
			let r = 0, g = 0, b = 0, n = 0
			for (let o = 0; o < 4; o++) {
				if (o === 0 && x === 0) continue
				if (o === 1 && x + 1 === w) continue
				if (o === 2 && y === 0) continue
				if (o === 3 && y + 1 === h) continue
				const ni = idx + offsets[o]
				if (filled[ni]) {
					r += d[ni * 4]; g += d[ni * 4 + 1]; b += d[ni * 4 + 2]; n++
				} else if (pass < 2) {
					nextFrontier.push(ni)
				}
			}
			if (n > 0) {
				d[idx * 4] = (r / n) | 0
				d[idx * 4 + 1] = (g / n) | 0
				d[idx * 4 + 2] = (b / n) | 0
				newlyFilled.push(idx)
			}
		}
		for (let k = 0; k < newlyFilled.length; k++) filled[newlyFilled[k]] = 1
		frontier = nextFrontier
	}
	ctx.putImageData(img, 0, 0)
}

let cachedAtlas = null

export function getMeadowFoliageAtlas() {
	if (cachedAtlas) return cachedAtlas
	const canvas = document.createElement('canvas')
	canvas.width = 512
	canvas.height = 1024
	const ctx = canvas.getContext('2d')
	if (ctx) {
		drawFlowers(ctx, createSeededRandom(409))
		drawPanicle(ctx, createSeededRandom(733))
		dilateTransparentRgb(ctx, canvas.width, canvas.height)
	}
	const tex = new CanvasTexture(canvas)
	tex.colorSpace = SRGBColorSpace
	tex.wrapS = tex.wrapT = ClampToEdgeWrapping
	tex.minFilter = LinearMipmapLinearFilter
	tex.magFilter = LinearFilter
	tex.generateMipmaps = true
	tex.needsUpdate = true
	cachedAtlas = tex
	return tex
}
