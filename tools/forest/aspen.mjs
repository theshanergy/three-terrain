// Rebuild all three LODs from one branching skeleton. Every fork, tip, bark
// seam and leaf cluster keeps its placement as geometry is simplified.
import { Vector3 } from 'three'
import { createSeededRandom } from '../../utils/seededRandom.js'

const TAU = 2 * Math.PI
const radial = a => new Vector3(Math.cos(a), 0, Math.sin(a))
const up = new Vector3(0, 1, 0)
const taper = t => 1 - 0.94 * t
const surface = () => ({ p: [], n: [], uv: [], color: [], indices: [] })

function vertex(mesh, p, n, u, v, tint) {
	mesh.p.push(...p)
	mesh.n.push(...n)
	mesh.uv.push(u, v)
	mesh.color.push(...tint)
}

function tube(mesh, curve, radius, sides, steps, wood, twist) {
	let right = new Vector3(1, 0, 0)
	let length = 0
	const joints = []
	for (let i = 0; i <= steps; ++i) {
		const t = i / steps
		const center = curve(t)
		joints.push(center)
		const axis = curve(t + 0.001).sub(curve(t - 0.001)).normalize()
		right = right.projectOnPlane(axis).normalize()
		const cross = axis.clone().cross(right)
		const base = mesh.p.length / 3
		if (i) length += center.distanceTo(joints[i - 1])
		const brightness = wood(t)
		for (let j = 0; j <= sides; ++j) {
			const a = TAU * j / sides
			const n = right.clone().multiplyScalar(Math.cos(a)).addScaledVector(cross, Math.sin(a))
			const r = radius(t) * (1 + 0.06 * Math.sin(3 * a + twist + t * 2) + 0.035 * Math.cos(5 * a))
			const p = center.clone().addScaledVector(n, r)
			const u = j / sides + twist + 0.03 * length + 0.07 * Math.sin(length * 1.75)
			const shade = brightness * (0.97 + 0.03 * Math.cos(3 * a + t * 6))
			vertex(mesh, p, n, u, -length / 3.92, [0.94 * shade, 0.96 * shade, 0.85 * shade])
			if (i && j) {
				const k = base + j
				const h = k - sides - 1
				mesh.indices.push(h - 1, h, k - 1, k - 1, h, k)
			}
		}
		if (i === steps && radius(t) > 0.005) {
			const cap = mesh.p.length / 3
			vertex(mesh, center, axis, twist + 0.5, -length / 3.92, [0.36, 0.27, 0.19])
			for (let j = 0; j < sides; ++j) mesh.indices.push(cap, base + j, base + j + 1)
		}
	}
	// Forks meet the actual polygons at every LOD, even where a bent twig
	// has become a single straight segment on a distant tree.
	return t => {
		const i = Math.min(steps - 1, Math.floor(t * steps))
		return joints[i].clone().lerp(joints[i + 1], t * steps - i)
	}
}

function shoot(mesh, origin, axis, length, width, roll, tile, shade, folded) {
	const right = axis.clone().cross(up).normalize().applyAxisAngle(axis, roll)
	const face = right.clone().cross(axis)
	const steps = folded ? 2 : 1
	const base = mesh.p.length / 3
	for (let i = 0; i <= steps; ++i) {
		const t = i / steps
		for (let j = 0; j <= 1; ++j) {
			const p = origin.clone().addScaledVector(axis, length * t)
				.addScaledVector(right, (j - 0.5) * width)
				.addScaledVector(face, 0.12 * length * Math.sin(Math.PI * t))
			// Round normals across a shoot rather than lighting a flat card.
			const n = face.clone().addScaledVector(right, (j - 0.5) * 1.25)
				.addScaledVector(axis, (t - 0.4) * 0.82).normalize()
			const color = shade * (0.58 + 0.42 * t)
			vertex(mesh, p, n, ((tile & 1) + j) / 2, ((tile >> 1) + 1 - t) / 2, [color, color, color])
		}
		if (i) {
			const k = base + i * 2
			mesh.indices.push(k - 2, k - 1, k, k, k - 1, k + 1)
		}
	}
}

