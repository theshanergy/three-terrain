// node tools/understory/bake.mjs [scan cache]
// The atlas stores plant parts, not entire bushes. Each is assembled into
// different curved shoots at runtime. See public/assets/understory/CREDITS.md.
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { source, panel, finish } from './paint.mjs'

const cache = process.argv[2] || '.artifacts/flora-src'
const out = fileURLToPath(new URL('../../public/assets/understory/', import.meta.url))
for (const dir of [cache, out]) mkdirSync(dir, { recursive: true })
const lookup = id => source(cache, id)
const fern = lookup('fern_02'), ovate = lookup('shrub_01'), narrow = lookup('shrub_02'), oval = lookup('shrub_04')
const ray = lookup('flower_ursinia')(485, 233, 796, 497)
ray.anchor = 0
const ferns = [fern(91, 114, 241, 971), fern(321, 25, 466, 782), fern(731, 112, 857, 917), fern(520, 28, 674, 512)]
const broad = [ovate(206, 420, 484, 824), ovate(450, 0, 701, 450), ovate(694, 404, 948, 786), ovate(761, 132, 904, 357)]
const thick = [oval(242, 657, 335, 937), oval(385, 717, 490, 949), oval(443, 412, 547, 644), oval(543, 79, 625, 393), oval(135, 103, 229, 327)]
const slender = [narrow(533, 325, 693, 920), narrow(843, 371, 964, 837), narrow(686, 420, 812, 841), narrow(730, 38, 802, 422)]
const pick = (values, range) => values[Math.floor(range(0, values.length))]
const tint = (rgb, scale) => rgb.map(c => c * scale)

for (let id = 0; id < 4; id++) {
	panel(id, ({ stamp, range }) => {
		stamp(ferns[id], 128, 509, 0, 499, 182, [1.27, 1.39, 1.26], range(-0.09, 0.09))
	})
}

// Woody shoots. The exposed length of twig, leaf aspect, arrangement,
// colour and fruiting habit change between the three families.
function shoot(id, { stamp, shape, branch, range }) {
	const sage = id >= 12, willow = id >= 8 && !sage
	const bark = sage ? [133, 113, 81] : [109, 70, 42]
	const leaves = sage ? thick : willow ? slender : (id & 1 ? broad : thick)
	const hue = sage ? [1.09, 1.15, 1.31] : willow ? [0.87, 1.09, 0.71] : id & 1 ? [0.77, 0.82, 0.86] : [0.61, 0.76, 0.55]
	const end = [range(99, 152), range(62, 87)]
	const root = [128, 510]
	const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
	const types = sage ? 12 : willow ? 7 : 9
	branch(...root, ...end, sage ? 11 : 13, bark)
	function tip(start, stop, sign, count) {
		const axis = Math.atan2(stop[0] - start[0], start[1] - stop[1])
		branch(...start, ...stop, sage ? 4.2 : 5.7, tint(bark, range(0.9, 1.2)))
		for (let i = 0; i < count; i++) {
			const t = (i + range(0.3, 0.8)) / count
			const [x, y] = mix(start, stop, t)
			const a = i === count - 1 ? axis : axis + sign * range(0.44, 1.44)
			const room = Math.min((Math.sin(a) > 0 ? 248 - x : x - 8) / (Math.abs(Math.sin(a)) + 0.13), (y - 7) / (Math.max(0, Math.cos(a)) + 0.04))
			const len = Math.min(room, (sage ? 37 : willow ? 76 : 61) * range(0.7, 1.29))
			const shade = range(0.84, 1.22) * (0.88 + 0.24 * t)
			const width = (sage ? 0.22 : willow ? 0.26 : 0.64) * range(0.54, 1.12)
			if (!sage) branch(x, y, x + Math.sin(a) * len * 0.36, y - Math.cos(a) * len * 0.36, 2.8, bark)
			stamp(pick(leaves, range), x, y, a, len, len * width, tint(hue, shade), range(-0.09, 0.09), range(-0.8, 0.8))
			if (sage) {
				shape(x, y, a - 0.25 * sign, len * 0.75, len * 0.16, tint([148, 149, 114], shade))
				if (id % 2 && t > 0.64) {
					const dx = x + Math.sin(a) * len, dy = y - Math.cos(a) * len
					branch(x, y, dx, dy, 1.9, [193, 162, 83])
					for (let j = 0; j < 6; j++) {
						const sx = dx + range(-5, 5), sy = dy + range(-2, 8)
						branch(dx, dy, sx, sy, 1.7, [193, 162, 83])
						shape(sx, sy, a, 6, 4, [221, 189, 101])
					}
				}
			}
			if (id === 6 && i === count - 2 && range(0, 1) < 0.42) {
				for (let j = 0; j < 4; j++) {
					const bx = x + range(-7, 7), by = y + range(4, 13)
					shape(bx, by, 0, 11, 10, tint([170, 34, 29], range(0.83, 1.3)))
					shape(bx - 1, by - 6, 0, 2.7, 2.6, [255, 185, 142])
				}
			}
			sign = -sign
		}
	}
	for (let j = 0; j < types; j++) {
		const t = (sage ? 0.08 : 0.19) + 0.70 * (j + range(-0.21, 0.21)) / types
		const sign = j % 2 ? -1 : 1
		const top = mix(root, end, t)
		const to = [128 + sign * range(49, 92), Math.max(67, top[1] - range(67, 150))]
		tip(top, to, sign, sage ? 14 : willow ? 7 : 6)
	}
	tip(mix(root, end, 0.25), end, 1, sage ? 19 : 12)
}
for (let id = 4; id < 16; id++) panel(id, draw => shoot(id, draw))

