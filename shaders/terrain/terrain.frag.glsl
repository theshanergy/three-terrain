// Terrain tile fragment shader.
// Uses the same simple diffuse lighting model as the grass shader so both
// blend seamlessly where they meet. No PBR, no tone mapping, no IBL —
// everything output in the same linear space as the grass blades.

precision highp float;

#define HEIGHTMAP_SIZE (%%HEIGHTMAP_SIZE%%)

uniform vec3 sunColor;
uniform vec3 lightDir;
uniform vec3 fogColor;
uniform float fogDensity;

uniform sampler2D uHeightmap;
uniform sampler2D uDetailNoise;
uniform float uTerrainSize;
uniform float uTerrainHeightScale;
uniform vec2 uCoverageOrigin;
uniform float uCoverageSize;
uniform vec3 uCameraPos;

%%LAYER_UNIFORMS%%

varying vec3 vWorldPos;
varying vec2 vUv;

// Height-based texture blend (max-based).
// Uses texture height to sharpen transitions so e.g. rock peaks poke
// through grass and crevices fill first, instead of a smooth linear lerp.
// hA = height of accumulated surface, hB = height of incoming layer,
// blend = soft blend weight (0..1), contrast = sharpness (lower = sharper).
float heightBlend(float hA, float hB, float blend, float contrast) {
	float ha = hA + (1.0 - blend);
	float hb = hB + blend;
	float ma = max(ha, hb) - contrast;
	float ba = max(ha - ma, 0.0);
	float bb = max(hb - ma, 0.0);
	return bb / max(ba + bb, 0.001);
}

// Derive surface normal from the heightmap (central differences).
// Matches the grass vertex shader's getTerrainNormal exactly.
vec3 getTerrainNormal(vec2 hmUV) {
	float texelSize = 1.0 / HEIGHTMAP_SIZE;
	float worldStep = texelSize * uCoverageSize;
	float hL = texture2D(uHeightmap, hmUV + vec2(-texelSize, 0.0)).r * uTerrainHeightScale;
	float hR = texture2D(uHeightmap, hmUV + vec2( texelSize, 0.0)).r * uTerrainHeightScale;
	float hD = texture2D(uHeightmap, hmUV + vec2(0.0, -texelSize)).r * uTerrainHeightScale;
	float hU = texture2D(uHeightmap, hmUV + vec2(0.0,  texelSize)).r * uTerrainHeightScale;
	return normalize(vec3(
		-(hR - hL) / (2.0 * worldStep),
		1.0,
		-(hU - hD) / (2.0 * worldStep)
	));
}

void main() {
	// Compute terrain UV from world position relative to coverage window
	vec2 terrainUV = clamp((vWorldPos.xz - uCoverageOrigin) / uCoverageSize, 0.0, 1.0);

	// Sample erosion data: R=height, G=erosionOcclusion, B=grassCoverage, A=trees
	vec4 hmData = texture2D(uHeightmap, terrainUV);
	float erosion = clamp(hmData.g * 2.0 - 1.0 + 0.5, 0.0, 1.0);
	float grassCoverage = hmData.b;
	float trees = hmData.a * 2.0 - 1.0;

	// Detail noise for surface breakup (tiles at terrainSize)
	float breakup = texture2D(uDetailNoise, fract(vWorldPos.xz / uTerrainSize + 0.5)).x;

	// Normalized height and slope from heightmap-derived normal
	float normalizedHeight = vWorldPos.y / uTerrainHeightScale;
	vec3 terrainNormal = getTerrainNormal(terrainUV);
	float slopeAmount = 1.0 - terrainNormal.y;

	// Horizontal distance from camera (world units) for near-camera layer blending
	// Note: cameraPosition is not available in RawShaderMaterial, passed as uniform
	float cameraHorizDist = length(vWorldPos.xz - uCameraPos.xz);

	// --- Generated layer blend, sample, and composite ---
	%%LAYER_BODY%%

	// ---------------------------------------------------------------
	// Lighting — matches the grass shader's model exactly
	// ---------------------------------------------------------------

	// Use blended per-layer normal for lighting (includes texture detail)
	vec3 shadingNormal = normalize(fn);
	float diffuse = max(dot(shadingNormal, lightDir), 0.0);
	vec3 finalColor = fc * (sunColor * diffuse + 0.45);

	// ---------------------------------------------------------------
	// Fog — exponential-squared, same formula as grass fragment shader
	// ---------------------------------------------------------------
	float depth = gl_FragCoord.z / gl_FragCoord.w;
	float fogFactor = 1.0 - exp(-fogDensity * fogDensity * depth * depth);
	finalColor = mix(finalColor, fogColor, clamp(fogFactor, 0.0, 1.0));

	gl_FragColor = vec4(finalColor, 1.0);
}
