import { ShaderChunk, ShaderLib, UniformsLib } from 'three'
import { CLOUDS, CLOUD_SHADOWS, FOG, RAIN_CLOUD_BASE_DROP, SKY } from '../../config/environment'
import { smoothstep } from '../math'
import { BETA_ME, BETA_MS, BETA_R, HM, HR, MIE_G } from './atmosphere'
import { getCloudNoiseTexture } from './cloudNoise'
import { windFrameUniform } from './windField'

/**
 * Physically-based analytic single-scattering aerial perspective (exact port of
 * offroadearth src/scene/atmosphere/aerialPerspective.ts).
 *
 * Calibrated relative to uApWaterLevel so sea level is 0 m ASL and boundary-layer
 * haze (hazeHeight = 900 m) matches offroadearth's exact optical depth.
 */

export const AP_UNIFORMS = {
	uWindFrame: windFrameUniform,
	uApCloudShadow: { value: new Float32Array([0.42, CLOUDS.baseAltitude, 0]) },
	uApCloudOffset: { value: new Float32Array(2) },
	uApCloudNoise: { value: getCloudNoiseTexture() },
	uApSunDir: { value: new Float32Array([0, 1, 0]) },
	uApSunE: { value: new Float32Array([0, 0, 0]) },
	uApSkyE: { value: new Float32Array([0, 0, 0]) },
	uApWaterLevel: { value: 0.36 * 4096 },
	// Circular horizon dissolve band (fadeStart, fadeEnd) in world meters.
	// Synced dynamically to the outermost nested clipmap tier so the outer mesh
	// edge always dissolves seamlessly into physical atmospheric scatter.
	uApHorizonFade: { value: new Float32Array([188000, 252000]) },
}

export function setHorizonRadius(radius) {
	const r = Math.max(4096, radius)
	AP_UNIFORMS.uApHorizonFade.value[0] = r * 0.72
	AP_UNIFORMS.uApHorizonFade.value[1] = r * 0.96
}

export const hazeDensityUniform = { value: FOG.hazeDensity }

export function desaturateStormRgb(out, r, g, b, desat, tintR, tintG, tintB, dim = 1) {
	const luma = r * 0.2126 + g * 0.7152 + b * 0.0722
	out[0] = (r + (luma * tintR - r) * desat) * dim
	out[1] = (g + (luma * tintG - g) * desat) * dim
	out[2] = (b + (luma * tintB - b) * desat) * dim
}

export function syncAerialPerspective(lighting, weather, waterLevel, flash = 0, performanceDegraded = false) {
	const { sunDirection: d, sunTransmittance: t, zenithRadiance: z, horizonRadiance: h } = lighting

	const baseHaze = performanceDegraded ? FOG.hazeDensityDegraded : FOG.hazeDensity
	hazeDensityUniform.value = baseHaze * weather.fogScale
	AP_UNIFORMS.uApWaterLevel.value = waterLevel

	const cloud = AP_UNIFORMS.uApCloudShadow.value
	const base = CLOUDS.baseAltitude - weather.rain * RAIN_CLOUD_BASE_DROP
	cloud[0] = weather.coverage
	cloud[1] = base + (CLOUDS.topAltitude - weather.rain * CLOUDS.rainTopDrop - base) * CLOUD_SHADOWS.heightFraction
	// At full cover the directional light is already attenuated globally.
	cloud[2] = CLOUD_SHADOWS.strength * smoothstep(0.02, 0.15, d.y) *
		smoothstep(0.05, 0.34, weather.coverage) * (1 - smoothstep(0.48, 0.78, weather.coverage))

	const direction = AP_UNIFORMS.uApSunDir.value
	direction[0] = d.x
	direction[1] = d.y
	direction[2] = d.z

	const e = SKY.sunRadiance * weather.sunScale
	const solar = AP_UNIFORMS.uApSunE.value
	solar[0] = t.x * e
	solar[1] = t.y * e
	solar[2] = t.z * e

	const f = FOG.skyFill * 0.5
	const fill = AP_UNIFORMS.uApSkyE.value
	fill[0] = (z.x + h.r) * f
	fill[1] = (z.y + h.g) * f
	fill[2] = (z.z + h.b) * f
	if (weather.rain > 0.001) {
		desaturateStormRgb(fill, fill[0], fill[1], fill[2], weather.rain * 0.78, 0.92, 0.97, 1.04, 1 - weather.rain * 0.36)
	}
	fill[0] += flash * 0.16
	fill[1] += flash * 0.20
	fill[2] += flash * 0.28
}

const g = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v))

