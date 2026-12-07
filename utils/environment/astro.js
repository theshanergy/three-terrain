/**
 * Sun and moon positions for real-world lighting (exact port of offroadearth src/lib/astro.ts).
 * Low-precision ephemerides from the Astronomical Almanac (sun ≈0.01°, moon ≈0.3°).
 * Directions are returned in world space (+X east, +Z south, +Y up).
 */

const DEG = Math.PI / 180
const DAY_MS = 86_400_000
const J2000_MS = Date.UTC(2000, 0, 1, 12)

const toDays = (ms) => (ms - J2000_MS) / DAY_MS

function gmst(d) {
	return (280.46061837 + 360.98564736629 * d) * DEG
}

const obliquity = (d) => (23.4393 - 3.563e-7 * d) * DEG

function eclipticToEquatorial(lonEcl, latEcl, d) {
	const e = obliquity(d)
	const sinLon = Math.sin(lonEcl)
	return {
		ra: Math.atan2(sinLon * Math.cos(e) - Math.tan(latEcl) * Math.sin(e), Math.cos(lonEcl)),
		dec: Math.asin(Math.sin(latEcl) * Math.cos(e) + Math.cos(latEcl) * Math.sin(e) * sinLon),
	}
}

function sunEclipticLon(d) {
	const g = (357.528 + 0.9856003 * d) * DEG
	const L = (280.46 + 0.9856474 * d) * DEG
	return L + (1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG
}

function altAz(eq, d, lat, lon) {
	const H = gmst(d) + lon * DEG - eq.ra
	const phi = lat * DEG
	const sinAlt = Math.sin(phi) * Math.sin(eq.dec) + Math.cos(phi) * Math.cos(eq.dec) * Math.cos(H)
	const alt = Math.asin(Math.min(1, Math.max(-1, sinAlt)))
	const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(eq.dec) * Math.cos(phi))
	return { alt, az }
}

function toWorldDirection(alt, az) {
	const cosAlt = Math.cos(alt)
	return [-Math.sin(az) * cosAlt, Math.sin(alt), Math.cos(az) * cosAlt]
}

export function sunAltitude(ms, lat, lon) {
	const d = toDays(ms)
	return altAz(eclipticToEquatorial(sunEclipticLon(d), 0, d), d, lat, lon).alt
}

export function sunDirection(ms, lat, lon) {
	const d = toDays(ms)
	const { alt, az } = altAz(eclipticToEquatorial(sunEclipticLon(d), 0, d), d, lat, lon)
	return toWorldDirection(alt, az)
}

export function moonState(ms, lat, lon) {
	const d = toDays(ms)
	const T = d / 36525
	const s = (x) => Math.sin(x * DEG)
	const lonEcl =
		(218.32 +
			481267.881 * T +
			6.29 * s(135.0 + 477198.87 * T) -
			1.27 * s(259.3 - 413335.36 * T) +
			0.66 * s(235.7 + 890534.22 * T) +
			0.21 * s(269.9 + 954397.74 * T) -
			0.19 * s(357.5 + 35999.05 * T) -
			0.11 * s(186.5 + 966404.03 * T)) *
		DEG
	const latEcl =
		(5.13 * s(93.3 + 483202.02 * T) +
			0.28 * s(228.2 + 960400.89 * T) -
			0.28 * s(318.3 + 6003.15 * T) -
			0.17 * s(217.6 - 407332.21 * T)) *
		DEG
	const { alt, az } = altAz(eclipticToEquatorial(lonEcl, latEcl, d), d, lat, lon)
	const elongation = lonEcl - sunEclipticLon(d)
	return {
		direction: toWorldDirection(alt, az),
		illumination: (1 - Math.cos(elongation)) / 2,
	}
}

const RISE_SET_ALT = -0.833 * DEG

export const localTimeOffsetMs = (lon) => (lon / 15) * 3_600_000

export function startOfLocalDay(ms, lon) {
	const offset = localTimeOffsetMs(lon)
	return Math.floor((ms + offset) / DAY_MS) * DAY_MS - offset
}

function bisectCrossing(lo, hi, rising, lat, lon) {
	for (let i = 0; i < 20; i++) {
		const mid = (lo + hi) / 2
		const above = sunAltitude(mid, lat, lon) > RISE_SET_ALT
		if (above === rising) hi = mid
		else lo = mid
	}
	return (lo + hi) / 2
}

export function solarDay(ms, lat, lon) {
	const start = startOfLocalDay(ms, lon)
	const STEP = DAY_MS / 144
	let sunrise = null
	let sunset = null
	let bestAlt = -Infinity
	let bestT = start + DAY_MS / 2
	let prevAbove = sunAltitude(start, lat, lon) > RISE_SET_ALT
	for (let i = 1; i <= 144; i++) {
		const t = start + i * STEP
		const alt = sunAltitude(t, lat, lon)
		if (alt > bestAlt) {
			bestAlt = alt
			bestT = t
		}
		const above = alt > RISE_SET_ALT
		if (above !== prevAbove) {
			const crossing = bisectCrossing(t - STEP, t, above, lat, lon)
			if (above) sunrise ??= crossing
			else sunset = crossing
			prevAbove = above
		}
	}
	let noon = bestT
	for (let span = STEP; span > 30_000; span /= 2) {
		const early = sunAltitude(noon - span / 2, lat, lon)
		const late = sunAltitude(noon + span / 2, lat, lon)
		noon += late > early ? span / 4 : -span / 4
	}
	return { sunrise, solarNoon: noon, sunset }
}

export function sunElevationTime(ms, lat, lon, elevation, side) {
	const noon = solarDay(ms, lat, lon).solarNoon
	const nadir = noon + (side === 'rising' ? -DAY_MS / 2 : DAY_MS / 2)
	if (sunAltitude(noon, lat, lon) < elevation || sunAltitude(nadir, lat, lon) > elevation) return null
	let low = nadir
	let high = noon
	for (let i = 0; i < 30; i++) {
		const mid = (low + high) / 2
		if (sunAltitude(mid, lat, lon) > elevation) high = mid
		else low = mid
	}
	return (low + high) / 2
}
