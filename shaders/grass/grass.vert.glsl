// World-anchored herbaceous cover.
// Connected to the unified ORE wind field, weather wetness, cloud shadows, and bounce lighting.

#include <common>
#include <shadowmap_pars_vertex>
%%WIND_GLSL%%

#define GRASS_KIND %%GRASS_KIND%%
#define RING_CELLS %%RING_CELLS%%
#define RING_GRID %%RING_GRID%%
#define RING_SALT %%RING_SALT%%
#define RING_NORMAL_MIX %%RING_NORMAL_MIX%%
%%DEFINES%%

uniform vec2 drawPos;
uniform sampler2D uField;
uniform vec2 uFieldOrigin;
uniform float uFieldExtent;
uniform float uFieldHeightOrigin;
uniform sampler2D uDetailNoise;
uniform vec3 uApSunDir;
#ifdef USE_MACRO_SHADOW
uniform sampler2D uMacroShadow;
uniform vec3 uMacroShadowRect;
#endif
attribute vec2 aTile;
uniform float uSpacing;
uniform vec4 uRing;
uniform float uBaseShade;
uniform float uGirth;
uniform float uReach;
uniform vec3 uGrassTint;
uniform float uWetRoad;
%%CLOUD_SHADOW%%

attribute vec4 aPlant; // x = along, y = sway, z = bladeRand, w = spriteKind (-1 blade, 1 panicle, 2 flower)
attribute vec2 aTone;  // x = dryBias, y = brightness

varying vec3 vGrassColor;
varying vec3 vViewNormal;
varying vec3 vViewPosition;
varying vec3 vLeaf;    // x = root AO, y = translucency, z = cloud shadow
varying vec2 vFoliageUv;
varying float vSpriteKind;
varying vec3 vWorldPos;

#ifdef GRASS_DITHER_FADE
varying float vFade;
#endif