// Inflorescences. Four forms with individual flowers or bracts along a
// continuous stalk. A separate basal rosette is spread around each clump.
function flower(id, { stamp, shape, branch, range }) {
	const hue = [98, 117, 46]
	const x1 = range(108, 149), tip = id === 19 ? 74 : 45
	const at = y => x1 + (128 - x1) * (y - tip) / (510 - tip)
	function hand(x, y, a, size) {
		for (let n = -3; n <= 3; n++) {
			const len = size * (1 - Math.abs(n) * 0.105)
			stamp(pick(thick, range), x, y, a + n * 0.54, len, len * 0.265, [0.76, 0.94, 0.68], range(-0.15, 0.15), n * 0.2)
		}
	}
	if (id >= 20) {
		for (let i = 0; i < 6; i++) {
			const sign = i % 2 ? 1 : -1
			const x = i === 5 ? x1 : 128 + sign * range(23, 49)
			const y = 390 - i * 57
			branch(128, 509, x, y, 6, hue)
			if (id === 20) hand(x, y, sign * 0.53, range(66, 88))
			else {
				for (let j = 0; j <= 2; j++) {
					stamp(pick(id === 23 ? broad : thick, range), x, y, sign * j * 0.49, range(64, 95), range(28, 52), [0.73, 0.94, 0.59], range(-0.13, 0.13), 0.34)
				}
			}
		}
		return
	}
	branch(128, 510, x1, tip, id === 17 ? 11 : 7, hue)
	for (let i = 0; i < 8; i++) {
		const sign = i % 2 ? 1 : -1
		const y = 471 - 28 * i
		if (id === 16) {
			const x = at(y) + sign * range(27, 63)
			branch(at(y), y, x, y - 62, 4.5, hue)
			hand(x, y - 62, sign * 0.76, 44)
		} else {
			stamp(pick(id === 19 ? broad : thick, range), at(y), y, sign * range(0.36, 1.1), range(61, 106), id === 19 ? 54 : 28, [0.71, 0.88, 0.58])
		}
	}
	if (id === 19) {
		for (const [x, y, w, h, a] of [[61, 189, 85, 57, -0.3], [192, 245, 70, 61, 0.45], [x1, 68, 121, 103, 0.23]]) {
			branch(at(y + 149), y + 149, x, y, 5, hue)
			stamp(ray, x - Math.sin(a) * h / 2, y + Math.cos(a) * h / 2, a, h, w, [1.28, 1.4, 0.8])
		}
		return
	}
	const rows = [22, 13, 14][id - 16]
	for (let i = 0; i < rows; i++) {
		const t = i / rows
		const baseY = tip + [195, 164, 105][id - 16] * (1 - t)
		for (let j = -1; j <= 1; j++) {
			const y = baseY + range(-5, 5)
			const x = at(y)
			const a = j * range(0.39, 1.38) + range(-0.21, 0.21)
			if (id === 16) {
				const l = range(24, 45) * (1 - t * 0.72)
				const blue = range(0.75, 1.27) + t * 0.2
				shape(x, y, a * 1.22, l, 22 - t * 12, tint([85, 63, 172], blue), 0.16, -a, 'petal')
				shape(x, y - 2, a * 0.94, l * 0.91, 17 - t * 9, tint([150, 128, 243], blue), 0.1, a, 'petal')
				shape(x, y - 4, a * 0.91, l * 0.65, 8, [232, 224, 245])
			} else if (id === 17) {
				const l = range(27, 58) * (1 - t * 0.34)
				shape(x, y, a * 0.87, l, 16, tint([251, 58, 23], range(0.79, 1.22)), 0.12, a, 'petal')
				shape(x, y, a * 0.68, l * 1.22, 6, [245, 119, 31], 0, 0, 'blade')
			} else {
				shape(x, y, a * 1.6 + range(-0.44, 0.44), range(11, 23), 13, tint([250, 241, 207], range(0.86, 1.2)))
			}
		}
	}
}
for (let id = 16; id < 24; id++) panel(id, draw => flower(id, draw))

