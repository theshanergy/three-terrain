import { Box3 } from 'three'
import { smoothstep } from '../math.js'
import { createSeededRandom, hashCoords } from '../seededRandom.js'
import { sampleMoisture } from '../terrain/climate.js'
import { meadowGap, meadowOasis, meadowPatch } from './meadow.js'
import { CELL_SIZE, MAX_RANGE, surfaceAt, waterForCell } from '../groundDetail/placement.js'
const count = 16
const spacing = CELL_SIZE / count
const TAU = Math.PI * 2

function localWater(terrain, x, z, sea) {
	// Reeds need shelter. The open side of a sandy headland usually has
	// much less nearby land than a meandering channel or upland pond.
	let exposed = 0
	for (let i = 0; i < 8; i++) {
		const angle = i * Math.PI / 4
		const h = terrain.getHeight(x + 93 * Math.cos(angle), z + 93 * Math.sin(angle)) - sea
		exposed += 1 - smoothstep(-3, 1.8, h)
	}
	return 1 - smoothstep(1.3, 3.7, exposed)
}

// A site's seed is independent of its neighbours. A change in density,
// slope or tile readiness never shifts the next patch of reeds.
export function growCell(ix, iz, terrain, state, recycle = []) {
	const bx = ix * CELL_SIZE, bz = iz * CELL_SIZE
	const cx = bx + CELL_SIZE * 0.5, cz = bz + CELL_SIZE * 0.5
	const { worldSeed, terrainHeightScale, grassHeight, vegetationDensity } = state
	const water = waterForCell(terrain, state, cx, cz)
	const step = state.minTileSize / state.tileResolution
	const moisture = sampleMoisture(cx, cz, state)
	const wet = smoothstep(-0.085, 0.24, moisture)
	const salt = worldSeed ^ 247891
	const items = [], tall = []
	const box = new Box3()
	let reach = 0
	let inlet

	function plant(site, size, color, shade, rand) {
		const { x, y, z, dx, dz } = site
		const item = recycle.pop() ?? {}
		const yaw = TAU * rand()
		const range = Math.min(MAX_RANGE, 27 + size * 59)
		item.x = x
		item.y = y
		item.z = z
		item.dx = dx
		item.dz = dz
		item.panel = 24
		item.size = size
		item.cos = Math.cos(yaw)
		item.sin = Math.sin(yaw)
		item.aspect = 0.77 * (0.80 + rand() * 0.45)
		item.color = color
		item.shade = shade * (0.74 + rand() * 0.51)
		item.range = range
		items.push(item)
		if (range > 85) tall.push(item)
		reach = Math.max(reach, range)
		const r = size * 1.8
		box.min.x = Math.min(box.min.x, x - r)
		box.min.y = Math.min(box.min.y, y - 0.3 * size)
		box.min.z = Math.min(box.min.z, z - r)
		box.max.x = Math.max(box.max.x, x + r)
		box.max.y = Math.max(box.max.y, y + r)
		box.max.z = Math.max(box.max.z, z + r)
	}

	if (wet <= 0.1) return { items, tall, box, reach, detailed: true }
	for (let j = 0; j < count; j++) for (let i = 0; i < count; i++) {
		const rand = createSeededRandom(hashCoords(ix * count + i, iz * count + j, salt))
		const x = bx + (i + rand()) * spacing
		const z = bz + (j + rand()) * spacing
		const site = surfaceAt(terrain, x, z, step)
		const sea = water(x, z)
		const elevation = site.y - sea
		const grade = site.dx * site.dx + site.dz * site.dz
		if (elevation < -0.23 || elevation >= 2.3 || grade > 0.115 || site.y > terrainHeightScale * (grassHeight + 0.06)) continue

		const canopy = smoothstep(0.50, 0.88, terrain.sampleChannel(x, z, 3))
		const oasis = meadowOasis(x, z)
		const gap = meadowGap(x, z)
		const patch = meadowPatch(oasis, gap)
		const snow = smoothstep(grassHeight - 0.012, grassHeight + 0.056,
			site.y / terrainHeightScale + site.dz * 0.015 + (gap - 0.5) * 0.058)
		const rooted = (1 - smoothstep(0.19, 0.72, grade)) * (1 - snow) * vegetationDensity
		const bank = 1 - smoothstep(0.26, 2.3, elevation)
		const roll = rand()
		const hue = gap * 0.6 + rand() * 0.4
		const growth = (0.60 + rand() * 0.80) * (0.68 + patch * 0.57)
		// Interpolate across cell boundaries so a sheltered margin does
		// not turn into a rectangular lawn on a long curving beach.
		inlet ??= [
			localWater(terrain, bx, bz, sea), localWater(terrain, bx + CELL_SIZE, bz, sea),
			localWater(terrain, bx, bz + CELL_SIZE, sea), localWater(terrain, bx + CELL_SIZE, bz + CELL_SIZE, sea),
		]
		const u = (x - bx) / CELL_SIZE, v = (z - bz) / CELL_SIZE
		const cover = (1 - v) * ((1 - u) * inlet[0] + u * inlet[1]) + v * ((1 - u) * inlet[2] + u * inlet[3])
		if (roll > cover * wet * bank * (0.10 + patch * 1.8) * rooted) continue
		const size = 1.39 * growth
		const shade = 1.00 - 0.11 * canopy + 0.14 * wet
		plant(site, size, hue, shade, rand)
		const satellites = Math.floor(rand() * 6)
		for (let k = 0; k < satellites; k++) {
			const a = rand() * TAU
			const r = (0.48 + rand() * 1.17) * size
			const sprout = surfaceAt(terrain, x + r * Math.sin(a), z + r * Math.cos(a), step)
			if (sprout.y - sea < -0.23 || Math.abs(sprout.y - site.y) > r * 0.59) continue
			plant(sprout, size * (0.45 + rand() * 0.46), hue, shade, rand)
		}
	}
	return { items, tall, box, reach, detailed: true }
}
