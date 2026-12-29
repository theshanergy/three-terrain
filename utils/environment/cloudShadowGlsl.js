import { CLOUDS, CLOUD_SHADOWS } from '../../config/environment'
import { CLOUD_BANK_GLSL } from './cloudMaterial'

/**
 * Soft, altitude-aware footprint of the visible cloud field. Existing
 * material hooks can keep their noise argument. All surfaces, including
 * the grass vertex shader, now read the sky's shared bank texture.
 */
export const CLOUD_SHADOW_GLSL = CLOUD_SHADOWS.enabled
	? /* glsl */ `
uniform vec3 uApCloudShadow;
uniform vec2 uApCloudOffset;
uniform sampler2D uApCloudNoise;
#ifndef AP_WATER_LEVEL_DECLARED
#define AP_WATER_LEVEL_DECLARED
uniform float uApWaterLevel;
#endif

${CLOUD_BANK_GLSL}

float cloudShadow(vec3 wpos, vec3 sunDir, sampler2D noiseTex) {
	float strength = uApCloudShadow.z;
	if (strength <= 0.0) return 1.0;
	float rise = uApCloudShadow.y + uApWaterLevel - wpos.y;
	vec2 intercept = wpos.xz + sunDir.xz * (max(rise, 0.0) / max(sunDir.y, 0.08));
	const float h = ${CLOUD_SHADOWS.heightFraction.toFixed(4)};
	vec2 uv = (intercept + uApCloudOffset) * ${(1 / CLOUDS.scale).toFixed(12)} - CLOUD_SHEAR * h;
	float field = cloudBank(uApCloudNoise, uv, h, uApCloudShadow.x).x;
	// Fade before the terrain and water stop evaluating cloud shade at 18 km.
	vec3 delta = wpos - cameraPosition;
	float range = 1.0 - smoothstep(14000.0 * 14000.0, 18000.0 * 18000.0, dot(delta, delta));
	return 1.0 - strength * smoothstep(-0.046, 0.062, field) * smoothstep(0.0, 180.0, rise) * range;
}
`
	: /* glsl */ `
float cloudShadow(vec3 wpos, vec3 sunDir, sampler2D noiseTex) { return 1.0; }
`
