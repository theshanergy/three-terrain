import { Box3, Vector3 } from 'three'
import { smoothstep } from '../math.js'
import { createSeededRandom, hashCoords } from '../seededRandom.js'
import { sampleMoisture } from '../terrain/climate.js'
import { basinAt } from '../terrain/basins.js'
import { DETAIL_ROOT_SIZE } from '../../config/renderer.js'

export const CELL_SIZE = 32
export const MAX_RANGE = 144
const GRAVEL_RANGE = 24
const CHIP_RANGE = 45
const STONE_RANGE = 88
// Above about 38 degrees the bank is exposed bedrock. Scattered blocks
// protruding from an otherwise bare wall can look suspended in mid-air.
const MAX_SLOPE = 0.79
const TAU = Math.PI * 2
// IDs in the offline atlas. Exposed rock favours chipped profiles over
// blocky ledges. Wrack combines pale, salt-stripped wood with darker bark.
const SHELVES = [0, 1, 2, 3, 5, 6, 9, 11, 12]
const TRUNK = 13, BRANCH = 14, LOG = 17, BLEACHED = 18
const across = new Vector3(), up = new Vector3(), along = new Vector3()

// Ground cells fit inside a single tier-zero root. Its basin boundary
// stays at least one sample inside that root, beyond the scatter radius.
export function waterForCell(terrain, state, x, z) {
	const root = terrain.getEntryForWorld?.(x, z, DETAIL_ROOT_SIZE + 1)
	const sea = state.waterHeight * state.terrainHeightScale
	if (!root?.basins?.length) return () => sea
	return (x, z) => (basinAt(root.basins, x, z)?.level ?? state.waterHeight) * state.terrainHeightScale
}

// Keep progressively smaller candidate lists in the original order. Beyond
// each cutoff we can skip every smaller size without a per-object test.
export function candidatesAt(cell, nearest) {
	if (nearest > STONE_RANGE) return cell.outcrops
	if (nearest > CHIP_RANGE) return cell.stones
	if (nearest > GRAVEL_RANGE) return cell.chips
	return cell.items
}

// Query the same NW-SE diagonal and vertex spacing as the near terrain mesh.
// Reading the continuous heightfield directly can leave small chips hovering
// over convex ground, even when the height atlas is at maximum resolution.
export function surfaceAt(terrain, x, z, step) {
	let x0 = Math.floor(x / step) * step
	let z0 = Math.floor(z / step) * step
	if (x - x0 + z - z0 > step) {
		x0 += step
		z0 += step
		step = -step
	}
	const h = terrain.getHeight(x0, z0)
	const dx = (terrain.getHeight(x0 + step, z0) - h) / step
	const dz = (terrain.getHeight(x0, z0 + step) - h) / step
	return { x, z, y: h + (x - x0) * dx + (z - z0) * dz, dx, dz }
}

function writeTransform(matrix, site, length, height, width, bury, angle, pose, thickness) {
	const { x, y, z, dx, dz } = site
	const c = Math.cos(angle), s = Math.sin(angle)
	up.set(-dx, 1, -dz).normalize()
	along.set(c, c * dx + s * dz, s).normalize()
	across.crossVectors(along, up)
	if (!pose) {
		// Slightly tip the stone about its embedded centre. This breaks up
		// level shelves without lifting a corner off the supporting plane.
		along.applyAxisAngle(across, (thickness - 1.02) * 0.74)
		up.crossVectors(across, along).applyAxisAngle(along, Math.sin(angle * 7) * 0.18)
		across.crossVectors(along, up)
	}
	let ox = x - up.x * height * bury
	let oy = y - up.y * height * bury
	let oz = z - up.z * height * bury
	if (pose) {
		const pitch = -Math.atan(pose.m * thickness)
		const drop = pose.b * length * thickness * Math.cos(pitch)
		ox -= drop * up.x
		oy -= drop * up.y
		oz -= drop * up.z
		along.applyAxisAngle(across, pitch)
		up.crossVectors(across, along).applyAxisAngle(along, pose.angle)
		across.crossVectors(along, up)
		ox -= up.x * height * 0.5
		oy -= up.y * height * 0.5
		oz -= up.z * height * 0.5
	}
	along.multiplyScalar(length).toArray(matrix, 0)
	up.multiplyScalar(height).toArray(matrix, 4)
	across.multiplyScalar(width).toArray(matrix, 8)
	matrix[12] = ox
	matrix[13] = oy
	matrix[14] = oz
	matrix[15] = 1
}

