// Terrain fragment shader for single-draw GPU-instanced quadtree terrain.
// Features:
// - Unified linear PBR/ACES Filmic color space with sRGB albedo textures
// - Single-tap baked normal + slope lookup from companion normalAtlas
// - Dual-scale rotated anti-tiling, slope-aware cliff & strata projection
// - Wet shoreline darkening & specular glint, mossy forest understory grounding
// - Erosion crevice AO + physically balanced CSM/hemisphere lighting + height-aware aerial perspective

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>

uniform vec3 sunColor;
uniform vec3 sunDirection;
uniform vec3 skyColor;
uniform vec3 fogColor;
uniform float fogDensity;
uniform float uWaterLevel;

uniform sampler2D uHeightmapAtlas;
uniform sampler2D uNormalAtlas;
uniform sampler2D uDetailNoise;
uniform sampler2D uDesertSlopeAlbedo;
uniform float uTerrainSize;
uniform float uTerrainHeightScale;
%%LAYER_UNIFORMS%%

varying vec3 vWorldPos;
varying vec2 vAtlasUv;

%%CLIMATE%%
%%ATMOSPHERE%%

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
		vec2 uvMacro = (MACRO_ROT * worldXZ) * (uvScale * 0.21);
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

	// Multi-scale detail noise for organic macro variation & breakup (eliminates smooth mid-range plains)
	vec2 detailUv1 = fract(vWorldPos.xz / uTerrainSize + 0.5);
	vec2 detailUv2 = fract((MACRO_ROT * vWorldPos.xz) / (uTerrainSize * 0.24) + 0.37);
	vec2 detailUv3 = fract(vWorldPos.xz / (uTerrainSize * 0.065) + vec2(0.19, 0.73));
	float breakup = texture2D(uDetailNoise, detailUv1).x;
	float macroNoise = texture2D(uDetailNoise, detailUv2).x;
	float microPatch = texture2D(uDetailNoise, detailUv3).x;

	float normalizedHeight = vWorldPos.y / uTerrainHeightScale;
	vec3 terrainNormal = normalize(nmData.xyz * 2.0 - 1.0);
	float slopeAmount = nmData.a;

	vec3 camToFrag = vWorldPos - cameraPosition;
	float cameraDist = length(camToFrag);

	// Smooth distance transitions for anti-tiling and normal detail
	float macroWeight = smoothstep(65.0, 420.0, cameraDist) * 0.52;
	float detailNormalWeight = 1.0 - smoothstep(260.0, 720.0, cameraDist);
	float cliffWeight = smoothstep(0.20, 0.52, slopeAmount) * (1.0 - smoothstep(520.0, 1250.0, cameraDist));

	// Deterministic climate masks (exact match with heightmap compute shader)
	vec2 climateP = vWorldPos.xz / uTerrainSize + climateSeedOffset();
	float climateC = climateContinent(climateP).x;
	float climateM = climateMoisture(climateP).x;
	float climateO = climateOrogeny(climateP).x;
	float climateDry = climateDryW(climateM);
	float climateHumid = climateHumidW(climateM);
	float climateBeach = climateBeachW(climateP, climateM);
	float climateMountain = climateInlandW(climateC) * climateOrogenyW(climateO);

	// Natural sandy beach mask: seafloor stays sandy for bright turquoise shallows;
	// above water, mask opens strictly wider than heightmap's beachSetback so every
	// coastal beach transition blends directly into grass with zero mud gap.
	float underwaterW = 1.0 - smoothstep(uWaterLevel - 2.0, uWaterLevel + 4.5, vWorldPos.y);
	float beachBiomeMask = clamp(max(underwaterW * 0.95, smoothstep(0.14, 0.52, climateBeach + breakup * 0.12)), 0.0, 1.0);

	// Desert/dune sand mask: covers arid dunes AND the full steppe transition
	// underneath sparse grass (so dunes blend directly into golden steppe with zero
	// exposed mud strip), while staying 0 in humid forests and alpine mountains.
	float aridBiomeMask = smoothstep(0.28, -0.04, climateM + breakup * 0.22 + macroNoise * 0.12);

	// Keep snowline higher in hyper-arid desert interiors so dry mesas stay sandstone
	float snowBiomeMask = mix(0.25, 1.0, smoothstep(-0.30, 0.06, climateM + breakup * 0.14));

	// --- Generated layer blend, sample, and composite ---
	%%LAYER_BODY%%

	// Mask for pure open dunes & smooth sandy beaches (keeps them spotless like
	// 4x4builder). As dunes transition and climb up into desert mountains or steep
	// foothills, cleanSandMask drops back to 0 so gritty weathered desert slopes,
	// rocky sandstone contrast, and full erosion gully AO return naturally.
	float heightAboveWater = vWorldPos.y - uWaterLevel;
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

	// Gritty weathered desert scree/alluvial slope texture (terrain_sand.jpg) where
	// clean rolling dunes transition and climb up mountain foothills & rocky flanks.
	float desertSlopeW = aridBiomeMask * (1.0 - grassCoverage) * mountainTransition
		* (1.0 - smoothstep(0.20, 0.34, slopeAmount))
		* smoothstep(uWaterLevel + 6.0, uWaterLevel + 28.0, vWorldPos.y);
	if (desertSlopeW > 0.01) {
		vec3 grittySlope = sampleLayerAlbedo(uDesertSlopeAlbedo, vWorldPos.xz, vWorldPos.y, 0.022, macroWeight, cliffWeight * 0.4)
			* vec3(0.92, 0.84, 0.72);
		float climbBlend = clamp(desertSlopeW * (0.72 + breakup * 0.25), 0.0, 0.92);
		fc = mix(fc, grittySlope, climbBlend);
		// Dampen dune-ripple normal slightly as windblown sand turns to gritty mountain scree
		fn = normalize(mix(fn, terrainNormal, climbBlend * 0.55));
	}

	// Detail breakup + painterly tonal modulation (strong on mountains/foothills/meadows, restrained on pure open dunes)
	fc *= 1.0 + breakup * mix(0.15, 0.025, cleanSandMask);
	float macro01 = clamp(macroNoise * 0.5 + 0.5, 0.0, 1.0);
	float micro01 = clamp(microPatch * 0.5 + 0.5, 0.0, 1.0);
	vec3 warmCoolShift = mix(vec3(0.88, 0.94, 1.03), vec3(1.11, 1.04, 0.88), macro01);
	float patchTone = mix(0.88, 1.12, micro01);
	float toneStrength = mix(0.42, 0.06, cleanSandMask);
	fc *= mix(vec3(1.0), warmCoolShift * patchTone, toneStrength);

	// Biome-coherent rock, desert foothill contrast & alpine scree shading:
	// - Desert cliffs & rocky crags shift from dark cool slate toward warm sun-baked
	//   sandstone/ochre so mountains harmonize naturally with gritty foothills & dunes.
	// - High alpine bare ground above treeline shifts toward cool granite scree (no brown mud band)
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

	// Subtle horizontal geological strata on steep rock slopes
	float strataMask = smoothstep(0.16, 0.42, slopeAmount);
	if (strataMask > 0.01) {
		float strataWave = sin(vWorldPos.y * 0.14 + breakup * 5.2 + macroNoise * 2.4) * 0.5 + 0.5;
		float fineStrata = sin(vWorldPos.y * 0.42 - breakup * 3.1) * 0.5 + 0.5;
		float strataTone = mix(0.82, 1.14, strataWave * 0.7 + fineStrata * 0.3);
		fc *= mix(1.0, strataTone, strataMask * 0.55);
	}

	// Dry sand sheen mask (used below for subtle quartz-grain sun glint)
	float drySandMask = cleanSandMask * smoothstep(0.5, 5.5, heightAboveWater);

	// Mossy shaded pine-needle forest floor grounding under tree stands (kept rich, never muddy black)
	float forestFloor = smoothstep(0.05, 0.72, trees) * (1.0 - smoothstep(0.22, 0.40, slopeAmount));
	if (forestFloor > 0.01) {
		fc = mix(fc, fc * vec3(0.80, 0.88, 0.76), forestFloor * 0.36);
	}

	// Wet shoreline darkening right above and below waterline
	float wetBand = (1.0 - smoothstep(0.0, 3.2 + breakup * 1.2, heightAboveWater)) * smoothstep(-14.0, -0.5, heightAboveWater);
	float wetAlbedoMult = mix(1.0, 0.62, wetBand);
	fc *= wetAlbedoMult;

	// ---------------------------------------------------------------
	// Lighting — Three.js Lambert/Hemisphere pipeline with CSM shadows
	// ---------------------------------------------------------------
	vec3 worldNormal = normalize(fn);
	vec3 normal = normalize(mat3(viewMatrix) * worldNormal);

	LambertMaterial material;
	material.diffuseColor = fc;
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	// Sculptural erosion crevice ambient occlusion (readable cool sky-lit gullies, crisp ridges;
	// softened on pure wind-swept dunes/beaches so sand stays clean and luminous)
	float creviceAO = mix(mix(0.68, 1.12, erosion), 1.0, cleanSandMask * 0.85);
	float cavityDarken = mix(mix(0.80, 1.06, erosion), 1.0, cleanSandMask * 0.85);

	// Subtle indirect sunlit bounce from sky/earth + shadow-preserving direct sun
	vec3 finalColor = reflectedLight.directDiffuse * cavityDarken
		+ reflectedLight.indirectDiffuse * creviceAO;

	// Restrained physically-motivated micro-specular sheen on wet shoreline sand & alpine snow
	vec3 viewDir = normalize(cameraPosition - vWorldPos);
	vec3 sunDirN = normalize(sunDirection);
	vec3 halfVec = normalize(sunDirN + viewDir);
	float ndoth = max(dot(worldNormal, halfVec), 0.0);
	float ndotl = max(dot(worldNormal, sunDirN), 0.0);
	float fresnel = pow(1.0 - max(dot(worldNormal, viewDir), 0.0), 4.0);

	// Wet beach glistening sheen
	float wetSpec = pow(ndoth, 96.0) * wetBand * ndotl * (0.35 + 0.85 * fresnel);
	// Subtle warm quartz-grain sun sheen across sweeping open dunes
	float duneSheen = pow(ndoth, 18.0) * drySandMask * ndotl * (0.06 + 0.14 * fresnel);
	// Crisp alpine snow micro-sparkle & sunlit rim
	float snowMask = smoothstep(0.48, 0.55, normalizedHeight) * (1.0 - smoothstep(0.18, 0.36, slopeAmount)) * snowBiomeMask;
	float snowSheen = pow(ndoth, 36.0) * snowMask * ndotl * (0.12 + 0.25 * fresnel);
	finalColor += sunColor * (wetSpec * 0.85 + duneSheen * 0.32 + snowSheen * 0.55);

	// ---------------------------------------------------------------
	// Height-aware aerial perspective (Rayleigh haze + valley mist + Mie sun scatter)
	// Uses true Euclidean view distance so water mirror camera stays accurate.
	// ---------------------------------------------------------------
	float depth = length(vViewPosition);
	finalColor = ApplyAerialPerspective(
		finalColor,
		vWorldPos,
		cameraPosition,
		depth,
		uWaterLevel,
		fogDensity,
		skyColor,
		fogColor,
		sunDirN,
		sunColor
	);

	gl_FragColor = vec4(finalColor, 1.0);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
