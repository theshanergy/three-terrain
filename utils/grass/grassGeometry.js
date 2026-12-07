import {
	Box3,
	BufferAttribute,
	BufferGeometry,
	InstancedBufferAttribute,
	InstancedBufferGeometry,
	Vector3,
} from 'three'
import { createSeededRandom } from '../seededRandom'

/**
 * Procedural multi-layer meadow vegetation geometry and LOD layout.
 *
 * Five instanced layers share one tile-culled pipeline:
 *  - Three concentric untextured meadow grass rings (near, mid, far) made of
 *    dense ground-hugging basal blades + slender arched upright blades.
 *  - Sparse feathery golden seed-head panicle stalks (textured cutout).
 *  - Patchy 4-species alpine wildflower tufts (textured cutout, 2x2 sheet).
 */

export const MAX_GRASS_TILES = 48
// Minimum field.g that can ever produce grow > 0 given per-tuft mask jitter.
export const MIN_VISIBLE_GRASS_MASK = 0.11
export const GRASS_MAX_TUFT_HEIGHT = 0.85

const range = (rand, min, max) => min + (max - min) * rand()
const _dir = new Vector3()
const _side = new Vector3()
const _pos = new Vector3()
const _tan = new Vector3()
const _norm = new Vector3()
const _vert = new Vector3()
const _up = new Vector3(0, 1, 0)

class TuftMeshBuilder {
	constructor() {
		this.positions = []
		this.normals = []
		this.uvs = []
		this.plant = [] // [along, sway, bladeRand, spriteKind (-1 blade, 1 panicle, 2 flower)]
		this.tone = []  // [dryBias, brightness]
		this.indices = []
		this.count = 0
	}

	vertex(p, n, u, v, along, sway, bladeRand, spriteKind = -1, dryBias = 0.5, brightness = 0.5) {
		this.positions.push(p.x, p.y, p.z)
		this.normals.push(n.x, n.y, n.z)
		this.uvs.push(u, v)
		this.plant.push(along, sway, bladeRand, spriteKind)
		this.tone.push(dryBias, brightness)
		return this.count++
	}

	blade(
		rootX,
		rootZ,
		yaw,
		height,
		width,
		lean,
		curl,
		segments,
		dryBias,
		brightness,
		bladeRand,
		sway,
		topRef,
	) {
		_dir.set(Math.cos(yaw), 0, Math.sin(yaw))
		_side.set(-_dir.z, 0, _dir.x)
		_pos.set(rootX, 0, rootZ)
		const segLen = height / segments
		let prevL = -1
		let prevR = -1

		for (let s = 0; s <= segments; s++) {
			const t = s / segments
			const angle = lean + curl * t * t
			const sinA = Math.sin(angle)
			const cosA = Math.cos(angle)
			_tan.set(_dir.x * sinA, cosA, _dir.z * sinA)
			_norm.crossVectors(_side, _tan).normalize()
			if (_norm.y < 0) _norm.negate()

			const along = Math.min(1, Math.max(0, _pos.y / topRef))
			const halfW = (width * 0.5) * (1 - Math.pow(t, 1.8) * 0.96)

			if (s < segments) {
				_vert.copy(_pos).addScaledVector(_side, -halfW)
				const vL = this.vertex(_vert, _norm, 0, t, along, sway, bladeRand, -1, dryBias, brightness)
				_vert.copy(_pos).addScaledVector(_side, halfW)
				const vR = this.vertex(_vert, _norm, 1, t, along, sway, bladeRand, -1, dryBias, brightness)
				if (prevL >= 0) {
					this.indices.push(prevL, prevR, vR, prevL, vR, vL)
				}
				prevL = vL
				prevR = vR
			} else {
				const vTip = this.vertex(_pos, _norm, 0.5, 1, along, sway, bladeRand, -1, dryBias, brightness)
				this.indices.push(prevL, prevR, vTip)
			}
			_pos.addScaledVector(_tan, segLen)
		}
		return _pos.clone()
	}

