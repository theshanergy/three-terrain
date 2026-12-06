// GPU-driven instanced water vertex shader.
// Displaces a shared unit-grid water plane with Gerstner waves damped by
// heightmap-atlas depth, computing planar mirror projection coordinates.

#define PI 3.14159265358979

attribute vec4 aTileRect;  // (minX, minZ, tileSize, 0)
attribute vec4 aAtlasRect; // (atlasUvOriginX, atlasUvOriginY, atlasUvSpan, 0)

uniform sampler2D uHeightmapAtlas;
uniform float uTerrainHeightScale;
uniform float uWaterLevel;
uniform mat4 textureMatrix;
uniform float time;
uniform vec4 waveA;
uniform vec4 waveB;
uniform vec4 waveC;
uniform float shorelineDepthThreshold;
uniform float shallowDepthThreshold;

varying vec4 vMirrorCoord;
varying vec2 vWorldXZ;
varying vec2 vAtlasUv;
varying float vCameraDistance;
varying vec3 vWaterWorldPosition;

vec3 GerstnerWave(vec4 wave, vec2 xz, float waveScale) {
	float steepness = wave.z * waveScale;
	float wavelength = wave.w;
	float k = 2.0 * PI / wavelength;
	float c = sqrt(9.8 / k);
	vec2 d = normalize(wave.xy);
	float f = k * (dot(d, xz) - c * time);
	float a = steepness / k;

	return vec3(
		d.x * (a * cos(f)),
		a * sin(f),
		d.y * (a * cos(f))
	);
}

void main() {
	vec2 uv = position.xz;
	vec2 worldXZ = aTileRect.xy + uv * aTileRect.z;
	vec2 atlasUv = aAtlasRect.xy + uv * aAtlasRect.z;

	float terrainH = texture2D(uHeightmapAtlas, atlasUv).r * uTerrainHeightScale;
	float vertDepth = max(0.0, uWaterLevel - terrainH);

	float waveScale = smoothstep(shorelineDepthThreshold, shallowDepthThreshold, vertDepth);
	waveScale = waveScale * waveScale * (3.0 - 2.0 * waveScale);

	vec3 waveDisp = GerstnerWave(waveA, worldXZ, waveScale)
		+ GerstnerWave(waveB, worldXZ, waveScale)
		+ GerstnerWave(waveC, worldXZ, waveScale);

	vec3 displacedPos = vec3(worldXZ.x, uWaterLevel, worldXZ.y) + waveDisp;
	vec4 worldPos = modelMatrix * vec4(displacedPos, 1.0);
	vec4 mvPosition = viewMatrix * worldPos;

	vWorldXZ = worldXZ;
	vAtlasUv = atlasUv;
	vWaterWorldPosition = worldPos.xyz;
	vMirrorCoord = textureMatrix * worldPos;
	vCameraDistance = length(mvPosition.xyz);

	gl_Position = projectionMatrix * mvPosition;
}
