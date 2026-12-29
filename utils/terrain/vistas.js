import { getRootIdFromGrid } from './quadtree.js'
import { bloomWeight } from '../understory/meadow.js'

// Always use this same window of CPU-readable terrain. The detail grid and
// outer ring arrive independently and must not affect which way the camera faces.
export function vistaWindow(roots, size, x, z) {
	const gx = Math.round(x / size) - 2
	const gz = Math.round(z / size) - 2
	const entries = []
	for (let i = 0; i < 4; i++) {
		for (let j = 0; j < 4; j++) {
			const root = roots.get(getRootIdFromGrid(gx + i, gz + j))
			if (!root?.hasReadback || !root.pixels) return null
			entries.push(root)
		}
	}
	return { entries, x0: gx * size, z0: gz * size, size }
}

const rays = Array.from({ length: 24 }, (_, i) => {
	const yaw = i * Math.PI / 12
	return { dx: -Math.sin(yaw), dz: -Math.cos(yaw), yaw }
})

function separate(a, b) {
	return (a.x - b.x) ** 2 + (a.z - b.z) ** 2 >= 850 ** 2
}

// Water beyond a narrow headland can score well from above and be completely
// hidden at the shoreline. Look through the gap at the final camera height.
function openCove(site, at, scale) {
	const dx = -Math.sin(site.yaw), dz = -Math.cos(site.yaw)
	for (let d = 24; d < 310; d += 18) {
		const h = at(site.x + d * dx, site.z + d * dz)
		if (h * scale > site.y + d * 0.02) return false
	}
	return true
}

// Revisit a few promising meadow views at walking height. A ray that clears
// the terrain from above the canopy can run straight into a bank on foot.
function meadowWalk(sites, first, at, scale, water, halfWidth) {
	let best = null
	let checked = 0
	sites.sort((a, b) => b.score - a.score)
	for (const site of sites) {
		if (!separate(site, first)) continue
		const { x, z, yaw } = site
		const h = at(x, z)
		if ((h - water) * scale < 18 || at(x, z, 3) > 0.51) continue
		const dx = -Math.sin(yaw), dz = -Math.cos(yaw)
		const rise = (at(x + 32 * dx, z + 32 * dz) - h) * scale
		if (rise > 0.8 || rise < -3.5 || at(x + 32 * dx, z + 32 * dz, 3) > 0.54) continue
		if ((at(x + 82 * dx, z + 82 * dz) - h) * scale > 2.5) continue
		if (Math.abs(at(x + 12 * dz, z - 12 * dx) - h) * scale > 2 ||
			Math.abs(at(x - 12 * dz, z + 12 * dx) - h) * scale > 2) continue

		// Allow a grove along one edge. Leave an open path at the centre.
		const side = 68 * halfWidth
		const left = at(x + 94 * dx - side * dz, z + 94 * dz + side * dx, 3)
		const right = at(x + 94 * dx + side * dz, z + 94 * dz - side * dx, 3)
		const frame = Math.abs(Math.max(0.5, left) - Math.max(0.5, right))
		let blooms = 0
		for (const d of [6, 11, 16]) {
			for (let i = -1; i <= 1; i++) {
				const u = x + d * (dx + i * 0.43 * halfWidth * dz)
				const v = z + d * (dz - i * 0.43 * halfWidth * dx)
				if (at(u, v, 2) < 0.58 || at(u, v, 3) > 0.52) continue
				blooms += bloomWeight(u, v)
			}
		}
		const score = site.score * 0.4 + frame * 2 + blooms
		if (blooms > 0.7 && (!best || score > best.score)) {
			best = { x, z, y: h * scale + 1.72, yaw, pitch: -0.16 + rise / 32, score }
		}
		if (++checked === 32) break
	}
	return best
}

