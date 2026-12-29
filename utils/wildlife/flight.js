import { DETAIL_ROOT_SIZE, ROOT_SLOT_SIZE } from '../../config/renderer.js'
import { createSeededRandom, hashCoords } from '../seededRandom.js'
import { smoothstep } from '../math.js'

// One potential territory per 512 m square. A route stays within 150 m of
// its centre. The outer two rows can stream in before any hawk is visible.
const CELL = DETAIL_ROOT_SIZE
export const REACH = 150
const RINGS = 2
export const CAPACITY = (2 * RINGS + 1) ** 2
export const RANGE = 665
const TAU = 2 * Math.PI

// Tier zero is independent of the observer. Read the whole footprint once:
// a hawk clears ridges on its route without tracking each gully below it.
function habitat(tile, x, z, water, scale) {
	const { pixels, sampleOrigin, sampleSize } = tile
	const step = sampleSize / ROOT_SLOT_SIZE
	const cx = (x - sampleOrigin[0]) / step - 0.5
	const cz = (z - sampleOrigin[1]) / step - 0.5
	const radius = REACH / step + Math.SQRT2
	let high = water, low = Infinity, land = 0, trees = 0, total = 0
	let dx = 0, dz = 0
	// The jitter margins keep the flight envelope inside this root. Clamp
	// just the extra filtering margin when a coarser root is configured.
	for (let j = Math.max(0, Math.ceil(cz - radius)); j <= Math.min(ROOT_SLOT_SIZE - 1, cz + radius); ++j) {
		for (let i = Math.max(0, Math.ceil(cx - radius)); i <= Math.min(ROOT_SLOT_SIZE - 1, cx + radius); ++i) {
			if ((i - cx) ** 2 + (j - cz) ** 2 > radius ** 2) continue
			const k = 4 * (j * ROOT_SLOT_SIZE + i)
			const h = pixels[k]
			++total
			if (h <= water) continue
			++land
			high = Math.max(high, h)
			low = Math.min(low, h)
			trees += smoothstep(0.54, 0.85, pixels[k + 3])
			dx += (i - cx) * (h - water)
			dz += (j - cz) * (h - water)
		}
	}
	if (land < total * 0.24) return null
	const open = 1 - trees / land
	const relief = smoothstep(15, 92, (high - low) * scale)
	const timberline = 1 - smoothstep(450, 870, (high - water) * scale)
	const foothills = 0.06 + 0.21 * open + 0.13 * relief + 0.29 * open * (1 - open)
	const chance = foothills * timberline * smoothstep(0.24, 0.70, land / total)
	return { high: high * scale, open, relief, slope: Math.atan2(dz, dx), chance }
}

// Cornell Lab's Red-tailed Hawk account gives a spread of 1.14–1.33 m.
// https://www.allaboutbirds.org/guide/Red-tailed_Hawk/id
// Favour open hunting grounds, woodland margins and uplift along escarpments.
// undefined = pending terrain, null = surveyed and unoccupied.
export function territory(gx, gz, terrain, seed) {
	const rand = createSeededRandom(hashCoords(gx, gz, seed + 143))
	const odds = rand()
	if (odds > 0.44) return null
	const x = (gx + 0.32 + 0.36 * rand()) * CELL
	const z = (gz + 0.32 + 0.36 * rand()) * CELL
	const tile = terrain.getEntryForWorld(x, z, CELL + 1)
	if (!tile?.pixels || tile.paramsVersion !== terrain.paramsVersion) return undefined
	const site = habitat(tile, x, z, terrain.waterHeight, terrain.terrainHeightScale)
	if (!site || odds >= site.chance) return null

	const ridge = rand() < 0.12 + site.relief * 0.67
	const axis = ridge ? site.slope + Math.PI / 2 + 0.63 * (rand() - 0.5) : TAU * rand()
	const major = ridge ? 88 + 12 * rand() : 48 + 29 * rand()
	const minor = major * (ridge ? 0.49 + 0.15 * rand() : 0.78 + 0.21 * rand())
	const speed = 10.6 + 3.7 * rand()
	const direction = rand() < 0.5 ? -1 : 1
	return {
		x, z, gx, gz, ridge, cos: Math.cos(axis), sin: Math.sin(axis), major, minor,
		omega: direction * 2 * speed / (major + minor), phase: TAU * rand(),
		floor: site.high + (site.open > 0.93 ? 33 : 52) + 57 * rand(),
		lift: (ridge ? 9 : 26) + 18 * rand(),
		drift: 0.027 + 0.020 * rand(), offset: TAU * rand(),
		span: 1.14 + 0.19 * rand(), tint: rand(),
		beat: 2.82 + 0.62 * rand(), rest: 11 + 30 * rand(),
	}
}

