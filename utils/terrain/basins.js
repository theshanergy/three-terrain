import { ROOT_APRON_TEXELS, ROOT_SLOT_SIZE } from '../../config/renderer.js'
import { TERRAIN_DEFAULTS } from '../../config/terrain.js'
import { sampleMoisture } from './climate.js'

// A tier-zero root has 126 shared terrain samples and a one-texel apron.
// Pool 2×2 minima for discovery. Every escape path on the original grid
// survives this reduction, including a single diagonal break in a ridge.
const W = ROOT_SLOT_SIZE
const FIRST = ROOT_APRON_TEXELS
const LAST = W - FIRST - 1
const BLOCKS = (LAST - FIRST + 1) / 2
const STRIDE = BLOCKS + 2
const COUNT = STRIDE * STRIDE
const NEIGHBORS = [-STRIDE - 1, -STRIDE, -STRIDE + 1, -1, 1, STRIDE - 1, STRIDE, STRIDE + 1]
const CORNERS = [0, 1, W, W + 1]

// Vertical distances below are in metres at the default scale. Store all
// elevations in normalized terrain units, so rescaling terrain also moves
// the water and never changes which basin was selected.
const UNIT = 1 / TERRAIN_DEFAULTS.terrainHeightScale
const BINS_PER_METRE = 2
const BIN = UNIT / BINS_PER_METRE
const MIN_SPILL = 65 * BINS_PER_METRE
const MAX_SPILL = 820 * BINS_PER_METRE
const LEVEL_OFFSETS = [2.75, 4.5, 7, 10.5, 14]
const MIN_AREA = 8000

// Scratch is private to the synchronous scan. Nothing returned to the
// terrain cache refers to these buffers or to a pooled readback.
const base = new Uint16Array(COUNT)
const perimeter = []
for (let z = 1; z <= BLOCKS; z++) {
	for (let x = 1; x <= BLOCKS; x++) {
		const i = z * STRIDE + x
		base[i] = (FIRST + 2 * (z - 1)) * W + FIRST + 2 * (x - 1)
		if (z === 1 || x === 1 || x === BLOCKS || z === BLOCKS) perimeter.push(i)
	}
}
const ground = new Int16Array(COUNT).fill(-1)
const heads = new Uint16Array(MAX_SPILL + 1)
const next = new Uint16Array(COUNT)
const spill = new Uint16Array(COUNT)
const saddle = new Uint16Array(COUNT)
const cells = new Uint16Array(COUNT)
const wet = new Uint16Array(W * W)

function enqueue(i, level) {
	next[i] = heads[level]
	heads[level] = i
	ground[i] = -1
}

// Priority-Flood from every edge (Barnes et al., 2014). The first visit
// gives the lowest escape elevation. Integer buckets bound the work to
// one visit per block plus a single sweep through the height range.
function flood(pixels, sea) {
	heads.fill(0)
	spill.fill(0)
	for (let z = 1; z <= BLOCKS; z++) {
		for (let i = z * STRIDE + 1; i <= z * STRIDE + BLOCKS; i++) {
			const p = 4 * base[i]
			const h = Math.min(pixels[p], pixels[p + 4], pixels[p + W * 4], pixels[p + W * 4 + 4])
			ground[i] = Math.max(0, Math.min(MAX_SPILL, Math.floor((h - sea) / BIN)))
		}
	}
	for (let k = 0; k < perimeter.length; k++) {
		const i = perimeter[k]
		enqueue(i, ground[i])
	}
	for (let level = 0; level < MAX_SPILL; level++) {
		while (heads[level]) {
			const i = heads[level]
			heads[level] = next[i]
			for (let d = 0; d < 8; d++) {
				const j = i + NEIGHBORS[d]
				const h = ground[j]
				if (h < 0) continue
				if (h < level && level >= MIN_SPILL) {
					spill[j] = level
					saddle[j] = spill[i] ? saddle[i] : i
				}
				enqueue(j, Math.max(level, h))
			}
		}
	}
}

function lowPoint(pixels, block) {
	let best = base[block]
	for (let c = 1; c < 4; c++) {
		const p = base[block] + CORNERS[c]
		if (pixels[p * 4] < pixels[best * 4]) best = p
	}
	return best
}

// At 16 m a narrow gully can thread between two dry samples. Allow the
// 4 m grid to cut farther down where the sampled bank bends upward.
// Be especially conservative at steep notches (over 16 m of curvature).
function guardedHeight(pixels, i, stride) {
	const h = pixels[i]
	const bowl = pixels[i - stride] + pixels[i + stride] - 2 * h
	return h - 0.42 * (Math.max(0, bowl) + Math.max(0, bowl - 16 * UNIT))
}

// Fit a dry rectangle around a connected depression. Within this window
// the water shader intersects the terrain to find the actual shoreline.
// Grow only the sides that touch a low bank. Reject boxes close to the
// root edge or containing an unrelated valley below the proposed level.
function dryBounds(pixels, level, guard, count, left, top, right, bottom) {
	const rim = level + guard
	for (let end = 0; end < 8; end++) {
		if (left < FIRST + 2 || right > LAST - 2 || top < FIRST + 2 || bottom > LAST - 2) break
		let n = Infinity, s = Infinity, w = Infinity, e = Infinity
		for (let x = left; x <= right; x++) {
			n = Math.min(n, guardedHeight(pixels, 4 * (top * W + x), 4))
			s = Math.min(s, guardedHeight(pixels, 4 * (bottom * W + x), 4))
		}
		for (let z = top; z <= bottom; z++) {
			w = Math.min(w, guardedHeight(pixels, 4 * (z * W + left), 4 * W))
			e = Math.min(e, guardedHeight(pixels, 4 * (z * W + right), 4 * W))
		}
		if (Math.min(n, s, w, e) >= rim) {
			let inside = 0
			for (let z = top + 1; z < bottom; z++) {
				for (let x = left + 1; x < right; x++) {
					if (pixels[4 * (z * W + x)] < level) inside++
				}
			}
			return inside === count ? { left, top, right, bottom } : null
		}
		if (n < rim) top--
		if (s < rim) bottom++
		if (w < rim) left--
		if (e < rim) right++
	}
	return null
}

