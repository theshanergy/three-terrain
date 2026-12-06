// Lightweight 1-tap shadow depth vertex shader for multi-angle tree impostors.
// Orients each 2-triangle card toward the directional light camera so shadow maps
// receive true sun-angle-matched pine silhouettes.

#define IMPOSTOR_TYPES %%IMPOSTOR_TYPES%%
#define COLUMNS (%%COLUMNS%%)
#define ELEVATIONS (%%ELEVATIONS%%)
#define ELEV_STEP (%%ELEV_STEP%%)
#define ELEV_MAX (%%ELEV_MAX%%)
#define U_MIN (%%U_MIN%%)
#define U_MAX (%%U_MAX%%)

attribute vec3 aTreeOrigin;
attribute vec4 aTreeShape;

uniform vec4 uTreeFrames[IMPOSTOR_TYPES];

varying vec2 vUv;
varying vec2 vAtlasCell;

void main() {
	vec3 root = (modelMatrix * vec4(aTreeOrigin, 1.0)).xyz;
	int typeIdx = int(aTreeShape.w + 0.5);
	vec4 frame = uTreeFrames[typeIdx];

	float s = sin(aTreeShape.z);
	float c = cos(aTreeShape.z);
	vec3 centre = frame.xyz * vec3(aTreeShape.x, aTreeShape.y, aTreeShape.x);
	centre.xz = mat2(c, -s, s, c) * centre.xz;
	vec3 worldCentre = root + centre;

	vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
	vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
	vec3 dir = isOrthographic ? cross(right, up) : normalize(cameraPosition - worldCentre);
	vec3 localDir = vec3(c * dir.x - s * dir.z, dir.y, s * dir.x + c * dir.z);

	float az = mod(floor(atan(localDir.x, localDir.z) / 6.28318530718 * COLUMNS + COLUMNS + 0.5), COLUMNS);
	float el = clamp(floor(asin(clamp(localDir.y, 0.0, 1.0)) / ELEV_STEP + 0.5), 0.0, ELEV_MAX);
	vAtlasCell = vec2(az, floor(aTreeShape.w + 0.5) * ELEVATIONS + el);

	float verticalScale = mix(aTreeShape.y, aTreeShape.x, dir.y * dir.y);
	vUv = vec2(mix(U_MIN, U_MAX, uv.x), uv.y);
	vec3 worldPos = worldCentre + frame.w * (right * (vUv.x - 0.5) * aTreeShape.x + up * position.y * verticalScale);
	gl_Position = projectionMatrix * (viewMatrix * vec4(worldPos, 1.0));
}
