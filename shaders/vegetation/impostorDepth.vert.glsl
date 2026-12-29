// Light-facing, single-view canopy silhouettes for directional shadow maps.
#define IMPOSTOR_TYPES %%IMPOSTOR_TYPES%%
#define COLUMNS (%%COLUMNS%%)
#define ELEVATIONS (%%ELEVATIONS%%)
#define ELEV_STEP (%%ELEV_STEP%%)
#define ELEV_MAX (%%ELEV_MAX%%)

attribute vec3 aTreeOrigin;
attribute vec4 aTreeShape;
uniform vec4 uTreeFrames[IMPOSTOR_TYPES];
uniform float uTreeHalfWidths[IMPOSTOR_TYPES];
varying vec2 vUv;
varying vec3 vAtlasCell;
%%COHORT%%

void main() {
	int typeIdx = int(aTreeShape.w);
	float coverage = recruitCoverage();
	if (typeIdx >= IMPOSTOR_TYPES || coverage <= 0.24) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	vec4 frame = uTreeFrames[typeIdx];
	float width = abs(aTreeShape.x);
	float s = sin(aTreeShape.z), c = cos(aTreeShape.z);
	vec3 centre = frame.xyz * vec3(width, aTreeShape.y, width);
	centre.xz = mat2(c, -s, s, c) * centre.xz;
	vec3 dir = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
	vec3 right = abs(dir.y) < 0.99999 ? normalize(vec3(dir.z, 0.0, -dir.x)) : vec3(c, 0.0, -s);
	vec3 up = cross(dir, right);

	vec3 localDir = vec3(c * dir.x - s * dir.z, dir.y, s * dir.x + c * dir.z);
	float az = mod(floor(atan(localDir.x, localDir.z) / 6.28318530718 * COLUMNS + COLUMNS + 0.5), COLUMNS);
	float el = clamp(floor(asin(clamp(localDir.y, 0.0, 1.0)) / ELEV_STEP + 0.5), 0.0, ELEV_MAX);
	vAtlasCell = vec3(az, float(typeIdx) * ELEVATIONS + el, coverage);

	float vertical = mix(aTreeShape.y, width, dir.y * dir.y);
	vUv = vec2(0.5 + position.x * 2.0 * uTreeHalfWidths[typeIdx], uv.y);
	vec3 worldPos = aTreeOrigin + centre + frame.w * (right * (vUv.x - 0.5) * width + up * position.y * vertical);
	worldPos.xz += vec2(s, c) * (worldPos.y - aTreeOrigin.y) * treeLean();
	gl_Position = projectionMatrix * (viewMatrix * vec4(worldPos, 1.0));
}
