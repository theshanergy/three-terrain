// Terrain tile fragment shader.
// Uses Three.js standard Lambert lighting with CSM cascade shadow maps.

#define HEIGHTMAP_SIZE (%%HEIGHTMAP_SIZE%%)

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>

uniform vec3 sunColor;
uniform vec3 fogColor;
uniform float fogDensity;

uniform sampler2D uHeightmap;
uniform sampler2D uDetailNoise;
uniform float uTerrainSize;
uniform float uTerrainHeightScale;
uniform vec2 uCoverageOrigin;
uniform float uCoverageSize;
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

%%TERRAIN_NORMAL%%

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
	float cameraHorizDist = length(vWorldPos.xz - cameraPosition.xz);

	// --- Generated layer blend, sample, and composite ---
	%%LAYER_BODY%%

	// ---------------------------------------------------------------
	// Lighting — Three.js Lambert pipeline with CSM cascade shadows
	// ---------------------------------------------------------------
	// Transform blended world-space normal to view space for Three.js lighting
	vec3 normal = normalize(mat3(viewMatrix) * normalize(fn));

	LambertMaterial material;
	material.diffuseColor = fc;
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	vec3 finalColor = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + fc * sunColor * 0.45;

	// ---------------------------------------------------------------
	// Fog — exponential-squared, same formula as grass fragment shader
	// ---------------------------------------------------------------
	float depth = gl_FragCoord.z / gl_FragCoord.w;
	float fogFactor = 1.0 - exp(-fogDensity * fogDensity * depth * depth);
	finalColor = mix(finalColor, fogColor, clamp(fogFactor, 0.0, 1.0));

	gl_FragColor = vec4(finalColor, 1.0);

	#include <tonemapping_fragment>
}