	head(center, size, yaw, pitch, uvRect, along, bladeRand, brightness = 1) {
		const right = new Vector3(Math.cos(yaw + Math.PI * 0.5), 0, Math.sin(yaw + Math.PI * 0.5)).multiplyScalar(size * 0.5)
		const up = new Vector3(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch)).multiplyScalar(size * 0.5)
		const normal = new Vector3(-Math.cos(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.sin(yaw) * Math.sin(pitch)).normalize()
		const [u0, v0, u1, v1] = uvRect
		const corners = [
			[-1, -1, u0, v0],
			[1, -1, u1, v0],
			[1, 1, u1, v1],
			[-1, 1, u0, v1],
		]
		const vIdx = corners.map(([cx, cy, u, v]) => {
			_vert.copy(center).addScaledVector(right, cx).addScaledVector(up, cy)
			return this.vertex(_vert, normal, u, v, along, 1, bladeRand, 2, 0.5, brightness)
		})
		this.indices.push(vIdx[0], vIdx[1], vIdx[2], vIdx[0], vIdx[2], vIdx[3])
	}

	build() {
		const geometry = new BufferGeometry()
		geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3))
		geometry.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3))
		geometry.setAttribute('uv', new BufferAttribute(new Float32Array(this.uvs), 2))
		geometry.setAttribute('aPlant', new BufferAttribute(new Float32Array(this.plant), 4))
		geometry.setAttribute('aTone', new BufferAttribute(new Float32Array(this.tone), 2))
		geometry.setIndex(this.indices)
		return geometry
	}
}

/** Build a merged BufferGeometry for a dense multi-blade meadow grass tuft. */
export function buildTuftGeometry(spec) {
	const rand = createSeededRandom(spec.seed)
	const b = new TuftMeshBuilder()

	// 1. Basal ground-hugging blades (1 triangle each) — lush root cushion.
	for (let i = 0; i < spec.basal; i++) {
		const r = Math.sqrt(rand()) * spec.spread * 1.25
		const angle = rand() * Math.PI * 2
		b.blade(
			Math.cos(angle) * r,
			Math.sin(angle) * r,
			angle + range(rand, -2.0, 2.0),
			spec.height * range(rand, 0.28, 0.58),
			spec.width * range(rand, 1.9, 3.0),
			range(rand, 0.52, 1.15),
			range(rand, 0.2, 0.9),
			1,
			0.08 + rand() * 0.40,
			0.72 + rand() * 0.56,
			rand(),
			0.6,
			spec.height * 0.7,
		)
	}

	// 2. Arched upright meadow blades radiating outward.
	for (let i = 0; i < spec.blades; i++) {
		const r = Math.sqrt(rand()) * spec.spread
		const angle = rand() * Math.PI * 2
		const h = spec.height * range(rand, 0.52, 1.2)
		const segs = i % 2 === 1 && spec.segments > 1 ? spec.segments - 1 : spec.segments
		b.blade(
			Math.cos(angle) * r,
			Math.sin(angle) * r,
			angle + range(rand, -1.2, 1.2),
			h,
			spec.width * range(rand, 0.72, 1.28),
			range(rand, 0.06, 0.48),
			range(rand, 0.28, 1.38),
			segs,
			rand(),
			rand(),
			rand(),
			1.0,
			spec.height,
		)
	}

	return b.build()
}