vec4 hash42(vec2 p) {
	vec4 q = fract(vec4(p.xyxy) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
	q += dot(q, q.wzxy + 33.33);
	return fract((q.xxyz + q.yzzw) * q.zywx);
}

void main() {
	int localIdx = gl_InstanceID % RING_CELLS;
	int cellY = localIdx / RING_GRID;
	vec2 cell = vec2(float(localIdx - cellY * RING_GRID), float(cellY));
	vec2 tileOrigin = aTile;
	vec2 lattice = floor(tileOrigin / uSpacing + 0.5) + cell;
	vec4 rnd = hash42(lattice + float(GRASS_KIND) * 17.0 + RING_SALT * 13.7);

	vec2 root = tileOrigin + (cell + 0.5 + (rnd.xy - 0.5) * 0.94) * uSpacing;
	vec2 fieldUv = (root - uFieldOrigin) / uFieldExtent;
	float inBounds = step(0.002, fieldUv.x) * step(fieldUv.x, 0.998)
	               * step(0.002, fieldUv.y) * step(fieldUv.y, 0.998);
	vec4 field = texture2D(uField, fieldUv);

	float viewDist = length(vec3(root - drawPos, field.r + uFieldHeightOrigin - cameraPosition.y));
	#if defined(GRASS_FADE_OUTER)
		float fade = 1.0 - smoothstep(uRing.z, uRing.w, viewDist);
		float ring = 1.0;
	#elif defined(GRASS_FADE_INNER)
		float fade = smoothstep(uRing.x, uRing.y, viewDist);
		float ring = 1.0 - smoothstep(uRing.z, uRing.w, viewDist);
	#else
		float fade = 1.0;
		float ring = (uRing.y > 0.0 ? smoothstep(uRing.x, uRing.y, viewDist) : 1.0)
		           * (1.0 - smoothstep(uRing.z, uRing.w, viewDist));
	#endif

	float threshold = fract(rnd.w * 13.37 + rnd.z * 7.1);
	float maskFade = smoothstep(0.28, 0.68, field.g + (rnd.w - 0.5) * 0.34);

	float nMacro = texture2D(uDetailNoise, root * 0.017).r;
	float nMed = texture2D(uDetailNoise, root * 0.047 + vec2(0.37, 0.71)).r;
	float meadowDryness = clamp(nMacro * 0.72 + nMed * 0.28 - 0.15, 0.0, 1.0);
	float patchHeight = nMed * 0.70 + nMacro * 0.30;

	float chance = fract(rnd.x * 31.7 + rnd.y * 17.3) * 0.999 + 0.0005;
	float density = 1.0;
	float size = 1.0;
	float girth = 1.0;

	#if GRASS_KIND == 0
		size = (0.70 + 0.46 * rnd.z) * (0.76 + 0.60 * patchHeight);
		size *= 1.0 + step(0.958, fract(rnd.y * 7.31 + rnd.x)) * 0.50;
		size = min(size, 1.45);
		girth = 0.72 + 0.34 * size;
	#elif GRASS_KIND == 1
		float patchTall = texture2D(uDetailNoise, root * 0.032 + vec2(0.61, 0.23)).r;
		density = smoothstep(0.46, 0.72, patchTall) * 0.72 + smoothstep(0.42, 0.74, meadowDryness) * 0.34;
		size = 0.72 + 0.44 * rnd.z + 0.18 * patchHeight;
	#else
		float bloom = texture2D(uDetailNoise, root * 0.036 + vec2(0.19, 0.83)).r * 0.75 + nMed * 0.25;
		density = smoothstep(0.48, 0.70, bloom) * 0.85;
		size = 0.72 + 0.50 * rnd.z;
	#endif

	#if defined(GRASS_FADE_OUTER)
		float ringGrow = 1.0;
	#else
		float ringGrow = smoothstep(threshold * 0.45, threshold * 0.45 + 0.55, ring);
	#endif
	float grow = ringGrow * maskFade * step(chance, density) * inBounds;

	if (grow <= 0.002 || fade <= 0.002) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}

	float spin = fract(rnd.z * 23.17 + rnd.x * 5.9) * 6.2831853;
	float cs = cos(spin);
	float sn = sin(spin);
	mat2 turn = mat2(cs, sn, -sn, cs);

	vec3 local = position;
	local.xz = turn * local.xz * (girth * uGirth * mix(0.6, 1.0, grow));
	local.y *= grow;
	local *= size;

	float along = aPlant.x;

	// Dual-scale travelling meadow waves + arc-length bending + fast tip whip
	vec2 windUvMacro = (root - uWindTravel * 0.720) * 0.032;
	vec2 windUvLocal = (root - uWindTravel * 1.022) * 0.118 + vec2(0.37, 0.71);
	float macroWave = smoothstep(0.22, 0.78, textureLod(uDetailNoise, windUvMacro, 1.0).r);
	float localWave = smoothstep(0.20, 0.80, textureLod(uDetailNoise, windUvLocal, 0.5).r);
	float wave = clamp(macroWave * 0.58 + localWave * 0.56 - 0.10, 0.0, 1.0);
	float gust = uWindGust - 1.0;
	float load = uGrassWindLoad;
	float gustDrive = 0.24 + 0.76 * wave + gust * (0.20 + 0.34 * wave);
	float whipPhase = uWindFlutterPhase * 3.100 + rnd.x * 6.2831853 + aPlant.z * 6.2831853;
	float whipDown = sin(whipPhase * 1.17 + rnd.y * 6.2831853) * 0.65 + sin(whipPhase * 2.13 + aPlant.z * 11.3) * 0.35;
	float whipCross = cos(whipPhase + rnd.z * 6.2831853) * 0.70 + sin(whipPhase * 1.83 + rnd.x * 9.7) * 0.30;
	float whipAmp = 0.260 * load * (0.35 + 0.65 * load) * (0.45 + 0.75 * wave) * clamp(1.0 + gust * 0.5, 0.55, 1.65);

	float bendAngle = clamp(1.180 * load * max(0.0, gustDrive) + whipDown * whipAmp * 0.55, 0.0, 1.34);
	float flex = clamp(aPlant.y * pow(max(along, 0.0), 1.25), 0.0, 1.15);
	float theta = bendAngle * flex;
	float sinT = sin(theta);
	float cosT = cos(theta);
	float lever = max(local.y, 0.0);
	vec2 crossDir = vec2(-uWindDir.y, uWindDir.x);
	local.xz += uWindDir * (lever * sinT) + crossDir * (lever * whipCross * whipAmp * flex);
	local.y -= lever * (1.0 - cosT);

	// Tangent-plane slope offset keeps wide tufts rooted flush on hillsides.
	vec3 surfNormal = vec3(field.b, sqrt(max(0.01, 1.0 - field.b * field.b - field.a * field.a)), field.a);
	float slopeY = clamp(-(surfNormal.x * local.x + surfNormal.z * local.z) / max(surfNormal.y, 0.25), -0.45, 0.45);
	if (position.y < 0.002 && aPlant.w < 0.0) local.y -= 0.015;

	// 3-tone alpine meadow palette
	vec3 colLush = vec3(0.048, 0.086, 0.018) * uGrassTint;
	vec3 colGreen = vec3(0.074, 0.112, 0.024) * uGrassTint;
	vec3 colDry = vec3(0.255, 0.195, 0.068) * mix(vec3(1.0), uGrassTint, 0.45);

	float dryness = smoothstep(0.20, 0.82, meadowDryness + (aTone.x - 0.5) * 0.72 + (rnd.y - 0.5) * 0.26);
	vec3 blade = mix(mix(colLush, colGreen, smoothstep(0.25, 0.75, patchHeight)), colDry, dryness);
	blade *= 0.80 + 0.44 * aTone.y;
	blade = mix(blade, blade * vec3(1.42, 1.20, 0.76), along * along * (0.28 + 0.48 * dryness));
	blade *= mix(0.70, 1.12, smoothstep(0.0, 0.8, along));

	float far = smoothstep(0.32, 0.88, viewDist / uReach);
	vec3 groundMatch = mix(colGreen, colDry, 0.36) * 0.82;

	vec3 tone = blade;
	float translucency = 0.72;
	#if GRASS_KIND == 0
		tone = mix(blade, mix(blade, groundMatch, 0.60), far);
		translucency *= 1.0 - 0.58 * far;
	#elif GRASS_KIND == 1
		tone = aPlant.w < 0.0
			? mix(blade, colDry, 0.55)
			: vec3(0.56, 0.48, 0.34) * (0.85 + 0.30 * rnd.y);
		tone = mix(tone, mix(tone, groundMatch, 0.50), far);
		translucency = 0.62 * (1.0 - 0.55 * far);
	#else
		tone = aPlant.w < 0.0 ? blade * vec3(0.82, 0.96, 0.82) : vec3(aTone.y);
		translucency = aPlant.w < 0.0 ? 0.60 : 0.34;
	#endif

	#if GRASS_KIND == 0
		float shadeT = smoothstep(0.10, 0.80, clamp(viewDist / uReach, 0.0, 1.0));
		float baseShade = mix(0.42, 0.78, shadeT);
		float normalMix = mix(0.62, 0.30, shadeT);
	#else
		float baseShade = uBaseShade;
		float normalMix = RING_NORMAL_MIX;
	#endif

	// Rain-soaked meadow darkening + cool storm sheen on bent wave crests
	if (uWetRoad > 0.005) {
		tone *= 1.0 - uWetRoad * 0.22;
		tone += vec3(0.014, 0.018, 0.020) * (uWetRoad * sinT * along);
	}

	vGrassColor = tone;
	float occlusion = mix(baseShade, 1.0, smoothstep(0.0, 0.62, along));
	vSpriteKind = aPlant.w;
	#ifdef GRASS_DITHER_FADE
		vFade = fade;
	#endif

	vec2 uvOut = uv;
	#if GRASS_KIND == 2
		if (aPlant.w > 1.5) {
			float spNoise = texture2D(uDetailNoise, root * 0.022 + vec2(0.73, 0.41)).r;
			float species = floor(clamp(spNoise * 1.65 - 0.32 + (rnd.y - 0.5) * 0.22, 0.0, 0.999) * 4.0);
			uvOut.x += mod(species, 2.0) * 0.5;
			uvOut.y -= floor(species * 0.5) * 0.25;
		}
	#endif
	vFoliageUv = uvOut;

	vec3 bladeNormal = vec3(
		turn[0].x * normal.x + turn[1].x * normal.z,
		normal.y,
		turn[0].y * normal.x + turn[1].y * normal.z
	);
	bladeNormal = normalize(bladeNormal + vec3(uWindDir.x, 0.30, uWindDir.y) * (sinT * 0.72));
	vec3 worldNormal = normalize(mix(surfNormal, bladeNormal, normalMix));
	vViewNormal = normalize((viewMatrix * vec4(worldNormal, 0.0)).xyz);

	vec4 worldPosition = vec4(
		root.x + local.x,
		field.r + uFieldHeightOrigin - 0.01 + slopeY + local.y,
		root.y + local.z,
		1.0
	);
	vWorldPos = worldPosition.xyz;
	float sunlight = cloudShadow(worldPosition.xyz, uApSunDir, uDetailNoise);
	#ifdef USE_MACRO_SHADOW
	sunlight *= textureLod(uMacroShadow, (root - uMacroShadowRect.xy) / uMacroShadowRect.z, 0.0).r;
	#endif
	vLeaf = vec3(occlusion, translucency, sunlight);
	vec4 mvPosition = vec4(mat3(viewMatrix) * (worldPosition.xyz - cameraPosition), 1.0);
	vViewPosition = -mvPosition.xyz;
	gl_Position = projectionMatrix * mvPosition;

	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	#pragma unroll_loop_start
	for (int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i++) {
		vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
}