// Shore reeds and dry bunchgrass. Bend, thickness, seed mass and the
// distribution of old and new blades vary independently within each tuft.
function tuft(id, { shape, branch, range }) {
	const dry = id >= 28
	const stalk = dry ? [192, 159, 92] : [124, 139, 50]
	for (let i = 0; i < 17; i++) {
		const w = range(5, dry ? 9 : 17)
		const l = range(176, 452)
		const x = range(100, 154)
		const a = range(-0.94, 0.94) * 94 / l
		const old = range(0, 1) < (dry ? 0.74 : 0.17)
		const color = old ? [198, 164, 93] : dry ? [154, 142, 75] : [106, 129, 41]
		shape(x, 510, a, l, w, tint(color, range(0.64, 1.24)), range(-19, 19) / w, range(-0.85, 0.85), 'blade')
	}
	if (id === 24 || id === 28) return
	const cattail = id === 25
	for (let i = 0; i < (cattail ? 1 : dry ? 6 : 4); i++) {
		const x = range(68, 188), y = range(128, 212)
		const angle = (x - 128) / 310
		branch(128, 510, x, y, dry ? 2.7 : 5, stalk)
		const dx = Math.sin(angle), dy = -Math.cos(angle)
		branch(x, y, x + dx * 112, y + dy * 112, cattail ? 4 : 1.6, stalk)
		if (cattail) {
			shape(x, y, angle, 89, 15, [101, 63, 34], 0, 0, 'wood')
			continue
		}
		for (let j = 0; j < 21; j++) {
			const a = angle + range(-0.89, 0.89)
			const t = j * 4.8
			const c = tint(dry ? [212, 179, 111] : [177, 153, 77], range(0.84, 1.21))
			shape(x + dx * t, y + dy * t, a, range(9, 23), 4.4, c)
		}
	}
}
for (let id = 24; id < 32; id++) panel(id, draw => tuft(id, draw))
finish(out)
