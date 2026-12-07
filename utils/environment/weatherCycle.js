import { createSeededRandom } from '../seededRandom'
import { WEATHER_PRESETS, WIND_SPEED_PRESETS } from '../../config/environment'

/**
 * Dynamic weather cycle & lightning schedule (exact port of offroadearth src/state/weatherCycle.ts).
 */

const FRONT = [
	{ condition: 'fair', seconds: 110, windSpeed: 1.2 },
	{ condition: 'cloudy', seconds: 45, windSpeed: 4.5 },
	{ condition: 'showers', seconds: 80, windSpeed: 2.6 },
	{ condition: 'overcast', seconds: 30, windSpeed: 5.2 },
	{ condition: 'storm', seconds: 95, windSpeed: 13 },
	{ condition: 'showers', seconds: 65, windSpeed: 4.0 },
	{ condition: 'cloudy', seconds: 40, windSpeed: 2.4 },
	{ condition: 'clear', seconds: 76, windSpeed: 6.4 },
	{ condition: 'clear', seconds: 64, windSpeed: 1.0 },
]

const frontDuration = FRONT.reduce((sum, phase) => sum + phase.seconds, 0)
export const WEATHER_CYCLE_SECONDS = (frontDuration * 23) / 10
const WEATHER_EPOCH_MS = Date.UTC(2026, 0, 1)
const wrap = (time, period) => ((time % period) + period) % period

export function weatherClockSeconds(unixTimeMs) {
	return (unixTimeMs - WEATHER_EPOCH_MS) / 1000
}

export function dynamicWeather(seconds) {
	let phaseTime = wrap(seconds, WEATHER_CYCLE_SECONDS)
	if (phaseTime >= frontDuration) phaseTime = (phaseTime - frontDuration) / 1.3
	for (const phase of FRONT) {
		phaseTime -= phase.seconds
		if (phaseTime < 0) return phase
	}
	return FRONT[0]
}

const AUTO_WIND = {
	clear: 1.6,
	fair: 1.2,
	cloudy: 3.2,
	overcast: 2.6,
	storm: 12.5,
}

export function weatherWindSpeed(weather, wind, seconds, phase) {
	const fixed = WIND_SPEED_PRESETS[wind]?.speed ?? null
	if (fixed !== null) return fixed
	if (weather !== 'dynamic') return AUTO_WIND[weather] ?? 1.2
	return (
		(phase ?? dynamicWeather(seconds)).windSpeed *
		(1 + 0.19 * Math.sin(wrap(seconds, WEATHER_CYCLE_SECONDS) * ((Math.PI * 2 * 8) / WEATHER_CYCLE_SECONDS)))
	)
}

export function approachWeather(current, target, delta, seconds) {
	const value = target + (current - target) * Math.exp(-delta / seconds)
	return Math.abs(value - target) < 0.001 ? target : value
}

const WEATHER_STEP = 0.5
const stepsPerCycle = Math.round(WEATHER_CYCLE_SECONDS / WEATHER_STEP)
const atmosphereKeys = [
	'coverage',
	'sunScale',
	'hemisphereScale',
	'envScale',
	'fogScale',
	'cloudAmbientScale',
	'rain',
]

export function stepWeatherState(state, target, targetWindSpeed, dt) {
	const { atmosphere } = state
	for (const key of atmosphereKeys) {
		atmosphere[key] = approachWeather(atmosphere[key], target[key], dt, key === 'rain' ? 2.5 : 4)
	}
	atmosphere.label = target.label
	state.windSpeed = approachWeather(state.windSpeed, targetWindSpeed, dt, 3.5)
	state.wetness = approachWeather(state.wetness, Math.min(1, atmosphere.rain * 1.6), dt, atmosphere.rain > 0.05 ? 9 : 48)
}

function bakeWeatherCycle() {
	const state = {
		atmosphere: { ...WEATHER_PRESETS.fair },
		windSpeed: FRONT[0].windSpeed,
		wetness: 0,
	}
	const frames = []
	for (let i = -stepsPerCycle * 2; i <= stepsPerCycle; i++) {
		if (i >= 0) {
			frames.push({
				atmosphere: { ...state.atmosphere },
				windSpeed: state.windSpeed,
				wetness: state.wetness,
			})
		}
		const seconds = i * WEATHER_STEP
		const phase = dynamicWeather(seconds)
		stepWeatherState(state, WEATHER_PRESETS[phase.condition], weatherWindSpeed('dynamic', 'auto', seconds, phase), WEATHER_STEP)
	}
	return frames
}

