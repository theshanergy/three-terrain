import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
	DEFAULT_TIME_PRESET,
	DEFAULT_WEATHER,
	FOG,
	LIGHT_SCENE_DAY,
	TIME_PRESETS,
	WEATHER_MODES,
	WEATHER_PRESETS,
	WIND_MODES,
	WORLD_ORIGIN,
} from '../config/environment'
import {
	dynamicWeather,
	lightningAt,
	lightningCoordinate,
	sampleDynamicWeather,
	stepWeatherState,
	weatherClockSeconds,
	weatherWindSpeed,
} from '../utils/environment/weatherCycle'
import {
	localTimeOffsetMs,
	moonState,
	solarDay,
	startOfLocalDay,
	sunAltitude,
	sunDirection,
	sunElevationTime,
} from '../utils/environment/astro'
import { CAMERA_ALTITUDE, computeLighting } from '../utils/environment/atmosphere'

/**
 * Environment store: astronomical time of day, light scenes, dynamic/manual weather,
 * wind presets, and lightning state (exact port of offroadearth src/state/environment.ts).
 */

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const DEG = Math.PI / 180

const liveNow = () => Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS

function heroDayNoon(lat, lon) {
	const [month, day] = lat >= 0 ? LIGHT_SCENE_DAY.north : LIGHT_SCENE_DAY.south
	return Date.UTC(LIGHT_SCENE_DAY.year, month, day, 12) - localTimeOffsetMs(lon)
}

function resolveMoonlight(anchor, lat, lon) {
	const start = startOfLocalDay(anchor, lon)
	let best = null
	let bestScore = 0
	for (let day = 0; day < 30; day++) {
		for (let hour = 19; hour <= 29; hour += 0.5) {
			const t = start + day * DAY_MS + hour * HOUR_MS
			if (sunAltitude(t, lat, lon) > TIME_PRESETS.night.sunElevation * DEG) continue
			const moon = moonState(t, lat, lon)
			const altitude = Math.asin(moon.direction[1])
			if (altitude < 15 * DEG) continue
			const score = moon.illumination * moon.illumination * Math.sin(2 * altitude)
			if (score > bestScore) {
				bestScore = score
				best = t
			}
		}
	}
	return best
}

function solveLightScene(preset, lat, lon) {
	const spec = TIME_PRESETS[preset]
	const anchor = heroDayNoon(lat, lon)
	const noon = solarDay(anchor, lat, lon).solarNoon
	const elevation = spec.sunElevation * DEG
	switch (spec.phase) {
		case 'night':
			return resolveMoonlight(anchor, lat, lon) ?? noon + DAY_MS / 2
		case 'midday':
			if (sunAltitude(noon, lat, lon) <= elevation) return noon
			return sunElevationTime(anchor, lat, lon, elevation, 'setting') ?? noon
		default: {
			const t = sunElevationTime(anchor, lat, lon, elevation, spec.phase)
			if (t !== null) return t
			if (sunAltitude(noon, lat, lon) < elevation) return noon
			return noon + (spec.phase === 'rising' ? -DAY_MS / 2 : DAY_MS / 2)
		}
	}
}

const sceneCache = new Map()

export function resolveTimePreset(preset) {
	const { lat, lon } = WORLD_ORIGIN
	const key = `${preset}|${lat.toFixed(2)}|${lon.toFixed(2)}`
	let t = sceneCache.get(key)
	if (t === undefined) {
		if (sceneCache.size > 64) sceneCache.clear()
		t = solveLightScene(preset, lat, lon)
		sceneCache.set(key, t)
	}
	return t
}

/** Convert local solar hour [0..24) on the hero day to a UTC timestamp (ms). */
export function localHourToHeroDayMs(hours) {
	const { lat, lon } = WORLD_ORIGIN
	const dayStart = startOfLocalDay(heroDayNoon(lat, lon), lon)
	return dayStart + hours * HOUR_MS
}