// Scout the same height, grass and tree suitability fields used for rendering.
// A clear foreground, side-lit trees and a distant ridge across a cove all
// contribute independently, so inland and drier seeds can also have a vista.
export function scoutVistas(window, sample, settings, sun, fov = 52, aspect = 16 / 9) {
	const { terrainHeightScale: scale, waterHeight: water, vegetationEnabled = true, vegetationDensity = 1 } = settings
	const { entries, size, x0, z0 } = window
	const at = (x, z, channel = 0) => {
		const i = Math.floor((x - x0) / size)
		const j = Math.floor((z - z0) / size)
		if (i < 0 || i >= 4 || j < 0 || j >= 4) return null
		return sample(entries[i * 4 + j], x, z, channel)
	}
	const sunLen = Math.hypot(sun.x, sun.z) || 1
	// Different subjects for successive stops. A few high-scoring places for
	// each are enough to avoid returning to the same ridge over and over.
	const stops = Array.from({ length: 7 }, () => [])
	const sites = new Float64Array(stops.length)
	const spacing = size / 8
	for (let ix = 0; ix < 32; ix++) {
		for (let iz = 0; iz < 32; iz++) {
			const x = x0 + (ix + 0.5) * spacing
			const z = z0 + (iz + 0.5) * spacing
			const h = at(x, z)
			const elev = (h - water) * scale
			if (elev < 2) continue
			const slope = Math.hypot(
				(at(x + 28, z) ?? h) - (at(x - 28, z) ?? h),
				(at(x, z + 28) ?? h) - (at(x, z - 28) ?? h),
			) * scale / 56
			if (slope > 0.6) continue
			const grass = at(x, z, 2)
			const trees = Math.max(0, at(x, z, 3) - 0.5)
			const altitude = 35 + Math.min(22, 0.05 * elev) + 26 * trees
			const y = h * scale + altitude
			const best = new Array(stops.length)
			for (const { dx, dz, yaw } of rays) {
				// A point in the core at 880 m guarantees that every closer
				// sample on this ray is also inside the core.
				const middle = at(x + 880 * dx, z + 880 * dz)
				if (middle === null || middle * scale > y + 70) continue
				const fore = at(x + 120 * dx, z + 120 * dz)
				if (fore * scale > y - 26) continue
				const near = at(x + 310 * dx, z + 310 * dz)
				if (near * scale > y - 8) continue
				if (at(x + 36 * dx, z + 36 * dz) * scale > y - 32) continue

				const grove = Math.max(0, at(x + 140 * dx, z + 140 * dz, 3) - 0.5)
				const opening = at(x + 290 * dx, z + 290 * dz, 2)
				const valley = Math.max(water, Math.min(middle, near))
				const left = at(x + 950 * dx - 540 * dz, z + 950 * dz + 540 * dx)
				const right = at(x + 950 * dx + 540 * dz, z + 950 * dz - 540 * dx)
				const ridge = Math.max(
					at(x + 1740 * dx, z + 1740 * dz) ?? valley,
					at(x + 2760 * dx, z + 2760 * dz) ?? valley,
					at(x + 3820 * dx, z + 3820 * dz) ?? valley,
				)
				const towardSun = (dx * sun.x + dz * sun.z) / sunLen
				const crossLight = 1 - Math.abs(towardSun - 0.25)
				const waterway = middle < water || near < water
				const coast = left !== null && right !== null && (left < water) !== (right < water)
				const relief = Math.min(1, Math.max(0, (ridge - valley) * scale / 790))
				const drop = Math.min(1, Math.max(0, (h - valley) * scale / 170))
				const framing = Math.min(1, Math.abs((left ?? middle) - (right ?? middle)) * scale / 180)
				const score = trees * 6 + grove * 9 + grass + opening +
					drop * 2 + crossLight * 2 + (waterway ? 3 : 0) + (coast ? 3 : 0) +
					relief * 6 + framing * 2
				const pitch = -0.15 - 0.105 * drop + 0.10 * relief
				const shore = Math.min(1, elev / 70)
				// Keep the first ridge legible through forward-scattered haze.
				// A later stop deliberately looks into the light.
				sites[0] = score - 5 * Math.max(0, towardSun - 0.52)
				sites[1] = coast && waterway ? 5 * (1 - shore) + framing + crossLight + relief : -Infinity
				sites[2] = elev > 220 ? Math.min(elev, 1050) / 220 + (h - valley) * scale / 280 + framing + crossLight : -Infinity
				sites[3] = grass > 0.5 && trees < 0.08 ? grass + opening + relief * 2 + crossLight - slope * 6 : -Infinity
				sites[4] = waterway ? drop * 3 + framing + crossLight + grove * 2 : -Infinity
				sites[5] = relief + 2 * towardSun + drop + grove * 3
				sites[6] = relief * 3 + framing + grove * 4 + 0.4 * crossLight
				for (let i = 0; i < sites.length; i++) {
					if (sites[i] <= (best[i]?.score ?? -Infinity)) continue
					const low = (i === 1 || i === 3) && trees === 0 && grove === 0 && fore <= h && near <= h + 0.003
					best[i] = { x, y: low ? h * scale + 8 : y, z, yaw, pitch: low ? -0.08 : pitch, score: sites[i] }
				}
			}
			for (let i = 0; i < best.length; i++) {
				if (best[i]) stops[i].push(best[i])
			}
		}
	}
	const halfFov = fov * Math.PI / 360
	const halfWidth = Math.tan(halfFov) * aspect
	const distinct = []
	let walk
	for (const list of stops) {
		let pick = null
		for (const site of list) {
			if (pick && pick.score >= site.score) continue
			if (list === stops[1] && !openCove(site, at, scale)) continue
			if (distinct.every(c => separate(site, c))) pick = site
		}
		if (!pick) continue
		distinct.push(pick)
		if (list === stops[0] && vegetationEnabled && vegetationDensity > 0) {
			walk = meadowWalk(stops[3], pick, at, scale, water, halfWidth)
			if (walk) distinct.push(walk)
		}
	}
	// Preserve the opening composition. On later stops, include the edges
	// of the viewport and measure height relative to forward camera depth.
	const headroom = Math.max(0.1, halfFov - 0.12)
	for (const spot of distinct) {
		const first = spot === distinct[0]
		const arc = first ? 0.448 : Math.atan(halfWidth) * 0.96
		const halfCount = first ? 4 : Math.max(1, Math.ceil(arc / 0.12))
		let top = -Infinity
		for (let i = -halfCount; i <= halfCount; i++) {
			const angle = i * (arc / halfCount)
			const dx = -Math.sin(spot.yaw + angle)
			const dz = -Math.cos(spot.yaw + angle)
			const forward = first ? 1 : Math.cos(angle)
			for (let d = 130; d <= 5200; d += 65) {
				const h = at(spot.x + dx * d, spot.z + dz * d)
				if (h === null) break
				top = Math.max(top, (h * scale - spot.y) / (d * forward))
			}
		}
		spot.pitch = Math.max(spot.pitch, Math.min(spot === walk ? -0.10 : 0.24, Math.atan(top) - headroom))
	}
	return distinct
}
