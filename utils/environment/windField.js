import { Vector2 } from 'three'
import { GRASS_WIND, TREE_WIND, WIND, WIND_SPEED_PRESETS } from '../../config/environment'
import { dynamicWindSpeedAt, WEATHER_CYCLE_SECONDS } from './weatherCycle'

/**
 * Unified wind field shared by grass, wind particles, rain curtains, ground rain,
 * clouds, and cloud shadows (exact port of offroadearth src/scene/atmosphere/windField.ts).
 */

export const WIND_ALOFT_DIR = new Vector2(Math.sin(WIND.heading), Math.cos(WIND.heading)).normalize()

const dir = WIND_ALOFT_DIR.clone()
const sampledDir = new Vector2()
const travel = new Vector2()
let lastSyncTime = null
let sharedClock = false

function canopyWindLoad(speed, halfLoadSpeed) {
	const speedSquared = speed * speed
	return speedSquared / (speedSquared + halfLoadSpeed * halfLoadSpeed)
}

export const windFrameUniform = { value: new Float32Array([0, 0, 1]) }
export const windDirection = dir

const SLOPE_DEFLECT_START = 0.02
const SLOPE_DEFLECT_FULL = 0.25

function sampleSlopeNormal(sampleHeight, x, z, eps) {
	const hl = sampleHeight(x - eps, z)
	const hr = sampleHeight(x + eps, z)
	const hd = sampleHeight(x, z - eps)
	const hu = sampleHeight(x, z + eps)
	const nx = hl - hr
	const nz = hd - hu
	const ny = 2 * eps
	const len = Math.hypot(nx, ny, nz) || 1
	return [nx / len, ny / len, nz / len]
}

export function turnWindDirection(direction, x, z, blend) {
	const step = Math.atan2(direction.x * z - direction.y * x, direction.x * x + direction.y * z) * blend
	const c = Math.cos(step)
	const s = Math.sin(step)
	return direction.set(direction.x * c - direction.y * s, direction.x * s + direction.y * c)
}

export function dampWindDirection(current, target, dt, responseTime = WIND.directionResponseTime) {
	if (!(responseTime > 0)) return current.copy(target)
	if (!(dt > 0)) return current
	return turnWindDirection(current, target.x, target.y, 1 - Math.exp(-dt / responseTime)).normalize()
}

function terrainWindDirectionAt(sampleHeight, x, z, out) {
	out.copy(WIND_ALOFT_DIR)
	if (!sampleHeight) return out
	const [lx, ly, lz] = sampleSlopeNormal(sampleHeight, x, z, 8)
	const [bx, by, bz] = sampleSlopeNormal(sampleHeight, x, z, 32)
	let gx = 0
	let gz = 0
	if (ly > 1e-4) {
		gx += (-lx / ly) * 0.4
		gz += (-lz / ly) * 0.4
	}
	if (by > 1e-4) {
		gx += (-bx / by) * 0.6
		gz += (-bz / by) * 0.6
	}
	const slope = Math.hypot(gx, gz)
	if (slope > SLOPE_DEFLECT_START) {
		const t = Math.min(1, (slope - SLOPE_DEFLECT_START) / (SLOPE_DEFLECT_FULL - SLOPE_DEFLECT_START))
		if (t === 1) out.set(gx / slope, gz / slope)
		else turnWindDirection(out, gx / slope, gz / slope, t * t * (3 - 2 * t)).normalize()
	}
	return out
}

export const windUniforms = {
	uWindTime: { value: 0 },
	uWindDir: { value: dir },
	uWindTravel: { value: travel },
	uWindStrength: { value: WIND.baseStrength },
	uWindAloftTime: { value: 0 },
	uWindFlutterPhase: { value: 0 },
	uGrassWindLoad: { value: canopyWindLoad(WIND.baseStrength, GRASS_WIND.windHalfLoadSpeed) },
	uTreeWindLoad: { value: canopyWindLoad(WIND.baseStrength, TREE_WIND.halfLoadSpeed) },
	uWindGust: { value: 1 },
}

