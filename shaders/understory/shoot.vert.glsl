%%WIND%%
attribute vec3 aPart;    // atlas offset, phase on the spiral, shoot colour gain
attribute vec4 aRoot;    // world position, height
attribute vec4 aHabit;   // cos/sin, supporting plane dx/dz
attribute vec4 aGrowth;  // atlas base + warmth, lateral spread, gain, range

uniform vec3 uEye;
uniform sampler2D uMeadowNoise;
varying vec2 vAtlas;
varying float vThreshold;

#ifndef DEPTH_PASS
#include <shadowmap_pars_vertex>
varying vec3 vWorld;
varying vec3 vViewPosition;
varying vec3 vNormal;
varying vec4 vPigment;
varying float vSun;
uniform vec3 uApSunDir;
#ifdef USE_MACRO_SHADOW
uniform sampler2D uMacroShadow;
uniform vec3 uMacroShadowRect;
#endif
%%CLOUD_SHADOW%%
#endif

void main() {
	float panel = floor(aGrowth.x);
	float warmth = fract(aGrowth.x);
	float part = panel + mod(aPart.x + floor(warmth * 4.0), 4.0);
	vec2 tile = vec2(mod(part, 8.0), 3.0 - floor(part * 0.125));
	vAtlas = (tile + mix(vec2(0.004, 0.002), vec2(0.996, 0.998), uv)) * vec2(0.125, 0.25);
	float dist = length(aRoot.xyz - uEye);
	float fade = smoothstep(0.62, 1.0, dist / aGrowth.w);
	float footprint = dist / max(0.1, aRoot.w);
	vThreshold = mix(0.40, 0.155, smoothstep(6.0, 66.0, footprint)) + 0.54 * fade * fade;

	float phase = aPart.y * 6.2832 + 3.7 * aHabit.x + 2.1 * aHabit.y;
	float variation = sin(phase);
	float scale = aRoot.w * (1.0 - 0.32 * fade) * (1.0 + 0.17 * variation);
	mat2 turn = mat2(aHabit.x, aHabit.y, -aHabit.y, aHabit.x);
	vec3 offset = position * scale;
	offset.xz = turn * offset.xz * aGrowth.y;
	float ground = dot(offset.xz, aHabit.zw);
	offset.y += ground * (1.0 - 0.74 * uv.y);
	offset.y -= 0.024 + scale * (0.048 + 0.66 * fade);
	// The bend follows a travelling shear field shared with nearby grass.
	// Foliage flexes most at its free tip. Roots stay on the support plane.
	vec2 windUv = (aRoot.xz - uWindTravel * 0.72) * 0.032;
	float gust = smoothstep(0.22, 0.78, textureLod(uMeadowNoise, windUv, 1.0).r);
	float load = 0.68 * uGrassWindLoad;
	float flutter = sin(uWindFlutterPhase * 3.1 + phase) * load;
	float bend = (0.16 + gust * 0.84) * load * uWindGust * uv.y * uv.y;
	float lever = scale * (0.27 + 0.73 * position.y);
	offset.xz += lever * (uWindDir * bend + vec2(-uWindDir.y, uWindDir.x) * flutter * 0.092 * uv.y);
	offset.y -= lever * 0.5 * bend * bend;

	vec3 world = aRoot.xyz + offset;
	vec3 view = mat3(viewMatrix) * (world - cameraPosition);
	gl_Position = projectionMatrix * vec4(view, 1.0);

	#ifndef DEPTH_PASS
	vViewPosition = -view;
	vWorld = world;
	vec3 leaf = vec3(0.0, normal.y, 0.0);
	leaf.xz = turn * normal.xz;
	// Open the normal over the crown rather than shading a planar cutout.
	vec3 radial = normalize(vec3(offset.x, 0.47 * scale, offset.z));
	vNormal = normalize(leaf * 0.63 + radial * 0.69 + vec3(uWindDir.x, 0.39, uWindDir.y) * bend);
	float ao = mix(0.24, 1.0, smoothstep(-0.02, 0.86, uv.y));
	float gain = aGrowth.z * aPart.z;
	vPigment = vec4(mix(vec3(0.81, 1.0, 0.92), vec3(1.35, 1.015, 0.73), warmth) * gain, ao);
	vSun = cloudShadow(world, uApSunDir, uMeadowNoise);
	#ifdef USE_MACRO_SHADOW
	vSun *= textureLod(uMacroShadow, (world.xz - uMacroShadowRect.xy) / uMacroShadowRect.z, 0.0).r;
	#endif
	#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
	vec4 worldPosition = vec4(world + 0.018 * vNormal, 1.0);
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
	#endif
}