/** Build feathery golden seed-head panicle stalks. */
export function buildStalkTuftGeometry(seed) {
	const rand = createSeededRandom(seed)
	const b = new TuftMeshBuilder()
	const topRef = 0.52

	for (let i = 0; i < 5; i++) {
		const r = Math.sqrt(rand()) * 0.16
		const angle = rand() * Math.PI * 2
		const h = range(rand, 0.29, 0.48)
		const yaw = rand() * Math.PI * 2
		const lean = range(rand, 0.04, 0.30)
		const tip = b.blade(
			Math.cos(angle) * r,
			Math.sin(angle) * r,
			yaw,
			h,
			0.012,
			lean,
			range(rand, 0.0, 0.38),
			2,
			0.9,
			0.85,
			rand(),
			1.0,
			topRef,
		)
		const plumeLen = range(rand, 0.065, 0.105)
		const axis = new Vector3(Math.cos(yaw) * Math.sin(lean), Math.cos(lean), Math.sin(yaw) * Math.sin(lean))
		const cardSpin = rand() * Math.PI
		// Two crossed feathery panicle cards sampling bottom half of foliage atlas (v: 0.02..0.48)
		for (const rot of [0, 1]) {
			const halfSide = new Vector3(
				Math.cos(cardSpin + rot * Math.PI * 0.5),
				0,
				Math.sin(cardSpin + rot * Math.PI * 0.5),
			).multiplyScalar(plumeLen * 0.32)
			const pBot = tip.clone().addScaledVector(axis, -plumeLen * 0.45)
			const pTop = tip.clone().addScaledVector(axis, plumeLen * 0.55)
			const alongBot = Math.min(1, Math.max(0, pBot.y / topRef))
			const alongTop = Math.min(1, Math.max(0, pTop.y / topRef))
			const br = rand()
			const v0 = b.vertex(pBot.clone().sub(halfSide), _up, 0.10, 0.02, alongBot, 1, br, 1, 0.9, 1)
			const v1 = b.vertex(pBot.clone().add(halfSide), _up, 0.90, 0.02, alongBot, 1, br, 1, 0.9, 1)
			const v2 = b.vertex(pTop.clone().sub(halfSide), _up, 0.10, 0.47, alongTop, 1, br, 1, 0.9, 1)
			const v3 = b.vertex(pTop.clone().add(halfSide), _up, 0.90, 0.47, alongTop, 1, br, 1, 0.9, 1)
			b.indices.push(v0, v1, v3, v0, v3, v2)
		}
	}
	for (let i = 0; i < 3; i++) {
		const a = rand() * Math.PI * 2
		b.blade(
			Math.cos(a) * 0.08,
			Math.sin(a) * 0.08,
			a,
			range(rand, 0.17, 0.28),
			0.011,
			range(rand, 0.2, 0.55),
			range(rand, 0.45, 1.2),
			2,
			rand(),
			rand(),
			rand(),
			1.0,
			topRef,
		)
	}
	return b.build()
}

/** Build alpine wildflower clump with stems, 2x2-sheet flower heads, and basal leaves. */
export function buildFlowerTuftGeometry(seed) {
	const rand = createSeededRandom(seed)
	const b = new TuftMeshBuilder()
	const topRef = 0.34
	// Top-left cell of 2x2 wildflower sheet (in top half of 512x1024 atlas: u 0..0.5, v 0.75..1.0)
	const padU = 0.012
	const padV = 0.006
	const baseUv = [padU, 0.75 + padV, 0.5 - padU, 1.0 - padV]

	for (let i = 0; i < 6; i++) {
		const r = Math.sqrt(rand()) * 0.20
		const angle = rand() * Math.PI * 2
		const h = range(rand, 0.15, 0.31)
		const yaw = rand() * Math.PI * 2
		const tip = b.blade(
			Math.cos(angle) * r,
			Math.sin(angle) * r,
			yaw,
			h,
			0.009,
			range(rand, 0.0, 0.28),
			range(rand, -0.18, 0.28),
			2,
			0.2,
			0.3,
			rand(),
			1.0,
			topRef,
		)
		const along = Math.min(1, Math.max(0, tip.y / topRef))
		const headSize = range(rand, 0.034, 0.058)
		b.head(tip, headSize, yaw, range(rand, 0.45, 1.1), baseUv, along, rand(), 1.0)
		if (i % 2 === 0) {
			const sub = tip.clone().add(new Vector3(range(rand, -0.04, 0.04), -range(rand, 0.025, 0.07), range(rand, -0.04, 0.04)))
			b.head(sub, headSize * 0.74, yaw + 2.4, range(rand, 1.15, 1.5), baseUv, along * 0.85, rand(), 0.92)
		}
	}
	for (let i = 0; i < 6; i++) {
		const a = rand() * Math.PI * 2
		const r = range(rand, 0.03, 0.17)
		b.blade(
			Math.cos(a) * r,
			Math.sin(a) * r,
			a,
			range(rand, 0.09, 0.19),
			0.017,
			range(rand, 0.32, 0.82),
			range(rand, 0.4, 1.15),
			1,
			rand() * 0.35,
			0.35,
			rand(),
			0.8,
			topRef,
		)
	}
	return b.build()
}