export const AERIAL_PERSPECTIVE_GLSL = /* glsl */ `
uniform vec3 uApSunDir;
uniform vec3 uApSunE;
uniform vec3 uApSkyE;
uniform vec2 uApHorizonFade;
#ifndef AP_WATER_LEVEL_DECLARED
#define AP_WATER_LEVEL_DECLARED
uniform float uApWaterLevel;
#endif

const vec3  AP_BETA_R = vec3(${g(BETA_R[0])}, ${g(BETA_R[1])}, ${g(BETA_R[2])});
const vec3  AP_RAYLEIGH_TINT = vec3(${SKY.rayleighTint.map(g).join(', ')});
const float AP_BETA_MS = ${g(BETA_MS)};
const float AP_BETA_ME = ${g(BETA_ME)};
const float AP_HR = ${g(HR)};
const float AP_HM = ${g(HM)};
const float AP_HH = ${g(FOG.hazeHeight)};
const float AP_MIE_G = ${g(MIE_G)};
const float AP_HAZE_G = ${g(FOG.hazeG)};
const float AP_HAZE_G_BROAD = ${g(FOG.hazeGBroad)};
const float AP_HAZE_BROAD_W = ${g(FOG.hazeBroadWeight)};
const float AP_HAZE_ALBEDO = ${g(FOG.hazeAlbedo)};
const float AP_MULTI_SCATTER = ${g(SKY.multiScatter)};

float apSlope( float u0 ) {
	float u = clamp( u0, -12.0, 60.0 );
	return abs( u ) < 0.02 ? 1.0 - 0.5 * u : ( 1.0 - exp( -u ) ) / u;
}

float apHG( float mu, float gg ) {
	return 0.0795775 * ( 1.0 - gg * gg ) / pow( 1.0 + gg * gg - 2.0 * gg * mu, 1.5 );
}

/** Transmittance along worldPos->camPos; writes the inscattered radiance. */
vec3 aerialPerspective( vec3 worldPos, vec3 camPos, float haze, out vec3 inscatter ) {
	vec3 ray = worldPos - camPos;
	float dist = length( ray );
	vec3 dir = ray / max( dist, 1e-4 );

	float a0 = max( camPos.y - uApWaterLevel, 0.0 );
	float dy = ray.y;

	float fR = dist * exp( -a0 / AP_HR ) * apSlope( dy / AP_HR );
	float fM = dist * exp( -a0 / AP_HM ) * apSlope( dy / AP_HM );
	float fH = dist * exp( -a0 / AP_HH ) * apSlope( dy / AP_HH );

	// Circular horizon dissolve: scales Rayleigh, Mie, and haze optical depths
	// proportionally near the outer clipmap radius so hue stays 100% invariant
	// while transmittance smoothly reaches zero before the mesh edge.
	float horizDist = length( ray.xz );
	float hFade = smoothstep( uApHorizonFade.x, uApHorizonFade.y, horizDist );
	if ( hFade > 0.0001 ) {
		float pathScale = 1.0 + ( hFade * hFade * 18.0 ) / max( 1.0 - hFade * 0.92, 0.08 );
		fR *= pathScale;
		fM *= pathScale;
		fH *= pathScale;
	}

	vec3  tauR  = AP_BETA_R * fR;
	float tauMs = AP_BETA_MS * fM;
	float tauMe = AP_BETA_ME * fM;
	float tauH  = haze * fH;

	vec3 tauE = tauR + vec3( tauMe + tauH );
	vec3 T = exp( -tauE );

	float mu = dot( dir, uApSunDir );
	float phR = 0.0596831 * ( 1.0 + mu * mu ) + AP_MULTI_SCATTER;
	float phM = apHG( mu, AP_MIE_G );
	float phH = mix( apHG( mu, AP_HAZE_G ), apHG( mu, AP_HAZE_G_BROAD ), AP_HAZE_BROAD_W );

	float sunTauH = haze * AP_HH * exp( -max( a0 + dy * 0.5, 0.0 ) / AP_HH )
		/ max( uApSunDir.y, 0.05 );
	vec3 sunE = uApSunE * exp( -sunTauH );

	float hazeS = tauH * AP_HAZE_ALBEDO;
	vec3 sunScatter = tauR * phR * AP_RAYLEIGH_TINT + vec3( tauMs * phM + hazeS * phH );
	vec3 skyScatter = tauR + vec3( tauMs + hazeS );

	inscatter = ( sunE * sunScatter + uApSkyE * skyScatter )
		/ max( tauE, vec3( 1e-6 ) ) * ( 1.0 - T );
	return T;
}
`

let aerialPerspectiveInstalled = false

export function installAerialPerspective() {
	if (aerialPerspectiveInstalled) return
	aerialPerspectiveInstalled = true
	for (const shader of Object.values(ShaderLib)) {
		Object.assign(shader.uniforms, AP_UNIFORMS)
	}
	Object.assign(UniformsLib.fog, AP_UNIFORMS)
	if (import.meta.env.DEV && typeof window !== 'undefined') {
		window.__apUniforms = AP_UNIFORMS
	}

	for (const shader of Object.values(ShaderLib)) {
		if (!shader.fragmentShader.includes('#include <fog_fragment>')) continue
		if (!shader.fragmentShader.includes('#include <tonemapping_fragment>')) continue
		shader.fragmentShader = shader.fragmentShader
			.replace('#include <fog_fragment>', '')
			.replace('#include <tonemapping_fragment>', '#include <fog_fragment>\n#include <tonemapping_fragment>')
	}

	ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
	varying vec3 vFogWorldPos;
#endif
`
	ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
	vec4 fogWorldPos = vec4( transformed, 1.0 );
	#ifdef USE_INSTANCING
		fogWorldPos = instanceMatrix * fogWorldPos;
	#endif
	vFogWorldPos = ( modelMatrix * fogWorldPos ).xyz;
#endif
`
	ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
	varying vec3 vFogWorldPos;
	#ifdef FOG_EXP2
		uniform float fogDensity;
		${AERIAL_PERSPECTIVE_GLSL}
	#else
		uniform vec3 fogColor;
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif
`
	ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		vec3 apInscatter;
		vec3 apT = aerialPerspective( vFogWorldPos, cameraPosition, fogDensity, apInscatter );
		gl_FragColor.rgb = gl_FragColor.rgb * apT + apInscatter;
	#else
		float fogFactor = smoothstep( fogNear, fogFar, length( vFogWorldPos - cameraPosition ) );
		gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
	#endif
#endif
`
}
