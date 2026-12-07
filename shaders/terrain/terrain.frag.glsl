// Terrain fragment shader for single-draw GPU-instanced quadtree terrain.
// Features:
// - Unified linear PBR/ACES Filmic color space with sRGB albedo textures
// - ORE-style rotated anti-tiling + independent coarse scale for crisp meadow/loam scans
// - Desert dunes, gritty desert slopes, sandstone cliffs, geological strata, alpine snow
// - ORE physically-based lighting (CSM + hemisphere + bounce), cloud shadows, rain wetness/puddles,
//   and analytic 3-layer aerial perspective matching the procedural sky dome.

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>

uniform vec3 uSunColor;
uniform vec3 uSunDirection;
uniform vec3 uBounceColor;
uniform float uHazeDensity;
uniform float uWaterLevel;

uniform sampler2D uHeightmapAtlas;
uniform sampler2D uNormalAtlas;
uniform sampler2D uDetailNoise;
uniform sampler2D uMeadowNoise;
uniform sampler2D uDesertSlopeAlbedo;
#ifdef USE_MACRO_SHADOW
uniform sampler2D uMacroShadow;
uniform vec3 uMacroShadowRect; // (originX, originZ, extent)
#endif
uniform float uTerrainSize;
uniform float uTerrainHeightScale;
%%LAYER_UNIFORMS%%

varying vec3 vWorldPos;
varying vec3 vRelPos;
varying vec2 vAtlasUv;
varying float vNormalizedHeight;

%%CLIMATE%%
%%AERIAL_PERSPECTIVE%%
%%CLOUD_SHADOW%%
%%WET_SURFACE%%

#define LUMA vec3(0.299, 0.587, 0.114)

// Exact ORE luminance-height blend: sharpens transitions so raised/bright texture
// features of the incoming layer appear first instead of a flat cross-fade.
float heightBlend(float hA, float hB, float blend, float contrast) {
	if (blend <= 0.001) return 0.0;
	if (blend >= 0.999) return 1.0;
	float ha = hA + (1.0 - blend);
	float hb = hB + blend;
	float ma = max(ha, hb) - contrast;
	float ba = max(ha - ma, 0.0);
	float bb = max(hb - ma, 0.0);
	return bb / max(ba + bb, 0.001);
}

// Irrational rotation matrices (~37 deg coarse, ~113 deg anti-tile) matching ORE
const mat2 MACRO_ROT = mat2(0.79863551, 0.60181502, -0.60181502, 0.79863551);
const mat2 ALT_ROT = mat2(-0.39430339, 0.91898033, -0.91898033, -0.39430339);

// Exact ORE dual-tap anti-tiled sampling for grass, loam, and dirt scans:
// luminance-height blends rotated near copies (preserving crisp blade contrast)
// and weaves in the rotated coarse tap over 14-260m.
vec3 sampleAntiTileAlbedo(
	sampler2D tex,
	vec2 worldXZ,
	float uvScale,
	float coarseScale,
	float farBlend,
	float midBlend,
	float altWeight,
	float breakup01,
	out float outAltMix
) {
	outAltMix = 0.0;
	vec3 col = texture2D(tex, (MACRO_ROT * worldXZ) * coarseScale).rgb;
	if (farBlend < 0.999) {
		vec3 nearC = texture2D(tex, worldXZ * uvScale).rgb;
		if (altWeight > 0.004) {
			vec3 altC = texture2D(tex, (ALT_ROT * worldXZ) * (uvScale * 0.783)).rgb;
			outAltMix = heightBlend(dot(nearC, LUMA), dot(altC, LUMA), altWeight, 0.22);
			nearC = mix(nearC, altC, outAltMix);
		}
		float midMix = clamp(farBlend + midBlend * (0.20 + 0.28 * breakup01), 0.0, 1.0);
		col = mix(nearC, col, midMix);
	}
	return col;
}

