// Multi-angle baked tree impostor vertex shader (8 azimuths × 4 elevations).
// Direct port of offroadearth's distantForestMaterial cardVertex:
// renders distant trees across all pine species in a single instanced draw call
// with camera-facing alignment, ORE unified squall wind sway, and CSM coords.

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
uniform vec3 uWindFrame;
%%WIND%%
%%TREE_SQUALL%%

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

	// Keep distant forest ridges rolling in lockstep with near 3D pine squalls (exact ORE)
	if (uTreeWindLoad > 0.005 && uv.y > 0.05) {
		vec2 fixedXZ = root.xz * uWindFrame.z + uWindFrame.xy;
		float gustWave = treeWindSquall(fixedXZ);
		float phase = fixedXZ.x * %%TREE_PHASE_X%% + fixedXZ.y * %%TREE_PHASE_Z%%;
		float swing = sin(uWindFlutterPhase * 0.95 + phase);
		float gust = uWindGust - 1.0;
		float cardHeight = frame.w * aTreeShape.y;
		float maxBend = min(%%MAX_CROWN_BEND%%, cardHeight * %%MAX_BEND_RATIO%%);
		float pulse = (0.34 + 0.44 * gustWave + (0.22 + 0.14 * gustWave) * swing) * (1.0 + gust * (0.34 + 0.22 * gustWave));
		float bend = min(maxBend * 1.15, maxBend * uTreeWindLoad * max(0.04, pulse)) * uv.y * uv.y;
		float crossBend = maxBend * uTreeWindLoad * 0.22 * (0.55 + 0.45 * gustWave) * cos(uWindFlutterPhase * 1.12 + phase * 1.3) * uv.y * uv.y;
		vWorldPos.xz += uWindDir * bend + vec2(-uWindDir.y, uWindDir.x) * crossBend;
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
