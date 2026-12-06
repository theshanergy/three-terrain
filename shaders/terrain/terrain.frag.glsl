// Terrain fragment shader for single-draw GPU-instanced quadtree terrain.
// Features:
// - Single-tap baked normal + slope lookup from companion normalAtlas (replaces 4× Float32 height taps)
// - Live-uniform layer blending with branch early-out for zero-weight layers
// - Dual-scale rotated anti-tiling + slope-aware cliff projection
// - Erosion crevice ambient occlusion + Three.js Lambert/CSM lighting + sun-inscattered aerial fog

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>

uniform vec3 sunColor;
uniform vec3 sunDirection;
uniform vec3 fogColor;
uniform float fogDensity;

uniform sampler2D uHeightmapAtlas;
uniform sampler2D uNormalAtlas;
uniform sampler2D uDetailNoise;
uniform float uTerrainSize;
uniform float uTerrainHeightScale;
%%LAYER_UNIFORMS%%

varying vec3 vWorldPos;
varying vec2 vAtlasUv;

// Clean height-based texture blend with exact 0 and 1 endpoints so inactive layers never ghost-bleed.
float heightBlend(float hA, float hB, float blend, float contrast) {
	if (blend <= 0.001) return 0.0;
	if (blend >= 0.999) return 1.0;
	float ha = hA * 0.5 + (1.0 - blend);
	float hb = hB * 0.5 + blend;
	float ma = max(ha, hb) - contrast;
	float ba = max(ha - ma, 0.0);
	float bb = max(hb - ma, 0.0);
	return bb / max(ba + bb, 0.001);
}

// Rotated macro-scale UV matrix (37 deg) to break up distant texture tiling
const mat2 MACRO_ROT = mat2(0.7986, -0.6018, 0.6018, 0.7986);

vec3 sampleLayerAlbedo(sampler2D tex, vec2 worldXZ, float worldY, float uvScale, float macroW, float cliffW) {
	vec2 uvNear = worldXZ * uvScale;
	vec3 col = texture2D(tex, uvNear).rgb;

	if (cliffW > 0.01) {
		vec2 uvCliff = vec2((worldXZ.x + worldXZ.y) * 0.7071, worldY) * uvScale;
		col = mix(col, texture2D(tex, uvCliff).rgb, cliffW);
	}

	if (macroW > 0.01) {
		vec2 uvMacro = (MACRO_ROT * worldXZ) * (uvScale * 0.23);
		col = mix(col, texture2D(tex, uvMacro).rgb, macroW);
	}
	return col;
}

vec3 sampleLayerNormal(sampler2D tex, vec2 uv, vec3 terrainNormal, float weight) {
	if (weight <= 0.001) return terrainNormal;
	vec3 ns = texture2D(tex, uv).xyz * 2.0 - 1.0;
	vec3 detailed = normalize(vec3(ns.x + terrainNormal.x, abs(ns.z) * terrainNormal.y, ns.y + terrainNormal.z));
	return normalize(mix(terrainNormal, detailed, weight));
}

void main() {
	vec4 hmData = texture2D(uHeightmapAtlas, vAtlasUv);
	vec4 nmData = texture2D(uNormalAtlas, vAtlasUv);

	float erosion = clamp(hmData.g * 2.0 - 0.5, 0.0, 1.0);
	float grassCoverage = hmData.b;
	float trees = hmData.a * 2.0 - 1.0;

	// Detail noise for surface breakup (tiles at terrainSize)
	float breakup = texture2D(uDetailNoise, fract(vWorldPos.xz / uTerrainSize + 0.5)).x;

	float normalizedHeight = vWorldPos.y / uTerrainHeightScale;
	vec3 terrainNormal = normalize(nmData.xyz * 2.0 - 1.0);
	float slopeAmount = nmData.a;

	vec3 camToFrag = vWorldPos - cameraPosition;
	// True 3D camera distance so high-altitude flight never drags near-ground rings underneath the camera
	float cameraDist = length(camToFrag);

	// Smooth distance fades eliminate circular rings while skipping micro-normal fetches beyond 620m
	float macroWeight = smoothstep(80.0, 480.0, cameraDist) * 0.48;
	float detailNormalWeight = 1.0 - smoothstep(220.0, 620.0, cameraDist);
	float cliffWeight = smoothstep(0.24, 0.56, slopeAmount) * (1.0 - smoothstep(450.0, 950.0, cameraDist));

	// --- Generated layer blend, sample, and composite ---
	%%LAYER_BODY%%

	// ---------------------------------------------------------------
	// Lighting — Three.js Lambert pipeline with CSM cascade shadows
	// ---------------------------------------------------------------
	vec3 normal = normalize(mat3(viewMatrix) * normalize(fn));

	LambertMaterial material;
	material.diffuseColor = fc;
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	// Subtle erosion crevice ambient occlusion adds gully depth and ridge definition
	float creviceAO = mix(0.76, 1.12, erosion);
	vec3 finalColor = reflectedLight.directDiffuse
		+ reflectedLight.indirectDiffuse * creviceAO
		+ fc * sunColor * (0.45 * creviceAO);

	// ---------------------------------------------------------------
	// Aerial perspective fog — exponential-squared with sun forward-inscattering.
	// Uses true Euclidean view distance (length(vViewPosition)) instead of gl_FragCoord.z/w
	// so fog remains accurate under the water mirror camera's oblique near clip plane.
	// ---------------------------------------------------------------
	float depth = length(vViewPosition);
	float fogFactor = 1.0 - exp(-fogDensity * fogDensity * depth * depth);
	vec3 viewDir = normalize(camToFrag);
	float sunScatter = pow(max(dot(viewDir, normalize(sunDirection)), 0.0), 6.0);
	vec3 aerialFogColor = fogColor + sunColor * sunScatter * 0.22;
	finalColor = mix(finalColor, aerialFogColor, clamp(fogFactor, 0.0, 1.0));

	gl_FragColor = vec4(finalColor, 1.0);

	#include <tonemapping_fragment>
}
