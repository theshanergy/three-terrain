// Multi-angle baked tree impostor vertex shader (8 azimuths × 4 elevations).
// Renders distant trees across all pine species in a single instanced draw call
// with exact camera-facing billboard alignment, subtle crown wind sway, and CSM coords.

#include <common>
#include <shadowmap_pars_vertex>

#define IMPOSTOR_TYPES %%IMPOSTOR_TYPES%%
#define COLUMNS (%%COLUMNS%%)
#define ELEV_STEP (%%ELEV_STEP%%)
#define ELEV_MAX (%%ELEV_MAX%%)
#define U_MIN (%%U_MIN%%)
#define U_MAX (%%U_MAX%%)

attribute vec3 aTreeOrigin; // (worldX, worldY, worldZ)
attribute vec4 aTreeShape;  // (scaleXZ, scaleY, rotY, impostorTypeIndex)

uniform vec4 uTreeFrames[IMPOSTOR_TYPES]; // (centreX, centreY, centreZ, frameSize)
uniform float uTime;
uniform float uWindIntensity;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vViewPosition;
varying vec4 vAtlasView; // (az, el, typeIndex, 0)
varying vec2 vYaw;       // (sin(rotY), cos(rotY))

void main() {
	vec3 root = (modelMatrix * vec4(aTreeOrigin, 1.0)).xyz;
	int typeIdx = int(aTreeShape.w + 0.5);
	vec4 frame = uTreeFrames[typeIdx];

	float s = sin(aTreeShape.z);
	float c = cos(aTreeShape.z);
	vYaw = vec2(s, c);

	vec3 centre = frame.xyz * vec3(aTreeShape.x, aTreeShape.y, aTreeShape.x);
	centre.xz = mat2(c, -s, s, c) * centre.xz;
	vec3 worldCentre = root + centre;

	vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
	vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
	vec3 dir = isOrthographic ? cross(right, up) : normalize(cameraPosition - worldCentre);
	vec3 localDir = vec3(c * dir.x - s * dir.z, dir.y, s * dir.x + c * dir.z);

	float az = mod(atan(localDir.x, localDir.z) / 6.28318530718 * COLUMNS + COLUMNS, COLUMNS);
	float el = clamp(asin(clamp(localDir.y, 0.0, 1.0)) / ELEV_STEP, 0.0, ELEV_MAX);
	vAtlasView = vec4(az, el, aTreeShape.w, 0.0);

	// Crop shared transparent side margins to minimize fragment overdraw
	vUv = vec2(mix(U_MIN, U_MAX, uv.x), uv.y);
	float verticalScale = mix(aTreeShape.y, aTreeShape.x, dir.y * dir.y);
	vWorldPos = worldCentre + frame.w * (right * (vUv.x - 0.5) * aTreeShape.x + up * position.y * verticalScale);

	// Subtle crown wind sway synchronized with global wind intensity
	if (uWindIntensity > 0.01 && uv.y > 0.05) {
		float phase = root.x * 0.045 + root.z * 0.037;
		float sway = sin(uTime * 1.45 + phase) * 0.55 + sin(uTime * 0.72 + phase * 0.6) * 0.45;
		float amp = min(1.8, frame.w * aTreeShape.y * 0.04) * uWindIntensity * 0.35 * uv.y * uv.y;
		vWorldPos.xz += vec2(0.78, 0.62) * (sway * amp);
	}

	vec4 mvPosition = viewMatrix * vec4(vWorldPos, 1.0);
	vViewPosition = -mvPosition.xyz;
	gl_Position = projectionMatrix * mvPosition;

	#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
	vec4 worldPosition = vec4(vWorldPos, 1.0);
	#pragma unroll_loop_start
	for (int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i++) {
		vDirectionalShadowCoord[i] = directionalShadowMatrix[i] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
}
