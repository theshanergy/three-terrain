import { CLOUD_SHADOWS } from '../../config/environment'
import { WIND_ALOFT_DIR } from './windField'

/**
 * Shared altitude-aware cloud-shadow GLSL (exact port of offroadearth cloudShadowGlsl.ts).
 * Samples uMeadowNoise (tileable [0,1] FBM) at two detuned scales drifting along WIND_ALOFT_DIR.
 * Uses uApWaterLevel so cloudWorldY (ASL) aligns accurately with world-space elevation.
 */
export const CLOUD_SHADOW_GLSL = CLOUD_SHADOWS.enabled
	? /* glsl */ `
uniform vec3 uApCloudShadow;
uniform vec3 uWindFrame;
#ifndef AP_WATER_LEVEL_DECLARED
#define AP_WATER_LEVEL_DECLARED
uniform float uApWaterLevel;
#endif

float cloudShadow(vec3 wpos, vec3 sunDir, sampler2D noiseTex) {
	if (uApCloudShadow.x <= 0.0) return 1.0;
	float cloudWorldY = uApCloudShadow.y;
	float altASL = wpos.y - uApWaterLevel;
	float rayRise = max(cloudWorldY - altASL, 0.0);
	float sunRise = max(sunDir.y, 0.08);
	vec2 cloudPos = wpos.xz + sunDir.xz * (rayRise / sunRise);

	vec2 cloudWindDir = vec2(${WIND_ALOFT_DIR.x.toFixed(8)}, ${WIND_ALOFT_DIR.y.toFixed(8)});
	vec2 drift = cloudWindDir * (uApCloudShadow.z * ${CLOUD_SHADOWS.driftSpeed.toFixed(4)});
	vec2 uv = (cloudPos * uWindFrame.z + uWindFrame.xy - drift) * ${(1 / CLOUD_SHADOWS.scale).toFixed(8)};
	float n = texture2D(noiseTex, uv).r * 0.72
	        + texture2D(noiseTex, uv * 2.63 + vec2(0.37, 0.71) - drift * ${(0.4 / CLOUD_SHADOWS.scale).toFixed(8)}).r * 0.28;
	float cover = smoothstep(${CLOUD_SHADOWS.coverage[0].toFixed(4)}, ${CLOUD_SHADOWS.coverage[1].toFixed(4)}, n);
	return 1.0 - min(1.0, uApCloudShadow.x / 0.42) * cover * ${CLOUD_SHADOWS.strength.toFixed(4)};
}
`
	: /* glsl */ `
float cloudShadow(vec3 wpos, vec3 sunDir, sampler2D noiseTex) { return 1.0; }
`