/** Convert a UTC timestamp (ms) to local solar hour [0..24). */
export function msToLocalHour(ms, lon = WORLD_ORIGIN.lon) {
	const dayStart = startOfLocalDay(ms, lon)
	return ((ms - dayStart) / HOUR_MS + 24) % 24
}

const initialTimeMs = resolveTimePreset(DEFAULT_TIME_PRESET)

export const useEnvironmentStore = create(
	persist(
		(set, get) => ({
			timeMode: 'custom',
			customTimeMs: initialTimeMs,
			clockMs: initialTimeMs,
			lightingRev: 0,
			timePreset: DEFAULT_TIME_PRESET,
			weather: DEFAULT_WEATHER,
			wind: 'auto',
			setWind: (wind) => set({ wind }),
			setTimeMode: (timeMode) => {
				set(
					timeMode === 'live'
						? { timeMode, timePreset: null }
						: { timeMode, customTimeMs: get().clockMs },
				)
				refreshLighting()
			},
			setCustomTime: (ms) => {
				set({ timeMode: 'custom', customTimeMs: ms, timePreset: null })
				refreshLighting()
			},
			applyTimePreset: (preset) => {
				set({
					timeMode: 'custom',
					customTimeMs: resolveTimePreset(preset),
					timePreset: preset,
				})
				refreshLighting()
			},
			setWeather: (weather) => set({ weather }),
		}),
		{
			name: 'three-terrain-environment',
			version: 1,
			partialize: (s) => ({
				timeMode: s.timeMode,
				customTimeMs: s.customTimeMs,
				timePreset: s.timePreset,
				weather: s.weather,
				wind: s.wind,
			}),
			merge: (persisted, current) => {
				const saved = persisted
				return {
					...current,
					...saved,
					weather: saved?.weather && WEATHER_MODES.includes(saved.weather) ? saved.weather : DEFAULT_WEATHER,
					wind: saved?.wind && WIND_MODES.includes(saved.wind) ? saved.wind : current.wind,
				}
			},
		},
	),
)

const lightingCache = new Map()
const ALTITUDE_QUANTUM = 250
let observerAltitude = CAMERA_ALTITUDE
const altitudeBucket = () => Math.max(1, Math.round(observerAltitude / ALTITUDE_QUANTUM) * ALTITUDE_QUANTUM)

export function getObserverAltitude() {
	return observerAltitude
}

export function setObserverAltitude(aslMeters) {
	if (!Number.isFinite(aslMeters)) return
	const prev = altitudeBucket()
	observerAltitude = Math.max(1, aslMeters)
	if (altitudeBucket() !== prev) refreshLighting()
}

function deriveLighting(ms) {
	const { lat, lon } = WORLD_ORIGIN
	const sun = sunDirection(ms, lat, lon)
	const moon = moonState(ms, lat, lon)
	const altitude = altitudeBucket()
	const key =
		`${Math.round(sun[0] * 200)},${Math.round(sun[1] * 200)},${Math.round(sun[2] * 200)}|` +
		`${Math.round(moon.direction[1] * 20)},${Math.round(moon.illumination * 20)}|${altitude}`
	let lighting = lightingCache.get(key)
	if (!lighting) {
		if (lightingCache.size > 48) lightingCache.clear()
		lighting = computeLighting(
			sun,
			{ moonDirection: moon.direction, moonIllumination: moon.illumination },
			altitude,
		)
		lightingCache.set(key, lighting)
	}
	return lighting
}

let currentLighting = deriveLighting(useEnvironmentStore.getState().clockMs)

export function getLighting() {
	return currentLighting
}

export function refreshLighting() {
	let store = useEnvironmentStore.getState()
	if (store.timeMode === 'custom' && store.timePreset) {
		const sceneMs = resolveTimePreset(store.timePreset)
		if (sceneMs !== store.customTimeMs) {
			useEnvironmentStore.setState({ customTimeMs: sceneMs })
			store = useEnvironmentStore.getState()
		}
	}
	const clockMs = store.timeMode === 'live' ? liveNow() : store.customTimeMs
	const lighting = deriveLighting(clockMs)
	if (lighting === currentLighting && clockMs === store.clockMs) return
	currentLighting = lighting
	useEnvironmentStore.setState({ clockMs, lightingRev: store.lightingRev + 1 })
}

