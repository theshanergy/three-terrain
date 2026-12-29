// All species share one view atlas and one packed stem format.
#include <common>
#include <shadowmap_pars_vertex>

#define IMPOSTOR_TYPES %%IMPOSTOR_TYPES%%
#define COLUMNS (%%COLUMNS%%)
#define ELEV_STEP (%%ELEV_STEP%%)
#define ELEV_MAX (%%ELEV_MAX%%)

attribute vec3 aTreeOrigin;
attribute vec4 aTreeShape; // width (negative for shadow only), height, yaw, atlas row + cohort/lean
uniform vec4 uTreeFrames[IMPOSTOR_TYPES];
uniform float uTreeHalfWidths[IMPOSTOR_TYPES];
uniform vec3 uLightDirection;
uniform vec3 uImpostorFade;
%%WIND%%
%%COHORT%%

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vViewPosition;
varying vec3 vAtlasView;
varying vec2 vYaw;
varying float vCoverage;

void main() {
	int typeIdx = int(aTreeShape.w);
	if (aTreeShape.x < 0.0 || typeIdx >= IMPOSTOR_TYPES) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	vec4 frame = uTreeFrames[typeIdx];
	vec3 delta = cameraPosition - aTreeOrigin;
	// Reject the whole crown before capture selection, wind and shadow
	// transforms. Use a generous sphere for lean and tilted overhead cards.
	vec3 root = mat3(viewMatrix) * delta;
	vec2 lens = vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
	float radius = frame.w * max(aTreeShape.x, aTreeShape.y) * 1.55 + 5.0;
	if (any(greaterThan(abs(root.xy) * lens, root.zz + (1.0 + lens) * radius))) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	float dist = length(delta);
	// Thin complete stems over a broad, stable interval instead of cutting
	// every sparse silhouette at the same mip coverage. Bias toward ground
	// distance on flights so altitude does not collapse the visible radius.
	float range = length(delta * vec3(1.0, 0.52, 1.0));
	float coverage = recruitCoverage();
	if (range > uImpostorFade.x) {
		float t = (range - uImpostorFade.x) / (uImpostorFade.y - uImpostorFade.x);
		float phase = 0.72 * fract(aTreeShape.z * 11.17 + aTreeShape.w * 8.39);
		coverage *= 1.0 - smoothstep(phase, phase + 0.28, t);
	}
	if (coverage <= 0.16) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	float s = sin(aTreeShape.z), c = cos(aTreeShape.z);
	vYaw = vec2(s, c);
	vCoverage = coverage;

	vec3 centre = frame.xyz * aTreeShape.xyx;
	centre.xz = mat2(c, -s, s, c) * centre.xz;
	vec3 worldCentre = aTreeOrigin + centre;
	// Construct the same world-up capture basis used for baking, including
	// when the sun or camera is directly above the tree.
	vec3 dir = normalize(cameraPosition - worldCentre);
	vec3 localDir = vec3(c * dir.x - s * dir.z, dir.y, s * dir.x + c * dir.z);
	float az = mod(atan(localDir.x, localDir.z) / 6.28318530718 * COLUMNS + COLUMNS, COLUMNS);
	float el = clamp(asin(clamp(localDir.y, 0.0, 1.0)) / ELEV_STEP, 0.0, ELEV_MAX);
	vAtlasView = vec3(az, el, float(typeIdx));
	vec3 right = abs(dir.y) < 0.99999 ? normalize(vec3(dir.z, 0.0, -dir.x)) : vec3(c, 0.0, -s);
	vec3 up = dir.y > 0.0 ? cross(dir, right) : vec3(0.0, 1.0, 0.0);

	// At long range, preserve the top while moving the lower silhouette
	// into contact with the ground. Crop the buried part instead of
	// expanding a largely transparent quad down through the terrain.
	float groundRange = length(delta.xz);
	float skirt = 0.25 * smoothstep(1100.0, 2700.0, groundRange) * (1.0 - smoothstep(0.22, 0.76, dir.y));
	vUv = vec2(0.5 + position.x * 2.0 * uTreeHalfWidths[typeIdx], mix(skirt, 1.0, uv.y));
	float vertical = mix(aTreeShape.y, aTreeShape.x, max(0.0, dir.y) * max(0.0, dir.y));
	vWorldPos = worldCentre + frame.w * (right * (vUv.x - 0.5) * aTreeShape.x + up * position.y * vertical);
	vWorldPos.xz += vec2(s, c) * (vWorldPos.y - aTreeOrigin.y) * treeLean();
	if (dist < 1550.0) {
		vWorldPos.xz += crownSway(aTreeOrigin.xz, frame.w * aTreeShape.y, uv.y) * (1.0 - smoothstep(800.0, 1550.0, dist));
	}
	// Seat roots on the most distant, progressively coarser hill geometry.
	vWorldPos.y -= smoothstep(float(DETAIL_BLEND_END), 1500.0, groundRange) * 2.8;

	vec4 mvPosition = viewMatrix * vec4(vWorldPos, 1.0);
	vViewPosition = -mvPosition.xyz;
	gl_Position = projectionMatrix * mvPosition;
	#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
	// A light-facing shadow card intersects the camera-facing card through
	// the middle of the tree. Sample from the sun-facing envelope instead.
	vec4 worldPosition = vec4(vWorldPos + uLightDirection * (frame.w * aTreeShape.x * 0.15), 1.0);
	#pragma unroll_loop_start
	for (int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i++) {
		vDirectionalShadowCoord[i] = directionalShadowMatrix[i] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
}