// A long trunk or ledge can bridge several triangles. Check the ground
// beneath its two ends, limiting the correction so a single gully cannot
// bury the entire outcrop or make a log plunge into a cliff.
function settleEnds(matrix, site, sample, height, wood) {
	const { x, y, z, dx, dz } = site
	const reach = wood ? 0.39 : 0.29
	const ox = matrix[0] * reach, oz = matrix[2] * reach
	const rise = dx * ox + dz * oz
	const left = sample(x - ox, z - oz).y - (y - rise)
	const right = sample(x + ox, z + oz).y - (y + rise)
	const shift = wood ? (left + right) * 0.5 : Math.min(left, right)
	matrix[13] += Math.max(-height * 0.19, Math.min(0, shift))
	if (wood) matrix[1] += Math.max(-height, Math.min(height, (right - left) / (reach * 2)))
}

// A cell owns its outcrop centres, never the limits of the resulting fans.
// Independent, seeded cells regenerate exactly after a teleport or cache eviction.
export function buildCell(ix, iz, terrain, state, profiles, noise, recycle = [], detailed = true) {
	const baseX = ix * CELL_SIZE, baseZ = iz * CELL_SIZE
	const moisture = sampleMoisture(baseX + CELL_SIZE / 2, baseZ + CELL_SIZE / 2, state)
	const dry = 1 - smoothstep(-0.30, -0.015, moisture)
	const water = waterForCell(terrain, state, baseX + CELL_SIZE * 0.5, baseZ + CELL_SIZE * 0.5)
	const step = state.minTileSize / state.tileResolution
	const rng = createSeededRandom(hashCoords(ix, iz, state.worldSeed ^ 742169))
	const items = []
	const chips = [], stones = [], outcrops = []
	const box = new Box3()
	let reach = 0
	const sample = (x, z) => surfaceAt(terrain, x, z, step)

	function place(site, id, length, angle, cover, brightness) {
		const { x, y, z, dx, dz } = site
		const profile = profiles[id]
		const wood = profile.far === null
		const pose = wood ? profile.poses[Math.floor(rng() * profile.poses.length)] : null
		const thickness = wood ? Math.min(4.7 / length, 0.62 + rng() * 0.58) : 0.77 + rng() * 0.55
		const height = Math.min(3.1, profile.height * length * thickness)
		const width = profile.width * length * (wood ? thickness : 0.79 + rng() * 0.37)
		const grade = dx * dx + dz * dz
		const deep = Math.max(0, cover) * 0.24 + smoothstep(0.09, 0.95, grade) * 0.19
		const bury = wood ? 0.1 + rng() * 0.11 : Math.min(0.78, 0.24 + rng() * 0.19 + deep)
		const range = wood ? Math.min(95, 10 + length * 11) : Math.min(MAX_RANGE, 10 + length * 43)
		// Steep walls expose the bedrock itself. Loose fragments settle
		// near the foot instead of clinging to those faces.
		if (y + height * (1 - bury) < water(x, z) - 0.15 || grade > MAX_SLOPE * MAX_SLOPE) return
		const item = recycle.pop() ?? { matrix: new Float32Array(16) }
		writeTransform(item.matrix, site, length, height, width, bury, angle, pose, thickness)
		if (length > 1.3 && (wood || grade > 0.13)) settleEnds(item.matrix, site, sample, height, wood)
		item.x = x
		item.y = y
		item.z = z
		item.dx = dx
		item.dz = dz
		item.length = length
		item.width = width
		item.height = height
		item.profile = profile
		item.dry = dry
		item.cover = cover
		item.bury = bury
		item.angle = angle
		item.gain = brightness * (wood ? -1 : 1)
		item.range = range
		items.push(item)
		if (range > GRAVEL_RANGE) chips.push(item)
		if (range > CHIP_RANGE) stones.push(item)
		if (range > STONE_RANGE) outcrops.push(item)
		const margin = length + 3
		box.min.x = Math.min(box.min.x, x - margin)
		box.max.x = Math.max(box.max.x, x + margin)
		box.min.z = Math.min(box.min.z, z - margin)
		box.max.z = Math.max(box.max.z, z + margin)
		box.min.y = Math.min(box.min.y, y)
		box.max.y = Math.max(box.max.y, y)
		reach = Math.max(reach, range)
	}

	// Bias fragments toward the parent lithology. Water rounds the shore
	// stones, while exposed desert benches favour layered, rust-coloured slabs.
	function rock(coast) {
		if (rng() < coast * 0.48) return 7 + Math.floor(rng() * 2)
		if (rng() < dry * 0.92) return 8 + Math.floor(rng() * 4)
		return Math.floor(rng() * 9)
	}

	for (let i = 0; i < 18; i++) {
		const x = baseX + rng() * CELL_SIZE
		const z = baseZ + rng() * CELL_SIZE
		const site = sample(x, z)
		const elevation = site.y - water(x, z)
		if (elevation < -2.1) continue
		const slope = Math.sqrt(site.dx * site.dx + site.dz * site.dz)
		if (slope > MAX_SLOPE) continue
		const coast = 1 - smoothstep(2.2, 9.5, elevation)
		const canopy = smoothstep(0.50, 0.92, terrain.sampleChannel(x, z, 3))
		const grass = terrain.sampleChannel(x, z, 2)
		const erosion = terrain.sampleChannel(x, z, 1)
		const patch = noise(x / 237, z / 237)
		const band = noise(x / 937 + 0.42, z / 937 + 0.71)
		const outcrop = smoothstep(0.35, 0.63, 0.64 * patch + 0.36 * band)
		const geology = coast > 0 ? noise(x / 1483 + 0.32, z / 1483 + 0.17) : 0
		const shoal = coast * smoothstep(0.38, 0.63, 0.75 * geology + 0.25 * patch)
		const fall = Math.atan2(-site.dz, -site.dx)
		const contour = fall + Math.PI * 0.5
		const snow = smoothstep(state.grassHeight + 0.01, state.grassHeight + 0.08,
			site.y / state.terrainHeightScale + (band - 0.5) * 0.04) * (1 - dry * 0.95)
		const moss = (1 - dry) * (0.13 * grass + 0.84 * canopy) * (0.58 + 0.5 * patch)
		const cover = snow > 0 ? snow : -moss

		// Storm wrack collects just above high water, broadly parallel to the
		// shore. Inside the woods fallen limbs follow the local slope instead.
		if (i % 3 === 0 && elevation > 0.25 && slope < 0.42 && snow < 0.12) {
			const strand = (1 - smoothstep(0.6, 2.8, Math.abs(elevation - 0.65 - patch * 3.1))) * (1 - dry)
			if (rng() < (strand * 0.49 + canopy * 0.24) * (0.55 + outcrop)) {
				const angle = strand > 0.05 ? contour + (rng() - 0.5) * 2.15 : fall + rng() * 2.1
				const pick = rng()
				const id = pick < 0.26 ? TRUNK : pick < 0.50 ? LOG : pick < 0.65 && strand > 0.25
					? BLEACHED : BRANCH + Math.floor(rng() * 3)
				const length = id === TRUNK || id === LOG ? 2.45 + 5.9 * rng() : id === BLEACHED
					? 1.85 + 3.65 * rng() : 0.57 + 2.10 * rng()
				const bleach = (1.0 + strand * 1.2) * (0.86 + rng() * 0.58)
				const brightness = id === BLEACHED ? 0.85 : bleach * (id === LOG ? 1.67 : 1.0)
				place(site, id, length, angle + (rng() < 0.5 ? Math.PI : 0), cover, brightness)
				const branches = Math.floor(length * rng() * 0.9)
				for (let b = 0; b < branches; b++) {
					const along = length * (rng() - 0.5)
					const side = (rng() - 0.5) * 3.3
					const drift = sample(x + Math.cos(angle) * along - Math.sin(angle) * side,
						z + Math.sin(angle) * along + Math.cos(angle) * side)
					place(drift, BRANCH + Math.floor(rng() * 3), 0.45 + 1.32 * rng(), angle + rng() * TAU, cover, bleach * 0.86)
				}
			}
		}

		const steep = smoothstep(0.12, 0.50, slope)
		const ledge = smoothstep(0.55, 0.82, slope)
		const talus = steep * (1 - smoothstep(0.60, 0.83, slope)) * (1.18 - erosion * 0.44)
		const bare = (1 - grass) * (1 - dry * (1 - steep)) * (1 - snow)
		const boulders = i < 9
		const exposure = (0.032 + canopy * 0.19 + grass * 0.13 + coast * 0.16 + shoal * 0.38
			+ talus * 0.90 + bare * 0.19 + ledge * 0.76) * (0.22 + 1.25 * outcrop)
		const loose = (0.02 + 0.51 * bare + coast * 0.28 + shoal * 0.86 + talus * 0.85
			+ canopy * 0.09) * (0.18 + outcrop) * (1 - ledge)
		// Jointed headlands form groups of exposed shelves reaching below
		// the waterline. Break the margins into angular slabs and cobbles.
		const reef = boulders && rng() < shoal * (1 - smoothstep(1.1, 4.2, elevation)) * 0.26
		const retention = (1 - snow * (0.78 - steep * 0.36)) * (1 - smoothstep(0.62, MAX_SLOPE, slope))
		if (!reef && rng() > (boulders ? exposure : loose) * retention) continue

		const parent = reef ? SHELVES[Math.floor(rng() * SHELVES.length)] : rock(coast)
		const tone = (0.83 + rng() * 0.39) * (1 - ledge * 0.33)
		const size = reef ? 3.3 + 5.0 * rng()
			: boulders ? 0.82 + ledge + (2.2 + steep * 1.28 + grass + shoal) * rng() ** 1.52 : 0.18 + 0.45 * rng()
		const angle = reef ? band * TAU + rng() * 0.45 : slope > 0.08 ? contour + (rng() - 0.5) * 1.48 : TAU * rng()
		place(site, parent, size, angle, cover, tone)
		if (reef) {
			const slabs = Math.floor(2 + 3 * rng())
			for (let j = 0; j < slabs; j++) {
				const arc = angle + (j % 2 ? Math.PI : 0) + rng() * 1.65 - 0.82
				const radius = size * (0.32 + 0.47 * rng())
				const slab = sample(x + Math.cos(arc) * radius, z + Math.sin(arc) * radius)
				const id = SHELVES[Math.floor(rng() * SHELVES.length)]
				place(slab, id, size * (0.26 + rng() * 0.58), angle + rng() * 0.6, cover, tone)
			}
		}

		const mass = Math.max(shoal, talus, ledge * 0.4)
		const count = reef ? 16 : boulders ? Math.floor(3 + rng() * (5 + mass * 10)) : Math.floor(6 + rng() * 11)
		for (let j = 0; j < count; j++) {
			const phi = slope > 0.13 ? fall + (rng() - 0.5) * 3.75 : TAU * rng()
			const radius = size * (0.36 + rng() * (reef ? 0.86 : boulders ? 1.28 : 4.2))
			const chip = sample(x + Math.cos(phi) * radius, z + Math.sin(phi) * radius)
			const scale = reef ? 0.05 + 0.20 * rng() ** 2 : (0.14 + 0.72 * rng() ** 1.45) / (1 + radius * 0.12)
			const id = rng() < 0.33 ? parent : rock(coast)
			place(chip, id, Math.max(0.065, size * scale), angle + rng() * TAU, cover, tone * (0.85 + 0.30 * rng()))
		}
	}

	// Close to the viewer, accumulate a second generation of fragments
	// around existing stones. Running this last keeps the main formations
	// identical whether the cell was first seen on foot or in flight.
	if (detailed) {
		const parents = items.length
		let remaining = 128
		for (let i = 0; i < parents && remaining > 0; i++) {
			const { x, y, z, length, cover, dx, dz, gain } = items[i]
			const sea = water(x, z)
			if (gain < 0 || length < 0.60 || cover > 0.35 || y < sea - 0.2) continue
			if (x < baseX || x >= baseX + CELL_SIZE || z < baseZ || z >= baseZ + CELL_SIZE) continue
			const coast = 1 - smoothstep(2.2, 9.5, y - sea)
			const talus = smoothstep(0.02, 0.16, dx * dx + dz * dz)
			if (rng() > Math.max(coast * 0.75, talus * 0.43, dry * 0.18)) continue
			const angle = talus > 0.3 ? Math.atan2(-dz, -dx) + rng() * 2 - 1 : TAU * rng()
			const radius = length * (0.40 + 0.28 * rng())
			const cx = x + Math.cos(angle) * radius, cz = z + Math.sin(angle) * radius
			const count = Math.min(remaining, Math.floor(6 + rng() * 13))
			remaining -= count
			for (let j = 0; j < count; j++) {
				const phi = TAU * rng(), distance = 1.7 * rng() ** 1.5
				const gravel = sample(cx + distance * Math.cos(phi), cz + distance * Math.sin(phi))
				place(gravel, rock(coast), 0.055 + rng() ** 1.7 * 0.23, phi, cover, gain * (0.74 + rng() * 0.5))
			}
		}
	}
	box.min.y -= 6
	box.max.y += 6
	return { box, items, chips, stones, outcrops, reach, detailed }
}
