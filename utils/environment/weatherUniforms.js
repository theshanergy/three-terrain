import { MathUtils, Vector3 } from 'three'
import { sampleMeadowNoise } from '../grass/meadowNoiseTexture'

/**
 * Shared weather uniforms and wet-surface puddle helpers (exact port of offroadearth weatherUniforms.ts).
 */

const PUDDLE_NOISE_FREQUENCY = 1 / 57
const puddleNoiseFrame = new Vector3(0, 0, PUDDLE_NOISE_FREQUENCY)

export const weatherUniforms = {
	uPuddleNoiseFrame: { value: puddleNoiseFrame },
	uRain: { value: 0 },
	uWetRoad: { value: 0 },
	uWeatherTime: { value: 0 },
	uWeatherFlash: { value: 0 },
}

export function syncWeatherUniforms(weatherFrame) {
	weatherUniforms.uRain.value = weatherFrame.atmosphere.rain
	weatherUniforms.uWetRoad.value = weatherFrame.wetness
	weatherUniforms.uWeatherTime.value = weatherFrame.time
	weatherUniforms.uWeatherFlash.value = weatherFrame.flash
}

const PUDDLE_UP_DRY = Number(Math.cos(MathUtils.degToRad(7)).toFixed(6))
const PUDDLE_UP_FLAT = Number(Math.cos(MathUtils.degToRad(2)).toFixed(6))
const PATCH_EDGE = 0.46
const PATCH_CENTER = 0.64

export function puddleCoverageAt(up, x, z) {
	if (up <= PUDDLE_UP_DRY) return 0
	const noise = sampleMeadowNoise(
		x * puddleNoiseFrame.z + puddleNoiseFrame.x,
		z * puddleNoiseFrame.z + puddleNoiseFrame.y,
	)
	return MathUtils.smoothstep(up, PUDDLE_UP_DRY, PUDDLE_UP_FLAT) * MathUtils.smoothstep(noise, PATCH_EDGE, PATCH_CENTER)
}

export const WET_SURFACE_GLSL = /* glsl */ `
uniform float uWetRoad;
uniform float uRain;
uniform vec3 uPuddleNoiseFrame;

float puddleFlatness(float up) {
	return smoothstep(${PUDDLE_UP_DRY}, ${PUDDLE_UP_FLAT}, up);
}

float puddlePatch(float noise) {
	return smoothstep(${PATCH_EDGE}, ${PATCH_CENTER}, noise);
}

vec2 puddleNoiseUv(vec2 worldXZ) {
	return worldXZ * uPuddleNoiseFrame.z + uPuddleNoiseFrame.xy;
}

vec3 puddleReflectionNormal(vec3 normal, float pools) {
	return normalize(mix(normal, vec3(0.0, 1.0, 0.0), pools * 0.8));
}

vec3 wetSkyColor(vec3 sky) {
	return mix(sky, vec3(dot(sky, vec3(0.2126, 0.7152, 0.0722))), uRain * 0.78);
}

float wetFresnel(vec3 normal, vec3 viewDir) {
	return 0.02 + 0.98 * pow(1.0 - clamp(dot(normal, viewDir), 0.0, 1.0), 5.0);
}
`