const weatherCycle = bakeWeatherCycle()

function weatherFrameIndex(seconds) {
	return wrap(seconds, WEATHER_CYCLE_SECONDS) / WEATHER_STEP
}

function interpolateWindSpeed(a, b, t) {
	return a.windSpeed + (b.windSpeed - a.windSpeed) * t
}

export function dynamicWindSpeedAt(seconds) {
	const index = weatherFrameIndex(seconds)
	const i = Math.floor(index)
	return interpolateWindSpeed(weatherCycle[i], weatherCycle[i + 1], index - i)
}

export function sampleDynamicWeather(seconds, wind, out) {
	const condition = dynamicWeather(seconds).condition
	const index = weatherFrameIndex(seconds)
	const i = Math.floor(index)
	const fraction = index - i
	const a = weatherCycle[i]
	const b = weatherCycle[i + 1]
	for (const key of atmosphereKeys) {
		out.atmosphere[key] = a.atmosphere[key] + (b.atmosphere[key] - a.atmosphere[key]) * fraction
	}
	out.atmosphere.label = WEATHER_PRESETS[condition].label
	out.windSpeed = WIND_SPEED_PRESETS[wind]?.speed ?? interpolateWindSpeed(a, b, fraction)
	out.wetness = a.wetness + (b.wetness - a.wetness) * fraction
	return condition
}

const LIGHTNING_CELL_METRES = 2400
const MANUAL_STORM_PERIOD = 120

function lightningSchedule(period, dynamic) {
	const random = createSeededRandom(period ^ (dynamic ? 0x27c9 : 0x80f1))
	const strikes = []
	let offset = 0
	const scheduleStorm = (seconds) => {
		for (let time = offset + 3 + random() * 5.5; time < offset + seconds; time += 6.5 + random() * 13.5) {
			const secondDelay = 0.08 + random() * 0.11
			strikes.push({
				time,
				sheet: random() < 0.30,
				offsetX: random() * LIGHTNING_CELL_METRES,
				offsetZ: random() * LIGHTNING_CELL_METRES,
				secondDelay,
				secondPeak: 0.45 + random() * 0.45,
				thirdDelay: secondDelay + 0.09 + random() * 0.13,
				thirdPeak: random() < 0.65 ? 0.20 + random() * 0.35 : 0,
			})
		}
	}
	if (dynamic) {
		for (const durationScale of [1, 1.3]) {
			for (const phase of FRONT) {
				if (phase.condition === 'storm') scheduleStorm(phase.seconds * durationScale)
				offset += phase.seconds * durationScale
			}
		}
	} else {
		scheduleStorm(MANUAL_STORM_PERIOD)
	}
	return strikes
}

const strikeCache = new Map()
const manualStrikeCache = new Map()

export function lightningAt(seconds, dynamic) {
	const duration = dynamic ? WEATHER_CYCLE_SECONDS : MANUAL_STORM_PERIOD
	const period = Math.floor(seconds / duration)
	const cache = dynamic ? strikeCache : manualStrikeCache
	for (const index of [period, period - 1]) {
		let strikes = cache.get(index)
		if (!strikes) {
			if (cache.size >= 4) cache.clear()
			strikes = lightningSchedule(index, dynamic)
			cache.set(index, strikes)
		}
		const elapsed = seconds - index * duration
		let i = strikes.length - 1
		while (i >= 0 && strikes[i].time > elapsed) i--
		if (i < 0) continue
		const strike = strikes[i]
		const age = elapsed - strike.time
		if (age >= 6) return
		const flash =
			age < 1.2
				? Math.min(
						1.45,
						Math.exp(-age * 22) +
							strike.secondPeak * Math.exp(-Math.abs(age - strike.secondDelay) * 34) +
							strike.thirdPeak * Math.exp(-Math.abs(age - strike.thirdDelay) * 40),
					)
				: 0
		return {
			...strike,
			id: WEATHER_EPOCH_MS + Math.round((index * duration + strike.time) * 1000),
			age,
			flash,
		}
	}
}

export function lightningCoordinate(position, offset) {
	return offset + Math.round((position - offset) / LIGHTNING_CELL_METRES) * LIGHTNING_CELL_METRES
}