if (typeof window !== 'undefined') {
	setInterval(refreshLighting, 15_000)
	useEnvironmentStore.persist.onFinishHydration(refreshLighting)
	refreshLighting()
}

const initialSeconds = weatherClockSeconds(Date.now())
const initialFront = dynamicWeather(initialSeconds)
const useDynamicWeather = create(() => ({ condition: initialFront.condition }))

export function useWeatherCondition() {
	const mode = useEnvironmentStore((s) => s.weather)
	return useDynamicWeather((s) => (mode === 'dynamic' ? s.condition : mode))
}

const initialWeather = useEnvironmentStore.getState()
const initialPreset =
	WEATHER_PRESETS[initialWeather.weather === 'dynamic' ? initialFront.condition : initialWeather.weather]

export const weatherFrame = {
	atmosphere: { ...initialPreset },
	windSpeed: weatherWindSpeed(initialWeather.weather, initialWeather.wind, initialSeconds, initialFront),
	wetness: Math.min(1, initialPreset.rain * 1.6),
	time: 0,
	flash: 0,
	strike: 0,
	strikeX: 0,
	strikeZ: 0,
	strikeDistance: 0,
	strikeBearing: 0,
	strikeSheet: false,
}

if (initialWeather.weather === 'dynamic') {
	sampleDynamicWeather(initialSeconds, initialWeather.wind, weatherFrame)
}

export function advanceWeather(delta, observerX, observerZ, seconds = weatherClockSeconds(Date.now())) {
	const dt = Math.min(0.1, Math.max(0, delta))
	const { weather: mode, wind } = useEnvironmentStore.getState()
	weatherFrame.time += dt

	if (mode === 'dynamic') {
		const condition = sampleDynamicWeather(seconds, wind, weatherFrame)
		if (condition !== useDynamicWeather.getState().condition) {
			useDynamicWeather.setState({ condition })
		}
	} else {
		stepWeatherState(weatherFrame, WEATHER_PRESETS[mode], weatherWindSpeed(mode, wind, seconds), dt)
	}

	const event = mode === 'dynamic' || mode === 'storm' ? lightningAt(seconds, mode === 'dynamic') : undefined
	weatherFrame.flash = event?.flash ?? 0
	weatherFrame.strike = event?.id ?? 0
	if (!event) return

	const x = lightningCoordinate(observerX, event.offsetX)
	const z = lightningCoordinate(observerZ, event.offsetZ)
	const dx = x - observerX
	const dz = z - observerZ
	weatherFrame.strikeX = x
	weatherFrame.strikeZ = z
	weatherFrame.strikeDistance = Math.hypot(dx, dz)
	weatherFrame.strikeBearing = Math.atan2(dz, dx)
	weatherFrame.strikeSheet = event.sheet
}

export function daylightLevel(sunY = currentLighting.sunDirection.y) {
	return Math.min(1, Math.max(0, (sunY + 0.05) / 0.15))
}

export function getHazeDensity(performanceDegraded = false) {
	const base = performanceDegraded ? FOG.hazeDensityDegraded : FOG.hazeDensity
	return base * weatherFrame.atmosphere.fogScale
}

export function formatLocationTime(ms, lon = WORLD_ORIGIN.lon) {
	const local = new Date(ms + localTimeOffsetMs(lon))
	const h24 = local.getUTCHours()
	const h12 = h24 % 12 === 0 ? 12 : h24 % 12
	return `${h12}:${String(local.getUTCMinutes()).padStart(2, '0')} ${h24 < 12 ? 'AM' : 'PM'}`
}

export function useLighting() {
	useEnvironmentStore((s) => s.lightingRev)
	return getLighting()
}