/** Build the 5 meadow vegetation plans (3 grass LOD rings + panicle stalks + wildflowers). */
export function buildGrassRingPlans(config) {
	const reach = config.patchRadius
	const density = Math.max(0.25, Math.min(1.45, config.count / 220_000))
	const invSqrtD = 1 / Math.sqrt(Math.max(density, 0.35))
	const girth = Math.min(1.65, Math.pow(density, -0.42))
	const segs = Math.max(2, Math.min(3, config.bladeSegments))

	const r3 = reach * 0.56
	const r4 = reach * 0.77
	const r1 = Math.max(7, reach * 0.17)
	const r2 = Math.min(r3 - 1, Math.max(14, reach * 0.38))
	// Keep mid-ring solid until near-ring coverage is mostly established,
	// avoiding a transparency dip across the overlap.
	const rMid = r1 + (r2 - r1) * 0.45

	const rings = [
		{
			name: 'grass-near',
			kind: 'meadow',
			textured: false,
			fadeEdge: 'outer',
			tile: 8,
			spacing: 0.31 * invSqrtD,
			ring: [0, 0, r1, r2],
			salt: 1,
			normalMix: 0.62,
			baseShade: 0.42,
			spread: 0.21,
			seed: 5,
			tuft: {
				blades: segs >= 3 ? 10 : 8,
				basal: segs >= 3 ? 14 : 9,
				segments: segs,
				height: 0.215,
				width: 0.0115,
				spread: 0.21,
				seed: 5,
			},
		},
		{
			name: 'grass-mid',
			kind: 'meadow',
			textured: false,
			fadeEdge: 'inner',
			tile: 16,
			spacing: 0.64 * invSqrtD,
			ring: [r1, rMid, r3, r4],
			salt: 2,
			normalMix: 0.46,
			baseShade: 0.58,
			spread: 0.35,
			seed: 6,
			tuft: {
				blades: 8,
				basal: segs >= 3 ? 9 : 6,
				segments: 2,
				height: 0.23,
				width: 0.032,
				spread: 0.35,
				seed: 6,
			},
		},
		{
			name: 'grass-far',
			kind: 'meadow',
			textured: false,
			tile: 32,
			spacing: 1.28 * invSqrtD,
			ring: [r3, r4, reach * 0.82, reach],
			salt: 3,
			normalMix: 0.30,
			baseShade: 0.78,
			spread: 0.65,
			seed: 7,
			tuft: {
				blades: 7,
				basal: 0,
				segments: 1,
				height: 0.24,
				width: 0.075,
				spread: 0.65,
				seed: 7,
			},
		},
		{
			name: 'grass-stalks',
			kind: 'stalks',
			textured: true,
			tile: 16,
			spacing: 1.0 * invSqrtD,
			ring: [0, 0, reach * 0.52, reach * 0.82],
			salt: 4,
			normalMix: 0.50,
			baseShade: 0.50,
			spread: 0.20,
			seed: 8,
		},
		{
			name: 'grass-flowers',
			kind: 'flowers',
			textured: true,
			tile: 16,
			spacing: 0.88 * invSqrtD,
			ring: [0, 0, reach * 0.46, reach * 0.72],
			salt: 5,
			normalMix: 0.35,
			baseShade: 0.52,
			spread: 0.22,
			seed: 9,
		},
	]

	return { rings, girth, reach }
}

/** Wrap a layer's tuft geometry with per-instance lattice cell coords across MAX_GRASS_TILES. */
export function buildRingInstancedGeometry(plan) {
	const grid = Math.max(2, Math.round(plan.tile / plan.spacing))
	const cellsPerTile = grid * grid
	const spacing = plan.tile / grid
	const tuft =
		plan.kind === 'stalks'
			? buildStalkTuftGeometry(plan.seed)
			: plan.kind === 'flowers'
				? buildFlowerTuftGeometry(plan.seed)
				: buildTuftGeometry(plan.tuft)

	const geometry = new InstancedBufferGeometry()
	for (const name of Object.keys(tuft.attributes)) {
		geometry.setAttribute(name, tuft.attributes[name])
	}
	geometry.setIndex(tuft.index)

	const cellCoords = new Float32Array(cellsPerTile * MAX_GRASS_TILES * 2)
	for (let i = 0; i < cellsPerTile * MAX_GRASS_TILES; i++) {
		const local = i % cellsPerTile
		cellCoords[i * 2] = local % grid
		cellCoords[i * 2 + 1] = Math.floor(local / grid)
	}
	geometry.setAttribute('aCell', new InstancedBufferAttribute(cellCoords, 2))
	geometry.instanceCount = 0
	return { geometry, cellsPerTile, spacing }
}

const _tileBox = new Box3()
const _tileBounds = { minY: 0, maxY: 0, maxMask: 0 }
const _candidates = []
const _candidatePool = []

function sortFrontToBack(a, b) {
	return a.nearSq - b.nearSq
}