// Discover neighbouring territories only when crossing a cell boundary or
// receiving a missing height tile. Keep occupied and empty entries alike.
export function createTerritories() {
	let left, top, version, seed, scale, water, pending, revision
	const cells = new Map()
	const routes = []
	return (eye, terrain, worldSeed) => {
		const x = Math.floor(eye.x / CELL) - RINGS
		const z = Math.floor(eye.z / CELL) - RINGS
		if (version !== terrain.paramsVersion || seed !== worldSeed ||
			scale !== terrain.terrainHeightScale || water !== terrain.waterHeight) {
			seed = worldSeed
			version = terrain.paramsVersion
			scale = terrain.terrainHeightScale
			water = terrain.waterHeight
			cells.clear()
		} else if (left === x && top === z && (!pending || revision === terrain.computeVersion)) return routes
		left = x
		top = z
		revision = terrain.computeVersion
		pending = false
		routes.length = 0
		for (const [key, cell] of cells) {
			if (cell.x < x || cell.x > x + 2 * RINGS || cell.z < z || cell.z > z + 2 * RINGS) cells.delete(key)
		}
		for (let j = z; j <= z + 2 * RINGS; ++j) {
			for (let i = x; i <= x + 2 * RINGS; ++i) {
				const key = i + ',' + j
				if (!cells.has(key)) {
					const route = territory(i, j, terrain, seed)
					if (route === undefined) {
						pending = true
						continue
					}
					cells.set(key, { x: i, z: j, route })
				}
				const route = cells.get(key).route
				if (route) routes.push(route)
			}
		}
		return routes
	}
}

// The centre of a thermal moves as the bird climbs. Ridge passes have
// longer glides and shorter turns along the contour. Compensate angular
// velocity at the narrow ends to keep flight speed roughly constant.
export function flightPosition(out, r, t) {
	const u = r.phase + t * r.omega
	const v = r.offset + t * r.drift
	const a = u + (r.major - r.minor) / (2 * (r.major + r.minor)) * Math.sin(2 * u)
	const size = 1 + 0.085 * Math.sin(1.67 * v)
	const along = size * r.major * Math.cos(a) + 27 * Math.cos(v)
	const across = size * r.minor * Math.sin(a) + 17 * Math.sin(1.34 * v)
	out.x = r.x + r.cos * along - r.sin * across
	out.z = r.z + r.sin * along + r.cos * across
	out.y = r.floor + r.lift * (0.5 + 0.5 * Math.sin(v)) + 2.2 * Math.sin(1.37 * u + r.offset)
	return out
}

const before = {}, after = {}
const STEP = 0.24

// The supplied bird looks along local +Z. Resolve heading into the wind,
// then tilt the lift vector toward the centre of curvature (tan φ = a/g).
export function flightPose(out, r, t, windX, windZ) {
	flightPosition(out, r, t)
	flightPosition(before, r, t - STEP)
	flightPosition(after, r, t + STEP)
	const vx = (after.x - before.x) / (2 * STEP) - windX
	const vz = (after.z - before.z) / (2 * STEP) - windZ
	const vy = (after.y - before.y) / (2 * STEP)
	const ax = (before.x + after.x - 2 * out.x) / (STEP * STEP)
	const az = (before.z + after.z - 2 * out.z) / (STEP * STEP)
	const speed = Math.sqrt(vx * vx + vz * vz)
	out.yaw = Math.atan2(vx, vz)
	out.pitch = -Math.atan2(vy, speed) - 0.028
	out.bank = Math.atan2(vx * az - vz * ax, speed * 9.81)

	// Rest in a shallow dihedral between brief bouts of two to five beats.
	// The authored clip contains eight beats in 2.5 s. Leave the wrists
	// trailing the shoulders through recovery and fan the tail in a turn.
	const clock = (t + 13 * r.phase) / r.rest
	const cycle = Math.floor(clock)
	const beat = (clock - cycle) * r.rest * r.beat
	const count = 2 + Math.floor(1.99 + 1.97 * Math.sin(2.39 * cycle + r.offset))
	const effort = smoothstep(0, 0.38, beat) * (1 - smoothstep(count - 0.42, count, beat))
	const phase = TAU * beat
	out.shoulder = 0.076 + 0.021 * Math.sin(3.1 * t + r.phase) + effort * 0.75 * Math.sin(phase)
	out.wrist = -0.036 + effort * (0.52 * Math.sin(phase - 0.93) - 0.21)
	out.fan = 0.87 + 0.62 * Math.abs(out.bank) - 0.16 * effort
	return out
}

export function soaringWeather(sunY, rain, wind) {
	return smoothstep(0.01, 0.17, sunY) * (1 - smoothstep(0.06, 0.50, rain)) * (1 - smoothstep(8, 17, wind))
}