const gustFreq = [1, 1.73, 2.89].map(
	(harmonic) => Math.round(WIND.gustFrequency * harmonic * WEATHER_CYCLE_SECONDS) / WEATHER_CYCLE_SECONDS,
)

function evaluateGust(time) {
	const f = time * Math.PI * 2
	const base =
		Math.sin(f * gustFreq[0]) * 0.48 +
		Math.sin(f * gustFreq[1] + 1.1) * 0.34 +
		Math.sin(f * gustFreq[2] + 2.4) * 0.18
	const skewed = base + 0.24 * (base * base - 0.19)
	return Math.max(0.28, 1 + skewed * WIND.gustStrength)
}

export function gustAt(time) {
	return time === lastSyncTime ? windUniforms.uWindGust.value : evaluateGust(time)
}

const aloftRate = (speed) => Math.min(3.2, 0.55 + 0.45 * Math.sqrt(speed / WIND.baseStrength) + 0.06 * speed)
const flutterRate = (speed) => 0.55 + Math.min(3.4, 0.24 * speed + 0.008 * speed * speed)
const grassLoadAt = (speed, gust) => canopyWindLoad(speed * (0.65 + gust * 0.35), GRASS_WIND.windHalfLoadSpeed)
const treeLoadAt = (speed, gust) => canopyWindLoad(speed * (0.55 + gust * 0.45), TREE_WIND.halfLoadSpeed)

const windSteps = Math.ceil(WEATHER_CYCLE_SECONDS * 4)
const windStep = WEATHER_CYCLE_SECONDS / windSteps
const sharedWindClocks = new Map()

function bakeWindClock(mode) {
	const clock = new Float64Array((windSteps + 1) * 5)
	let distance = 0
	let aloft = 0
	let flutter = 0
	let grass = 0
	let tree = 0
	const grassBlend = -Math.expm1(-windStep / GRASS_WIND.windResponseTime)
	const treeBlend = -Math.expm1(-windStep / TREE_WIND.responseTime)
	for (let i = -windSteps; i <= windSteps; i++) {
		if (i >= 0) {
			const j = i * 5
			clock[j] = distance
			clock[j + 1] = aloft
			clock[j + 2] = flutter
			clock[j + 3] = grass
			clock[j + 4] = tree
		}
		const time = (i + 0.5) * windStep
		const speed = WIND_SPEED_PRESETS[mode]?.speed ?? dynamicWindSpeedAt(time)
		const gust = evaluateGust(time)
		if (i >= 0) {
			distance += speed * gust * windStep
			aloft += aloftRate(speed) * windStep
			flutter += flutterRate(speed * gust) * windStep
		}
		grass += (grassLoadAt(speed, gust) - grass) * grassBlend
		tree += (treeLoadAt(speed, gust) - tree) * treeBlend
	}
	return clock
}

function publishWind(time, speed, gust, dt, x, z, sampleHeight) {
	lastSyncTime = time
	windUniforms.uWindTime.value = time
	windUniforms.uWindStrength.value = speed
	windUniforms.uWindGust.value = gust
	if (x !== undefined && z !== undefined && sampleHeight) {
		terrainWindDirectionAt(sampleHeight, x, z, sampledDir)
		if (dt === Infinity) dir.copy(sampledDir)
		else dampWindDirection(dir, sampledDir, dt)
	}
}