vec3 sampleAntiTileNormal(
	sampler2D tex,
	vec2 worldXZ,
	float uvScale,
	vec3 terrainNormal,
	float farBlend,
	float altMix
) {
	if (farBlend >= 0.999) return terrainNormal;
	vec3 ns = texture2D(tex, worldXZ * uvScale).xyz * 2.0 - 1.0;
	vec3 detailN = normalize(vec3(ns.x + terrainNormal.x, abs(ns.z) * terrainNormal.y, ns.y + terrainNormal.z));
	if (altMix > 0.004) {
		vec3 ans = texture2D(tex, (ALT_ROT * worldXZ) * (uvScale * 0.783)).xyz * 2.0 - 1.0;
		vec2 rotXY = vec2(ans.x * -0.39430339 + ans.y * 0.91898033, -ans.x * 0.91898033 + ans.y * -0.39430339);
		vec3 altN = normalize(vec3(rotXY.x + terrainNormal.x, abs(ans.z) * terrainNormal.y, rotXY.y + terrainNormal.z));
		detailN = normalize(mix(detailN, altN, altMix));
	}
	return normalize(mix(detailN, terrainNormal, farBlend));
}

// Non-anti-tiled sampling for desert dunes, beaches, rock cliffs, and snow.
// At far distances (macroW >= 0.99), takes a single rotated coarse tap to cut
// fragment texture bandwidth in half and prevent distant tiling shimmer.
vec3 sampleLayerAlbedo(
	sampler2D tex,
	vec2 worldXZ,
	float worldY,
	float uvScale,
	float coarseScale,
	float macroW,
	float cliffW
) {
	if (macroW >= 0.99) {
		return texture2D(tex, (MACRO_ROT * worldXZ) * coarseScale).rgb;
	}

	vec2 uvNear = worldXZ * uvScale;
	vec3 col = texture2D(tex, uvNear).rgb;

	if (cliffW > 0.01) {
		vec2 uvCliff = vec2((worldXZ.x + worldXZ.y) * 0.7071, worldY) * uvScale;
		col = mix(col, texture2D(tex, uvCliff).rgb, cliffW);
	}

	if (macroW > 0.01) {
		vec2 uvMacro = (MACRO_ROT * worldXZ) * coarseScale;
		col = mix(col, texture2D(tex, uvMacro).rgb, macroW);
	}
	return col;
}

vec3 sampleLayerNormal(sampler2D tex, vec2 uv, vec3 terrainNormal, float weight) {
	if (weight <= 0.001) return terrainNormal;
	vec3 ns = texture2D(tex, uv).xyz * 2.0 - 1.0;
	vec3 detailed = normalize(vec3(ns.x * 1.15 + terrainNormal.x, abs(ns.z) * terrainNormal.y, ns.y * 1.15 + terrainNormal.z));
	return normalize(mix(terrainNormal, detailed, weight));
}

