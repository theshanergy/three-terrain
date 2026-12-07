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

export const TREE_PHASE_X = 0.047
export const TREE_PHASE_Z = 0.039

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

/**
 * Direct port of offroadearth's applyTreeWind: bends 3D tree trunks & whips boughs
 * in local space using the shared wind field so near 3D meshes, shadow depth passes,
 * and distant impostor cards sway in exact lockstep.
 */
export function applyTreeWind(material, root, localYBounds) {
	if (!TREE_WIND.enabled) return
	const [minY, rawMaxY] = localYBounds
	const maxY = rawMaxY > minY + 1e-4 ? rawMaxY : minY + 1

	const prev = material.onBeforeCompile
	material.onBeforeCompile = function (shader, renderer) {
		prev?.call(this, shader, renderer)
		Object.assign(shader.uniforms, windUniforms)
		shader.uniforms.uWindFrame = windFrameUniform
		shader.uniforms.uTreeWindRoot = { value: root }
		shader.uniforms.uTreeWindSpan = { value: new Vector2(minY, maxY - minY) }

		if (shader.vertexShader.includes('// treewind-injected')) return

		shader.vertexShader = shader.vertexShader
			.replace(
				'#include <common>',
				`#include <common>
// treewind-injected
${WIND_GLSL}
${TREE_SQUALL_GLSL}
uniform vec3 uTreeWindRoot;
uniform vec2 uTreeWindSpan;
uniform vec3 uWindFrame;`,
			)
			.replace(
				'#include <begin_vertex>',
				`#include <begin_vertex>
{
	#ifdef USE_INSTANCING
		mat3 treeBasis = mat3(instanceMatrix);
		vec3 treeOrigin = (modelMatrix * (instanceMatrix * vec4(uTreeWindRoot, 1.0))).xyz;
	#else
		mat3 treeBasis = mat3(modelMatrix);
		vec3 treeOrigin = (modelMatrix * vec4(uTreeWindRoot, 1.0)).xyz;
	#endif
	float horizontalScale = max(length(treeBasis[0]), 0.001);
	float verticalScale = max(length(treeBasis[1]), 0.001);
	float worldHeight = verticalScale * uTreeWindSpan.y;
	mat3 basisT = transpose(treeBasis);
	float invHScaleSq = 1.0 / (horizontalScale * horizontalScale);
	vec3 windLocal = (basisT * vec3(uWindDir.x, 0.0, uWindDir.y)) * invHScaleSq;
	vec3 crossLocal = (basisT * vec3(-uWindDir.y, 0.0, uWindDir.x)) * invHScaleSq;

	vec2 treeFixedXZ = treeOrigin.xz * uWindFrame.z + uWindFrame.xy;
	float phase = treeFixedXZ.x * ${TREE_PHASE_X.toFixed(4)} + treeFixedXZ.y * ${TREE_PHASE_Z.toFixed(4)};
	float treeRand = fract(sin(dot(treeFixedXZ, vec2(12.9898, 78.233))) * 43758.5453);
	float gustWave = treeWindSquall(treeFixedXZ);

	float h = clamp((transformed.y - uTreeWindSpan.x) / uTreeWindSpan.y, 0.0, 1.0);
	float ramp = h * h * (1.26 - 0.26 * h);
	float maxBend = min(${TREE_WIND.maxCrownBend.toFixed(3)}, worldHeight * ${TREE_WIND.maxBendHeightRatio.toFixed(3)});
	float gust = uWindGust - 1.0;
	float freqScale = (0.82 + 0.38 * treeRand) * clamp(sqrt(12.0 / max(worldHeight, 4.0)), 0.72, 1.35);
	float swayPhase = uWindFlutterPhase * (0.95 * freqScale) + phase;
	float trunkSwing = sin(swayPhase) * 0.68 + sin(swayPhase * 1.63 + 1.4) * 0.32;
	float crossSwing = sin(swayPhase * 1.18 + 2.1 + treeRand * 3.14159) * 0.65
	                 + cos(swayPhase * 0.67 + phase * 0.7) * 0.35;

	float load = uTreeWindLoad;
	float stormPulse = 0.28 + 0.48 * gustWave + (0.26 + 0.18 * gustWave) * trunkSwing;
	float gustBoost = 1.0 + gust * (0.38 + 0.24 * gustWave);
	float downwind = min(maxBend * 1.22, maxBend * load * max(0.03, stormPulse * gustBoost));
	float crosswind = maxBend * load * (0.20 + 0.24 * load) * (0.52 + 0.48 * gustWave) * crossSwing;

	float bendDown = downwind * ramp;
	float bendCross = crosswind * ramp;

	vec2 radLocal = transformed.xz - uTreeWindRoot.xz;
	vec2 radialWorldXZ = radLocal * horizontalScale;
	float radius = length(radLocal);
	float radialWorld = radius * horizontalScale;
	float boughWeight = clamp(radialWorld / max(worldHeight * 0.14, 0.65), 0.12, 1.45);
	float branchPhase = phase * 3.1 + dot(radialWorldXZ, vec2(0.66, 0.77))
	                  + (transformed.y - uTreeWindSpan.x) * verticalScale * 0.28;
	float flutterTime = uWindFlutterPhase * ${TREE_WIND.flutterSpeed.toFixed(3)};
	float whipA = sin(flutterTime + branchPhase) * 0.62
	            + sin(flutterTime * 1.93 + branchPhase * 1.7) * 0.26
	            + sin(flutterTime * 3.17 + branchPhase * 2.6) * 0.12;
	float whipB = cos(flutterTime * 1.37 + branchPhase * 1.23) * 0.62
	            + cos(flutterTime * 2.29 + branchPhase * 0.9) * 0.26
	            + sin(flutterTime * 3.41 + branchPhase * 2.1) * 0.12;
	vec2 tangLocal = vec2(-radLocal.y, radLocal.x) / max(radius, 0.001);
	float twist = sin(flutterTime * 1.52 + branchPhase * 1.15) * 0.60
	            + sin(flutterTime * 2.73 + branchPhase * 2.05) * 0.40;
	float whipY = sin(flutterTime * 1.42 + branchPhase * 0.92) * cos(flutterTime * 2.37 + branchPhase * 1.41) * 0.22
	            - (whipA * whipA + whipB * whipB) * 0.11;
	float branchEnergy = min(maxBend, 7.6) * load * (0.25 + 0.75 * load) * ${TREE_WIND.flutterStrength.toFixed(3)}
	                   * (0.48 + 0.86 * gustWave) * clamp(1.0 + gust * 0.50, 0.55, 1.65);
	float branchLoad = branchEnergy * boughWeight * smoothstep(0.08, 0.48, h);
	transformed += windLocal * (bendDown + whipA * 0.96 * branchLoad)
	             + crossLocal * (bendCross + whipB * 0.78 * branchLoad)
	             + vec3(tangLocal.x, 0.0, tangLocal.y) * (twist * 0.58 * branchLoad / horizontalScale);
	float bendSq = bendDown * bendDown + bendCross * bendCross;
	transformed.y += whipY * branchLoad / verticalScale - bendSq * 0.46 / max(worldHeight * verticalScale, 0.5);
}`,
			)
	}

	const prevKey = material.customProgramCacheKey?.bind(material)
	material.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|treewind`
	material.needsUpdate = true
}