function collectRingCandidates(camX, camZ, plan, frustum, field) {
	const tileSize = plan.tile
	const rIn = plan.ring[0]
	const rOut = plan.ring[3]
	const rInSq = rIn * rIn
	const rOutSq = rOut * rOut
	const padXZ = plan.spread * 1.4 + 0.5
	const padY = GRASS_MAX_TUFT_HEIGHT + 0.2

	const tx0 = Math.floor((camX - rOut) / tileSize)
	const tx1 = Math.floor((camX + rOut) / tileSize)
	const tz0 = Math.floor((camZ - rOut) / tileSize)
	const tz1 = Math.floor((camZ + rOut) / tileSize)

	_candidates.length = 0

	for (let tz = tz0; tz <= tz1; tz++) {
		const worldZ0 = tz * tileSize
		const worldZ1 = worldZ0 + tileSize
		const nearZ = Math.max(worldZ0, Math.min(worldZ1, camZ)) - camZ
		const nearZSq = nearZ * nearZ
		if (nearZSq > rOutSq) continue
		const farZ = Math.max(Math.abs(worldZ0 - camZ), Math.abs(worldZ1 - camZ))
		const farZSq = farZ * farZ

		for (let tx = tx0; tx <= tx1; tx++) {
			const worldX0 = tx * tileSize
			const worldX1 = worldX0 + tileSize
			const nearX = Math.max(worldX0, Math.min(worldX1, camX)) - camX
			const nearSq = nearX * nearX + nearZSq
			if (nearSq > rOutSq) continue

			const farX = Math.max(Math.abs(worldX0 - camX), Math.abs(worldX1 - camX))
			const farSq = farX * farX + farZSq
			if (rIn > 0 && farSq < rInSq) continue

			if (!field.tileBounds(worldX0, worldZ0, worldX1, worldZ1, _tileBounds)) continue
			if (_tileBounds.maxMask <= MIN_VISIBLE_GRASS_MASK) continue

			_tileBox.min.set(worldX0 - padXZ, _tileBounds.minY - 0.15, worldZ0 - padXZ)
			_tileBox.max.set(worldX1 + padXZ, _tileBounds.maxY + padY, worldZ1 + padXZ)
			if (!frustum.intersectsBox(_tileBox)) continue

			const idx = _candidates.length
			let entry = _candidatePool[idx]
			if (!entry) {
				entry = { x: 0, z: 0, nearSq: 0, farSq: 0 }
				_candidatePool[idx] = entry
			}
			entry.x = worldX0
			entry.z = worldZ0
			entry.nearSq = nearSq
			entry.farSq = farSq
			_candidates.push(entry)
		}
	}

	_candidates.sort(sortFrontToBack)
	return _candidates
}

/**
 * Select frustum-visible, non-empty world-locked tiles for a single LOD ring,
 * sorted front-to-back for early-Z rejection.
 */
export function selectRingTiles(camX, camZ, plan, frustum, field, outTiles) {
	const candidates = collectRingCandidates(camX, camZ, plan, frustum, field)
	const count = Math.min(candidates.length, outTiles.length)
	for (let i = 0; i < count; i++) {
		outTiles[i].set(candidates[i].x, candidates[i].z)
	}
	return count
}

/**
 * Partition selected tiles into a strictly-opaque core bucket (preserving
 * hardware early-Z) and a transition-band bucket that uses opacity fade.
 */
export function selectSplitRingTiles(camX, camZ, plan, frustum, field, outOpaque, outFade, outCounts) {
	const candidates = collectRingCandidates(camX, camZ, plan, frustum, field)
	const fadeEdge = plan.fadeEdge
	const boundSq =
		fadeEdge === 'outer'
			? plan.ring[2] * plan.ring[2]
			: fadeEdge === 'inner'
				? plan.ring[1] * plan.ring[1]
				: 0

	let opaque = 0
	let fade = 0
	for (let i = 0; i < candidates.length; i++) {
		const c = candidates[i]
		const isOpaque =
			fadeEdge === 'outer'
				? c.farSq <= boundSq
				: fadeEdge === 'inner'
					? c.nearSq >= boundSq
					: true
		if (isOpaque) {
			if (opaque < outOpaque.length) outOpaque[opaque++].set(c.x, c.z)
		} else if (fade < outFade.length) {
			outFade[fade++].set(c.x, c.z)
		}
	}
	outCounts.opaque = opaque
	outCounts.fade = fade
	return outCounts
}
