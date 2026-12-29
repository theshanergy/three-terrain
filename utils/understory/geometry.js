import { Float32BufferAttribute, InstancedBufferGeometry } from 'three'
import { instanceAttribute } from '../groundDetail/scans.js'
import { createSeededRandom } from '../seededRandom.js'

// Each plant has its own crown, arranged along a golden-angle spiral. Close
// shoots fold along the midrib and curl at their tips. Distant ones preserve
// the same control points, atlas, inclination and twist with fewer segments.
export function reedGeometry(near, capacity) {
	const geometry = new InstancedBufferGeometry()
	const rng = createSeededRandom(6970)
	const rand = (lo, hi) => lo + (hi - lo) * rng()
	const xyz = [], uv = [], parts = [], indices = []
	const count = 11
	const rows = near ? 5 : 2
	const cols = near ? 2 : 1
	for (let i = 0; i < count; i++) {
		const a = i * 2.399963 + rand(-0.21, 0.21)
		const s = Math.sin(a), c = Math.cos(a)
		const rank = (i + rng()) / count
		const phase = rng()
		const length = rand(0.76, 1.12)
		const radius = (0.05 + 0.50 * rank) * length
		const rise = (1.06 - rank * 0.42) * length
		const droop = rank * 0.43
		const width = rand(0.23, 0.46) * length
		const start = rand(0.02, 0.099)
		const curl = 0.31
		const twist = rand(-0.86, 0.86)
		const atlas = i % 4

		const base = xyz.length / 3
		const roll = rand(-0.55, 0.55)
		const curve = rand(-0.13, 0.13)
		const gain = rand(0.72, 1.22) * (1.06 - 0.13 * rank)
		for (let j = 0; j <= rows; j++) {
			const t = j / rows
			const azimuth = a + roll + twist * t
			const reach = start + radius * t * (1 - curl + curl * t)
			const side = curve * t * (1 - t)
			const height = rise * t - droop * t ** 3
			for (let k = 0; k <= cols; k++) {
				const u = k / cols
				const across = (u - 0.5) * width
				const fold = Math.abs(across) * 0.24 * (1 - t * 0.51)
				xyz.push(
					c * (reach - fold) - s * side - Math.sin(azimuth) * across,
					height + fold * 0.34,
					s * (reach - fold) + c * side + Math.cos(azimuth) * across,
				)
				uv.push(u, t)
				parts.push(atlas, phase, gain)
				if (j === rows || k === cols) continue
				const v = base + j * (cols + 1) + k
				indices.push(v, v + 1, v + cols + 1, v + 1, v + cols + 2, v + cols + 1)
			}
		}
	}
	geometry.setAttribute('position', new Float32BufferAttribute(xyz, 3))
	geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2))
	geometry.setAttribute('aPart', new Float32BufferAttribute(parts, 3))
	geometry.setIndex(indices)
	geometry.computeVertexNormals()
	instanceAttribute(geometry, 'aRoot', capacity, 4)
	instanceAttribute(geometry, 'aHabit', capacity, 4)
	instanceAttribute(geometry, 'aGrowth', capacity, 4)
	geometry.instanceCount = 0
	return geometry
}
