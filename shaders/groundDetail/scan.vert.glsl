uniform sampler2D uScans;
attribute mat4 aTransform;
attribute vec4 aStyle; // scan row + burial, aridity, snow retention, reflectance (- for wood)

#ifndef DEPTH_PASS
#include <shadowmap_pars_vertex>
varying vec3 vWorld;
varying vec3 vViewPosition;
varying vec3 vNormal;
varying vec2 vScanUv;
varying vec4 vSurface;
#endif

void main() {
	ivec2 lookup = ivec2(position.xy) + ivec2(0, int(aStyle.x));
	vec4 p = texelFetch(uScans, lookup, 0);
	vec3 world = (aTransform * vec4(p.xyz, 1.0)).xyz;
	vec3 view = mat3(viewMatrix) * (world - cameraPosition);
	gl_Position = projectionMatrix * vec4(view, 1.0);

	#ifndef DEPTH_PASS
	vec4 n = texelFetch(uScans, lookup + ivec2(1, 0), 0);
	mat3 axes = mat3(aTransform);
	vec3 inv = vec3(dot(axes[0], axes[0]), dot(axes[1], axes[1]), dot(axes[2], axes[2]));
	vec3 worldNormal = normalize(axes * (n.xyz / inv));
	vWorld = world;
	vViewPosition = -view;
	vNormal = worldNormal;
	vScanUv = vec2(p.w, n.w);
	vSurface = vec4(aStyle.yzw, p.y - fract(aStyle.x));

	#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
	vec4 worldPosition = vec4(world + worldNormal * 0.035, 1.0);
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
	#endif
}