export function syncSharedWind(seconds, x, z, speed, mode, sampleHeight) {
	const period = WEATHER_CYCLE_SECONDS * 32
	const time = ((seconds % period) + period) % period
	const dt = sharedClock && lastSyncTime !== null ? time - lastSyncTime : Infinity
	const cycle = Math.floor(time / WEATHER_CYCLE_SECONDS)
	const index = (time - cycle * WEATHER_CYCLE_SECONDS) / windStep
	const i = Math.min(windSteps - 1, Math.floor(index))
	let clock = sharedWindClocks.get(mode)
	if (!clock) {
		clock = bakeWindClock(mode)
		sharedWindClocks.set(mode, clock)
	}
	const read = (channel) => {
		const j = i * 5 + channel
		return clock[j] + (clock[j + 5] - clock[j]) * (index - i)
	}
	const end = windSteps * 5
	travel.copy(WIND_ALOFT_DIR).multiplyScalar(clock[end] * cycle + read(0))
	windUniforms.uWindAloftTime.value = clock[end + 1] * cycle + read(1)
	windUniforms.uWindFlutterPhase.value = clock[end + 2] * cycle + read(2)
	windUniforms.uGrassWindLoad.value = read(3)
	windUniforms.uTreeWindLoad.value = read(4)
	sharedClock = true
	publishWind(time, speed, evaluateGust(time), dt > 0 && dt < 1 ? dt : Infinity, x, z, sampleHeight)
}

export function syncWind(elapsed, x, z, speed = WIND.baseStrength, sampleHeight) {
	if (sharedClock) lastSyncTime = null
	sharedClock = false
	const previousTime = lastSyncTime
	const gust = gustAt(elapsed)
	if (previousTime !== null && elapsed >= previousTime) {
		const dt = elapsed - previousTime
		const previousSpeed = currentWindSpeed()
		const previousGust = windUniforms.uWindGust.value
		const avgInstantSpeed = (previousSpeed * previousGust + speed * gust) * 0.5
		travel.addScaledVector(dir, dt * avgInstantSpeed)
		const meanSpeed = (previousSpeed + speed) * 0.5
		windUniforms.uWindAloftTime.value += dt * aloftRate(meanSpeed)
		windUniforms.uWindFlutterPhase.value += dt * flutterRate(avgInstantSpeed)
	} else if (lastSyncTime !== null) {
		travel.set(0, 0)
		windUniforms.uWindAloftTime.value = 0
		windUniforms.uWindFlutterPhase.value = 0
	}
	const dt = previousTime === null || elapsed < previousTime ? Infinity : elapsed - previousTime
	const grassLoad = grassLoadAt(speed, gust)
	const treeLoad = treeLoadAt(speed, gust)
	const grass = windUniforms.uGrassWindLoad
	const tree = windUniforms.uTreeWindLoad
	grass.value += (grassLoad - grass.value) * -Math.expm1(-dt / GRASS_WIND.windResponseTime)
	tree.value += (treeLoad - tree.value) * -Math.expm1(-dt / TREE_WIND.responseTime)
	publishWind(elapsed, speed, gust, dt, x, z, sampleHeight)
}

export function currentWindSpeed() {
	return windUniforms.uWindStrength.value
}

export function currentWindTime() {
	return windUniforms.uWindTime.value
}

export function windSpeedAt(time) {
	return currentWindSpeed() * gustAt(time)
}

export function windVector(time, out) {
	const s = windSpeedAt(time) * WIND.particleResponse
	return out.set(dir.x * s, -WIND.gravity, dir.y * s)
}

export const WIND_GLSL = /* glsl */ `
uniform float uWindTime;
uniform vec2 uWindDir;
uniform vec2 uWindTravel;
uniform float uWindGust;
uniform float uWindFlutterPhase;
uniform float uGrassWindLoad;
uniform float uTreeWindLoad;
`

export const TREE_SQUALL_GLSL = /* glsl */ `
float treeWindSquall(vec2 fixedXZ) {
	vec2 gustPos = fixedXZ - uWindTravel * 0.85;
	float squallA = sin(gustPos.x * 0.095 + gustPos.y * 0.072 + uWindTime * 0.42);
	float squallB = sin(gustPos.x * -0.068 + gustPos.y * 0.125 - uWindTime * 0.31);
	float eddy = sin(gustPos.x * 0.24 - gustPos.y * 0.19 + uWindTime * 0.88);
	float w = clamp(0.5 + 0.29 * squallA + 0.22 * squallB + 0.17 * eddy, 0.0, 1.0);
	return w * w * (3.0 - 2.0 * w);
}
`