function fit(entry, sea, settings, size, limit, outlet) {
	const { pixels, origin } = entry
	const step = entry.size / (LAST - FIRST)
	const worldX = x => origin[0] + (x - FIRST) * step
	const worldZ = z => origin[1] + (z - FIRST) * step
	let floor = Infinity, deepest = 0, total = 0
	for (let j = 0; j < size; j++) {
		const b = base[cells[j]]
		for (let c = 0; c < 4; c++) {
			const p = b + CORNERS[c]
			const h = pixels[4 * p]
			if (h < floor) {
				floor = h
				deepest = p
			}
			if (h < limit) wet[total++] = p
		}
	}
	if (floor < sea + 7 * UNIT || limit - floor < 8 * UNIT || total * step * step < MIN_AREA) return null
	const moisture = sampleMoisture(worldX(deepest % W), worldZ(Math.floor(deepest / W)), settings)
	if (moisture < -0.025) return null
	const guard = UNIT * Math.max(2.35, 2.35 * TERRAIN_DEFAULTS.terrainSize / settings.terrainSize)
	for (const offset of LEVEL_OFFSETS) {
		const level = limit - offset * UNIT
		if (level < sea + 60 * UNIT || level - floor < 5.5 * UNIT) break
		let left = W, right = 0, top = W, bottom = 0, sx = 0, sz = 0, count = 0
		for (let j = 0; j < total; j++) {
			const p = wet[j]
			if (pixels[4 * p] >= level) continue
			const x = p % W, z = Math.floor(p / W)
			left = Math.min(left, x)
			right = Math.max(right, x)
			top = Math.min(top, z)
			bottom = Math.max(bottom, z)
			sx += x
			sz += z
			count++
		}
		const area = count * step * step
		if (area < MIN_AREA || right - left < 3 || bottom - top < 3) break
		const box = dryBounds(pixels, level, guard, count, left - 1, top - 1, right + 1, bottom + 1)
		if (!box) continue

		// A centroid can fall on an island or the inside bend of a cove.
		// Pick a submerged sight line near it for the scenic tour.
		const cx = sx / count, cz = sz / count
		let aim = deepest, best = Infinity
		for (let j = 0; j < total; j++) {
			const p = wet[j]
			if (pixels[4 * p] > level - 2 * UNIT) continue
			const d = (p % W - cx) ** 2 + (Math.floor(p / W) - cz) ** 2
			if (d < best) {
				best = d
				aim = p
			}
		}
		const lip = lowPoint(pixels, outlet)
		let peak = entry.maxHeight
		if (peak === undefined) {
			// Match analyzeRootPixels when scanning a raw readback directly.
			peak = level
			for (let z = FIRST; z <= LAST; z++) {
				for (let x = FIRST; x <= LAST; x++) peak = Math.max(peak, pixels[4 * (z * W + x)])
			}
		}
		return {
			level, floor, area, moisture, relief: peak - level,
			spill: pixels[4 * lip],
			outletX: worldX(lip % W), outletZ: worldZ(Math.floor(lip / W)),
			x: worldX(aim % W), z: worldZ(Math.floor(aim / W)),
			minX: worldX(box.left), minZ: worldZ(box.top),
			maxX: worldX(box.right), maxZ: worldZ(box.bottom),
		}
	}
	return null
}

/** Select closed inland lakes from an immutable tier-zero readback.
 * Coordinates and area are in world metres and m². Elevations, including
 * the estimated outlet sill, are normalized like the terrain atlas. */
export function findBasins(entry, waterHeight, settings = TERRAIN_DEFAULTS) {
	if (entry.tier !== 0 || !entry.pixels || waterHeight <= 0 ||
		entry.maxHeight < waterHeight + MIN_SPILL * BIN || entry.minHeight >= waterHeight + MAX_SPILL * BIN) return []
	flood(entry.pixels, waterHeight)
	const found = []
	for (let i = 0; i < COUNT; i++) {
		if (!spill[i]) continue
		const limit = waterHeight + spill[i] * BIN
		const outlet = saddle[i]
		let size = 1
		cells[0] = i
		spill[i] = 0
		for (let j = 0; j < size; j++) {
			for (let d = 0; d < 8; d++) {
				const k = cells[j] + NEIGHBORS[d]
				if (!spill[k]) continue
				spill[k] = 0
				cells[size++] = k
			}
		}
		if (size < 6) continue
		const candidate = fit(entry, waterHeight, settings, size, limit, outlet)
		if (candidate) found.push(candidate)
	}
	found.sort((a, b) => b.area - a.area)
	const kept = []
	for (const b of found) {
		if (kept.some(a => b.minX <= a.maxX && b.maxX >= a.minX && b.minZ <= a.maxZ && b.maxZ >= a.minZ)) continue
		kept.push(b)
		if (kept.length === 2) break
	}
	return kept
}

/** Query the local water datum. A hit can be on the dry bank. */
export function basinAt(basins, x, z) {
	if (!basins) return null
	for (let i = 0; i < basins.length; i++) {
		const b = basins[i]
		if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return b
	}
	return null
}
