// GPU-driven instanced water vertex shader.
// Displaces a shared unit-grid water plane with Nyquist-safe Gerstner waves damped by
// heightmap-atlas depth, tile size, and camera distance so adjacent LOD tiles stay watertight.

#define PI 3.14159265358979

attribute vec4 aTileRect;  // (minX - camX, minZ - camZ, tileSize, 0)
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
uniform vec3 eye;
uniform vec3 uCamPos;

varying vec4 vMirrorCoord;
varying vec2 vWorldXZ;
varying vec2 vAtlasUv;
varying float vCameraDistance;
varying vec3 vWaterWorldPosition;
varying float vWaveCrest;

vec3 GerstnerWave(vec4 wave, vec2 xz, float waveScale, float xzScale) {
	if (waveScale <= 0.0001) return vec3(0.0);
	float steepness = wave.z * waveScale;
	float wavelength = wave.w;
	float k = 2.0 * PI / wavelength;
	float c = sqrt(9.8 / k);
	vec2 d = normalize(wave.xy);
	float f = k * (dot(d, xz) - c * time);
	float a = steepness / k;

	return vec3(
		d.x * (a * cos(f)) * xzScale,
		a * sin(f),
		d.y * (a * cos(f)) * xzScale
	);
}

void main() {
	vec2 uv = position.xz;
	vec2 relXZ = aTileRect.xy + uv * aTileRect.z;
	vec2 worldXZ = relXZ + uCamPos.xz;
	vec2 atlasUv = aAtlasRect.xy + uv * aAtlasRect.z;

	float terrainH = texture2D(uHeightmapAtlas, atlasUv).r * uTerrainHeightScale;
	float vertDepth = max(0.0, uWaterLevel - terrainH);

	float depthScale = smoothstep(shorelineDepthThreshold, shallowDepthThreshold, vertDepth);
	depthScale = depthScale * depthScale * (3.0 - 2.0 * depthScale);

	// Watertight LOD wave damping: smoothly fade vertex wave displacement before tile spacing
	// approaches each wave's Nyquist limit, and fade at distance where normal maps carry wave detail.
	float tileSpacing = aTileRect.z / 16.0;
	vec3 flatRelPos = vec3(relXZ.x, uWaterLevel - uCamPos.y, relXZ.y);
	float camDist = length(flatRelPos);
	float distWaveFade = 1.0 - smoothstep(140.0, 440.0, camDist);

	float scaleA = depthScale * distWaveFade * (1.0 - smoothstep(10.0, 24.0, tileSpacing));
	float scaleB = depthScale * distWaveFade * (1.0 - smoothstep(5.0, 12.0, tileSpacing));
	float scaleC = depthScale * distWaveFade * (1.0 - smoothstep(2.5, 6.0, tileSpacing));

	// Keep tile boundary vertices strictly vertically aligned (zero horizontal gap opening across LOD borders)
	float edgeDist = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
	float xzFade = smoothstep(0.0, 0.14, edgeDist);

	vec3 waveDisp = GerstnerWave(waveA, worldXZ, scaleA, xzFade)
		+ GerstnerWave(waveB, worldXZ, scaleB, xzFade)
		+ GerstnerWave(waveC, worldXZ, scaleC, xzFade);

	// Gently pin tile edges to flat water height once beyond ultra-near LOD so coarse/fine seams vanish
	float edgePin = mix(1.0, smoothstep(0.0, 0.08, edgeDist), smoothstep(48.0, 140.0, aTileRect.z));
	waveDisp *= edgePin;

	vec3 relPos = flatRelPos + waveDisp;
	vec3 viewPos = mat3(viewMatrix) * relPos;
	vec4 worldPos = vec4(relPos + uCamPos, 1.0);

	vWorldXZ = worldXZ;
	vAtlasUv = atlasUv;
	vWaterWorldPosition = worldPos.xyz;
	vMirrorCoord = textureMatrix * worldPos;
	vCameraDistance = length(viewPos);
	vWaveCrest = clamp(waveDisp.y * 0.45 + 0.5, 0.0, 1.0);

	gl_Position = projectionMatrix * vec4(viewPos, 1.0);
}