void main() {
	vec4 hmData = texture2D(uHeightmapAtlas, vAtlasUv);
	vec4 nmData = texture2D(uNormalAtlas, vAtlasUv);

	float erosion = clamp(hmData.g * 2.0 - 0.5, 0.0, 1.0);
	float grassCoverage = hmData.b;
	float trees = hmData.a * 2.0 - 1.0;

	float cameraDist = length(vRelPos);
	float cameraHorizDist = length(vRelPos.xz);

	// Multi-scale detail noise for organic macro variation & ORE meadow breakup.
	// Beyond 1200m, skip near-only meadow noise fetches (anti-tile/puddles are inactive).
	vec2 detailUv1 = fract(vWorldPos.xz / uTerrainSize + 0.5);
	vec2 detailUv2 = fract((MACRO_ROT * vWorldPos.xz) / (uTerrainSize * 0.24) + 0.37);
	float breakup = texture2D(uDetailNoise, detailUv1).x;
	float macroNoise = texture2D(uDetailNoise, detailUv2).x;
	float microPatch = cameraDist < 4500.0
		? texture2D(uDetailNoise, fract(vWorldPos.xz / (uTerrainSize * 0.065) + vec2(0.19, 0.73))).x
		: 0.0;

	float meadowBreakup = 0.5;
	float bnoise = 0.0;
	float altNoise = 0.5;
	float macroMeadow = 0.0;
	if (cameraHorizDist < 1200.0) {
		meadowBreakup = texture2D(uMeadowNoise, puddleNoiseUv(vWorldPos.xz)).r;
		bnoise = meadowBreakup * 2.0 - 1.0;
		altNoise = texture2D(uMeadowNoise, vWorldPos.xz * (1.0 / 19.0)).r;
		macroMeadow = texture2D(uMeadowNoise, vWorldPos.xz * (1.0 / 620.0)).r * 2.0 - 1.0;
	}

	// Use un-dropped surface height so downward skirt vertices match surface biome/snow shading identically
	float normalizedHeight = vNormalizedHeight;
	float surfaceWorldY = normalizedHeight * uTerrainHeightScale;
	vec3 terrainNormal = normalize(nmData.xyz * 2.0 - 1.0);
	float slopeAmount = nmData.a;

	// ORE anti-tile & distance transitions (70-260m far, 14-95m mid, 55-105m alt)
	float farBlend = smoothstep(70.0, 260.0, cameraHorizDist);
	float midBlend = smoothstep(14.0, 95.0, cameraHorizDist);
	float altWeight = clamp((altNoise - 0.5) * 3.4 + 0.5, 0.0, 1.0)
		* (1.0 - smoothstep(55.0, 105.0, cameraHorizDist));

	// Smooth distance transitions for non-anti-tile layers (dunes, cliffs, snow).
	// Ramps cleanly to 1.0 over 900-2400m so distant fragments take a single coarse tap.
	float macroWeight = smoothstep(45.0, 320.0, cameraDist) * 0.65 + smoothstep(900.0, 2400.0, cameraDist) * 0.35;
	float detailNormalWeight = 1.0 - smoothstep(220.0, 620.0, cameraDist);
	float cliffWeight = smoothstep(0.20, 0.52, slopeAmount) * (1.0 - smoothstep(520.0, 1250.0, cameraDist));

	// Deterministic climate masks (exact match with heightmap compute shader)
	vec2 climateP = vWorldPos.xz / uTerrainSize + climateSeedOffset();
	float climateC = climateContinent(climateP).x;
	float climateM = climateMoisture(climateP).x;
	float climateO = climateOrogeny(climateP).x;
	float climateDry = climateDryW(climateM);
	float climateBeach = climateBeachW(climateP, climateM);
	float climateMountain = climateInlandW(climateC) * climateOrogenyW(climateO);

	float underwaterW = 1.0 - smoothstep(uWaterLevel - 2.0, uWaterLevel + 4.5, surfaceWorldY);
	float beachBiomeMask = clamp(max(underwaterW * 0.95, smoothstep(0.14, 0.52, climateBeach + breakup * 0.12)), 0.0, 1.0);
	float aridBiomeMask = smoothstep(0.28, -0.04, climateM + breakup * 0.22 + macroNoise * 0.12);
	float snowBiomeMask = mix(0.25, 1.0, smoothstep(-0.30, 0.06, climateM + breakup * 0.14));

	// --- Generated layer blend, sample, and composite ---
	%%LAYER_BODY%%

	// Mask for pure open dunes & smooth sandy beaches
	float heightAboveWater = surfaceWorldY - uWaterLevel;
	float mountainTransition = clamp(
		smoothstep(0.05, 0.48, climateMountain)
		+ smoothstep(0.05, 0.125, slopeAmount) * 0.85
		+ smoothstep(0.398, 0.438, normalizedHeight + breakup * 0.018) * 0.85,
		0.0, 1.0
	);
	float openDuneW = aridBiomeMask * smoothstep(0.04, -0.18, climateM)
		* (1.0 - grassCoverage) * (1.0 - mountainTransition);
	float smoothBeachW = beachBiomeMask * (1.0 - smoothstep(10.0, 48.0, heightAboveWater))
		* (1.0 - grassCoverage) * (1.0 - smoothstep(0.08, 0.18, slopeAmount));
	float cleanSandMask = clamp(max(openDuneW, smoothBeachW), 0.0, 1.0);

	// Gritty weathered desert scree/alluvial slope texture where dunes climb mountain foothills
	float desertSlopeW = aridBiomeMask * (1.0 - grassCoverage) * mountainTransition
		* (1.0 - smoothstep(0.20, 0.34, slopeAmount))
		* smoothstep(uWaterLevel + 6.0, uWaterLevel + 28.0, surfaceWorldY);
	if (desertSlopeW > 0.01) {
		vec3 grittySlope = cameraDist < 6500.0
			? sampleLayerAlbedo(uDesertSlopeAlbedo, vWorldPos.xz, surfaceWorldY, 0.022, 0.022 * 0.21, macroWeight, cliffWeight * 0.4) * vec3(0.92, 0.84, 0.72)
			: vec3(0.42, 0.35, 0.26);
		float climbBlend = clamp(desertSlopeW * (0.72 + breakup * 0.25), 0.0, 0.92);
		fc = mix(fc, grittySlope, climbBlend);
		fn = normalize(mix(fn, terrainNormal, climbBlend * 0.55));
	}

	// Distant evergreen forest canopy tone: seamlessly takes over from fading tree impostors
	// beyond ~2.2-4.6 km so far forested valleys and mountain ridges keep rich dark-pine depth
	// all the way to the horizon at zero vegetation instance cost.
	float farCanopyDist = smoothstep(2200.0, 4600.0, cameraDist);
	if (farCanopyDist > 0.005) {
		float canopySuitability = smoothstep(0.08, 0.72, trees)
			* smoothstep(0.32, 0.72, grassCoverage)
			* smoothstep(0.364, 0.372, normalizedHeight)
			* smoothstep(0.492, 0.452, normalizedHeight)
			* (1.0 - smoothstep(0.08, 0.22, slopeAmount));
		float canopyWeight = canopySuitability * farCanopyDist;
		if (canopyWeight > 0.005) {
			float canopyVar = 0.84 + 0.32 * clamp(macroNoise * 0.5 + 0.5, 0.0, 1.0);
			vec3 coniferCanopy = vec3(0.072, 0.118, 0.056) * canopyVar;
			fc = mix(fc, coniferCanopy, canopyWeight * 0.72);
		}
	}

	// Organic multi-scale tonal variation:
	// - Meadows/soil use ORE's crisp 19m/64m/620m luminance modulation (preserving rich meadow chroma)
	// - Rock/cliffs/foothills retain painterly warm-cool geological variation
	// - Open sand dunes & beaches stay spotless and silky
	float meadowToneMask = grassCoverage * (1.0 - smoothstep(0.20, 0.32, slopeAmount)) * (1.0 - cleanSandMask);
	float oreMottle = 1.0 + bnoise * 0.14 + macroMeadow * 0.08 + (altNoise - 0.5) * 0.10;
	float macro01 = clamp(macroNoise * 0.5 + 0.5, 0.0, 1.0);
	float micro01 = clamp(microPatch * 0.5 + 0.5, 0.0, 1.0);
	vec3 warmCoolShift = mix(vec3(0.90, 0.95, 1.02), vec3(1.10, 1.04, 0.90), macro01);
	float patchTone = mix(0.90, 1.10, micro01);
	float nonMeadowStrength = mix(0.36, 0.06, cleanSandMask) * (1.0 - meadowToneMask);
	vec3 geoMod = mix(vec3(1.0), warmCoolShift * patchTone, nonMeadowStrength)
		* (1.0 + breakup * mix(0.14, 0.025, cleanSandMask) * (1.0 - meadowToneMask));
	fc *= mix(geoMod, vec3(oreMottle), meadowToneMask);

	// Biome-coherent sandstone desert cliffs & cool alpine scree shading
	float exposedRockMask = smoothstep(0.09, 0.24, slopeAmount);
	if (exposedRockMask * climateDry > 0.01) {
		vec3 sandstoneRock = fc * vec3(1.48, 1.12, 0.82) + vec3(0.032, 0.020, 0.010);
		fc = mix(fc, sandstoneRock, exposedRockMask * climateDry * 0.82);
	}
	float desertFoothillW = climateDry * (1.0 - grassCoverage) * mountainTransition * (1.0 - exposedRockMask * 0.45);
	if (desertFoothillW > 0.01) {
		float screeVar = mix(0.82, 1.08, clamp(erosion * 0.70 + micro01 * 0.30, 0.0, 1.0));
		fc *= mix(vec3(1.0), vec3(1.03, 0.94, 0.82) * screeVar, desertFoothillW * 0.55);
	}
	float alpineScreeMask = smoothstep(0.45, 0.50, normalizedHeight + breakup * 0.02)
		* (1.0 - grassCoverage) * (1.0 - aridBiomeMask) * (1.0 - smoothstep(0.50, 0.55, normalizedHeight));
	if (alpineScreeMask > 0.01) {
		float lum = dot(fc, vec3(0.299, 0.587, 0.114));
		vec3 coolScree = vec3(lum * 0.94, lum * 0.97, lum * 1.03);
		fc = mix(fc, coolScree, alpineScreeMask * 0.65);
	}

	// Warm sun-baked golden-olive tint along semi-arid steppe meadows bordering deserts
	float steppeTintW = smoothstep(0.26, -0.08, climateM) * grassCoverage;
	if (steppeTintW > 0.01) {
		fc *= mix(vec3(1.0), vec3(1.13, 1.03, 0.78), steppeTintW * 0.48);
	}

	// Subtle horizontal geological strata on steep rock slopes (near/mid only)
	float strataMask = cameraDist < 5000.0 ? smoothstep(0.16, 0.42, slopeAmount) : 0.0;
	if (strataMask > 0.01) {
		float strataWave = sin(surfaceWorldY * 0.14 + breakup * 5.2 + macroNoise * 2.4) * 0.5 + 0.5;
		float fineStrata = sin(surfaceWorldY * 0.42 - breakup * 3.1) * 0.5 + 0.5;
		float strataTone = mix(0.82, 1.14, strataWave * 0.7 + fineStrata * 0.3);
		fc *= mix(1.0, strataTone, strataMask * 0.55);
	}

	float drySandMask = cleanSandMask * smoothstep(0.5, 5.5, heightAboveWater);

	// Wet shoreline darkening right above and below waterline (near/mid only)
	float wetBand = cameraDist < 3500.0
		? (1.0 - smoothstep(0.0, 3.2 + breakup * 1.2, heightAboveWater)) * smoothstep(-14.0, -0.5, heightAboveWater)
		: 0.0;
	fc *= mix(1.0, 0.62, wetBand);

	// Weather rain wetness & flat-ground puddle pooling (skipped on snow, underwater, & far horizon)
	float snowMask = smoothstep(0.48, 0.55, normalizedHeight) * (1.0 - smoothstep(0.18, 0.36, slopeAmount)) * snowBiomeMask;
	float weatherWet = cameraHorizDist < 1200.0
		? uWetRoad * smoothstep(0.0, 1.5, heightAboveWater) * (1.0 - snowMask)
		: 0.0;
	float puddlePools = 0.0;
	if (weatherWet > 0.005) {
		puddlePools = weatherWet * puddleFlatness(terrainNormal.y) * puddlePatch(meadowBreakup) * (1.0 - cleanSandMask * 0.7);
		fc *= 1.0 - weatherWet * (0.24 + 0.21 * puddlePools);
		fn = normalize(mix(fn, terrainNormal, puddlePools * 0.70));
	}

	// ---------------------------------------------------------------
	// Lighting — Three.js Lambert/Hemisphere + CSM + full ORE bounce & cloud shadows
	// ---------------------------------------------------------------
	vec3 worldNormal = normalize(fn);
	vec3 normal = normalize(mat3(viewMatrix) * worldNormal);

	LambertMaterial material;
	material.diffuseColor = fc;
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	float cShadow = cameraDist < 18000.0 ? cloudShadow(vWorldPos, uApSunDir, uMeadowNoise) : 1.0;
	float tShadow = 1.0;
	#ifdef USE_MACRO_SHADOW
	{
		vec2 macroUv = (vWorldPos.xz - uMacroShadowRect.xy) / uMacroShadowRect.z;
		if (macroUv.x > 0.0 && macroUv.x < 1.0 && macroUv.y > 0.0 && macroUv.y < 1.0) {
			tShadow = texture2D(uMacroShadow, macroUv).r;
		}
	}
	#endif
	float directVis = cShadow * tShadow;
	reflectedLight.directDiffuse *= directVis;

	// Emphasize geological crevice relief on steep eroded rock/slopes while
	// keeping rolling meadows and open dunes luminous and true to ORE's exposure
	float aoRelief = (1.0 - cleanSandMask * 0.85) * mix(0.24, 1.0, smoothstep(0.05, 0.22, slopeAmount));
	float creviceAO = mix(1.0, mix(0.72, 1.10, erosion), aoRelief);
	float cavityDarken = mix(1.0, mix(0.84, 1.05, erosion), aoRelief);

	vec3 finalColor = reflectedLight.directDiffuse * cavityDarken
		+ (reflectedLight.indirectDiffuse + fc * uBounceColor) * creviceAO;

	// Physically-motivated specular sheen: wet shoreline, dunes, snow, & rain puddles (near/mid only)
	if (cameraDist < 5500.0) {
		vec3 viewDir = normalize(-vRelPos);
		vec3 sunDirN = normalize(uSunDirection);
		vec3 halfVec = normalize(sunDirN + viewDir);
		float ndoth = max(dot(worldNormal, halfVec), 0.0);
		float ndotl = max(dot(worldNormal, sunDirN), 0.0);
		float fresnel = pow(1.0 - max(dot(worldNormal, viewDir), 0.0), 4.0);

		float wetSpec = pow(ndoth, 96.0) * wetBand * ndotl * (0.35 + 0.85 * fresnel);
		float duneSheen = pow(ndoth, 18.0) * drySandMask * ndotl * (0.06 + 0.14 * fresnel);
		float snowSheen = pow(ndoth, 36.0) * snowMask * ndotl * (0.12 + 0.25 * fresnel);
		finalColor += uSunColor * directVis * (wetSpec * 0.85 + duneSheen * 0.32 + snowSheen * 0.55);

		if (weatherWet > 0.005) {
			float wFresnel = wetFresnel(worldNormal, viewDir);
			vec3 rainSky = wetSkyColor(uApSkyE * 2.2);
			float sheenAmt = weatherWet * (0.14 + 0.62 * puddlePools) * wFresnel;
			finalColor = mix(finalColor, rainSky, clamp(sheenAmt, 0.0, 0.72));
		}
	}

	// ---------------------------------------------------------------
	// ORE Analytic 3-layer Aerial Perspective (Rayleigh + Mie + Haze)
	// ---------------------------------------------------------------
	vec3 apInscatter;
	vec3 apT = aerialPerspective(vWorldPos, cameraPosition, uHazeDensity, apInscatter);
	finalColor = finalColor * apT + apInscatter;

	gl_FragColor = vec4(finalColor, 1.0);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