export function aspen(lod, seed, spreading) {
	const random = createSeededRandom(seed)
	const range = (a, b) => a + (b - a) * random()
	const wood = surface(), foliage = surface()
	const height = spreading ? 14.6 : 17.7
	const lean = spreading ? 0.052 : -0.015
	const spine = t => {
		const y = height * t
		return new Vector3(
			y * lean + (0.07 + t * 0.15) * Math.sin(y * 0.70),
			y,
			0.16 * Math.sin(y * 0.67) + 0.28 * t * Math.sin(y * 1.22),
		)
	}
	// Spend more axial rings on the buttress and root flare than on the crown.
	const stemT = t => (0.35 + t * 0.65) * t * 1.03 - 0.03
	const stem = tube(wood, t => spine(stemT(t)), t =>
		0.010 + 0.151 * Math.pow(Math.max(0, 1 - stemT(t)), 0.68) + 0.103 * Math.exp(-Math.max(stemT(t), 0) * 39),
		[16, 9, 6][lod], [26, 15, 8][lod],
		t => Math.min(0.84, 0.035 + 3.1 * t) * (1 - 0.68 * t ** 3), 0.34)
	if (!lod) for (let i = 0; i < 6; ++i) {
		const ray = radial(i * 2.4)
		tube(wood, t => ray.clone().multiplyScalar(0.10 + t * 0.58).addScaledVector(up, 0.18 - t * 0.43),
			t => 0.094 * taper(t), 5, 3, () => 0.24, i * 0.21)
	}
	const n = spreading ? 25 : 23
	for (let i = 0; i < n; ++i) {
		const t = (i + range(0.05, 0.95)) / n
		const a = 2.39996 * i + range(-0.52, 0.52)
		const ray = radial(a), flank = radial(a + Math.PI / 2)
		const origin = (spreading ? 0.28 : 0.37) + (spreading ? 0.68 : 0.59) * t
		const root = stem((Math.sqrt(0.35 ** 2 + 2.6 * (origin + 0.03) / 1.03) - 0.35) / 1.3)
		const radius = range(0.79, 1.11) * (spreading ? 3.2 : 2.43) *
			(0.46 + 0.62 * Math.sin(t * Math.PI) - 0.18 * t)
		const rise = Math.min(height - root.y, range(0.7, 2.4) + 0.85 * t)
		const kink = range(-0.39, 0.39)
		const branch = s => root.clone()
			.addScaledVector(ray, radius * s * (1.29 - 0.29 * s))
			.addScaledVector(flank, kink * Math.sin(s * 4))
			.addScaledVector(up, rise * s * (0.51 + 0.49 * s))
		const thickness = range(0.031, 0.049) * (1.06 - 0.44 * t)
		const limb = tube(wood, branch, s => thickness * taper(s), [5, 4, 3][lod], [5, 3, 1][lod],
			s => 0.35 - 0.23 * s, i * 0.374)
		for (let j = 0; j < 5; ++j) {
			const q = (j + 1) / 5
			const base = limb(q)
			const bearing = a + (j % 2 ? 1 : -1) * range(0.51, 1.60)
			const length = range(0.55, 1.05)
			const axis = radial(bearing).addScaledVector(up, range(0.27, 1.63)).normalize()
			const twig = s => base.clone().addScaledVector(axis, length * s)
				.addScaledVector(up, 0.21 * s * s)
			const sprig = lod < 2
				? tube(wood, twig, s => 0.020 * taper(s), 3, lod ? 1 : 2, () => 0.14, i + q)
				: null
			for (let k = 0; k < 3; ++k) {
				const offset = range(0.24, 0.82)
				const d = radial(bearing + range(-1.17, 1.17)).addScaledVector(up, range(-0.1, 2.4)).normalize()
				const size = range(0.86, 1.47)
				const roll = range(0, TAU)
				const tile = Math.floor(4 * random())
				const shade = range(0.71, 1.0) * (0.73 + 0.27 * q)
				if (lod === 2 && k === 2) continue
				const tip = twig(offset).addScaledVector(d, size)
				const origin = sprig ? sprig(offset) : base
				const direction = tip.clone().sub(origin)
				const extent = direction.length()
				const width = size * (lod === 2 ? 1.02 : 0.83)
				shoot(foliage, origin, direction.normalize(), extent, width, roll, tile, shade, lod === 0)
			}
		}
	}
	// Retired lower limbs break up the clear, scarred trunk.
	if (lod < 2) for (let i = 0; i < 7; ++i) {
		const a = range(0.1, 0.35)
		const ray = radial(i * 2.4).multiplyScalar(range(0.19, 0.61))
		tube(wood, t => spine(a).addScaledVector(ray, t).addScaledVector(up, t * t * 0.11),
			t => 0.037 * (1 - 0.76 * t), 4, 2, () => 0.16, i * 0.18)
	}
	return [wood, foliage]
}
