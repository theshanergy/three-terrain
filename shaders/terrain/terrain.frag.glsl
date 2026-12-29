// Terrain radiance, local substrate and continuous ecological zones.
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
uniform float uWaterClarity;

uniform sampler2D uHeightmapAtlas;
uniform sampler2D uNormalAtlas;
uniform sampler2D uDetailNoise;
uniform sampler2D uMeadowNoise;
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
varying float vGrove;
flat varying vec4 vBasin, vSecondBasin;
flat varying vec2 vLevels;

%%ATLAS%%
%%AERIAL_PERSPECTIVE%%
%%CLOUD_SHADOW%%
%%WET_SURFACE%%

%%SURFACES%%

// Let the bed, bank, wetness and high water mark follow the local outlet.
// Fade the deposit into the dry ground at the bounding ridge.
float shoreHeight(float h, vec4 rim, float level) {
	vec2 inside = min(vWorldPos.xz - rim.xy, rim.zw - vWorldPos.xz);
	float border = smoothstep(0.0, 4.0, min(inside.x, inside.y));
	return mix(h, h - level + uWaterLevel, border);
}

void main() {
	vec4 hm = readAtlas(uHeightmapAtlas);
	vec4 nm = readAtlas(uNormalAtlas);
	float normalizedHeight = vNormalizedHeight;
	float surfaceWorldY = normalizedHeight * uTerrainHeightScale;
	float heightAboveWater = surfaceWorldY - uWaterLevel;
	float erosion = clamp(hm.g * 2.0 - 0.5, 0.0, 1.0);
	float grassCoverage = hm.b;
	float trees = hm.a * 2.0 - 1.0;
	float r2 = dot(nm.rg, nm.rg);
	vec3 terrainNormal = vec3(2.0 * nm.r, 1.0 - r2, 2.0 * nm.g) / (1.0 + r2);
	float slopeAmount = 1.0 - terrainNormal.y;
	float climateM = nm.b;
	float climateBeach = nm.a;
	float cameraDist = length(vRelPos);
	float bank = heightAboveWater;
	if (vLevels.x > 0.0) {
		bank = shoreHeight(heightAboveWater, vBasin, vLevels.x);
		if (vLevels.y > 0.0) bank = min(bank, shoreHeight(heightAboveWater, vSecondBasin, vLevels.y));
		bank = mix(heightAboveWater, bank, lakeRange(cameraDist));
	}
	// Apply the same atmospheric column even when a distant water tile
	// exposes a submerged triangle along the filtered shoreline.
	vec3 apInscatter;
	vec3 apT = aerialPerspective(vWorldPos, cameraPosition, uHazeDensity, apInscatter);
	pixelX = dFdx(vRelPos);
	pixelY = dFdy(vRelPos);
	// Through deep water the projected bed loses contrast and red light
	// before the fine relief can be resolved. Estimate the water column
	// along the actual sight line to the submerged fragment. This also
	// softens occlusion edges between two submerged shelves.
	float attenuation = 0.0;
	vec3 seabed = vec3(0.0);
	if (bank < 0.0) {
		float vertical = clamp(-vRelPos.y / cameraDist, 0.0, 1.0);
		float path = -bank / (0.23 + 0.77 * vertical);
		attenuation = smoothstep(0.019, 0.139, path / uWaterClarity);
		vec3 fill = uApSkyE * 0.86 + uSunColor * (0.12 + 0.37 * max(uSunDirection.y, 0.0));
		seabed = vec3(0.038, 0.078, 0.073) * fill;
		if (attenuation >= 1.0) {
			gl_FragColor = vec4(seabed * apT + apInscatter, 1.0);
			return;
		}
	}
	float cameraHorizDist = length(vRelPos.xz);
	vec2 xz = vWorldPos.xz;
	// Warp large features without warping individual stones. The octave sums
	// and ridged fields are mip-filtered in world space on long flights.
	vec4 region = texture2D(uDetailNoise, xz / uTerrainSize + 0.5);
	vec4 meso = texture2D(uDetailNoise, (MACRO_ROT * xz) / (uTerrainSize * 0.24) + 0.37);
	vec4 local = texture2D(uDetailNoise, xz / (uTerrainSize * 0.043) + vec2(0.19, 0.73));
	float breakup = region.r;
	float hummock = meso.r + 0.5 * local.g;
	float breakupFine = local.r;
	float meadowBreakup = texture2D(uMeadowNoise, puddleNoiseUv(xz)).r;
	float meadow = (meadowBreakup - 0.5) * 2.0;
	float dry = 1.0 - smoothstep(-0.24, 0.015, climateM + 0.065 * region.g);
	float arid = 1.0 - smoothstep(-0.23, -0.095, climateM);
	float moist = smoothstep(-0.11, 0.18, climateM + 0.06 * hummock);
	float forest = smoothstep(0.02, 0.72, trees);
	float gentle = 1.0 - smoothstep(0.04, 0.205, slopeAmount);
	float ledges = smoothstep(0.056, 0.25, slopeAmount);
	float aboveShore = smoothstep(1.9, 8.7, bank + 2.2 * hummock);
	float highland = smoothstep(270.0, 590.0, heightAboveWater + 78.0 * breakup);

	surfacePoint = vec3(xz.x, surfaceWorldY, xz.y);
	axes = terrainNormal * terrainNormal;
	axes *= axes;
	// Only sample secondary planes when they can contribute. Suppress
	// side projections across meadows, broad beaches and little ripples.
	axes = max(axes - 0.019 * dot(axes, vec3(1.0)), vec3(0.0));
	axes /= dot(axes, vec3(1.0));
	distanceM = cameraDist;
	normalFade = 1.0 - smoothstep(185.0, 850.0, cameraDist);
	// Interleave two sets of scan origins. Each jumps to another patch
	// only where the other scan has full coverage. Independent gradients
	// keep pebbles and needles in focus across the changing offsets.
	float patchNoise = texture2D(uMeadowNoise, xz / 17.7 + 0.21).r;
	float phase = patchNoise * 5.3 + local.g * 1.27 + meadow + 0.41 * local.a;
	variant = smoothstep(0.13, 0.87, 1.0 - abs(mod(phase, 2.0) - 1.0));
	patchA = floor(0.5 * phase + 0.5) * vec2(9.517, -14.16);
	patchB = floor(0.5 * phase) * vec2(-10.82, -2.61);
	coarseWarp = meso.ga * 4.3 + region.gr * 10.0;

	// A regional dip ties the sandstone beds together across adjacent walls.
	float strata = heightAboveWater + 32.0 * sin(dot(xz, vec2(0.00049, -0.00029)))
		+ 13.0 * region.g + 3.2 * meso.g + 0.47 * local.g;
	vec4 cracks, ledge;
	fractures(uDetailNoise, xz, heightAboveWater, region, meso, local, cracks, ledge);
	fractureWarp = coarseWarp * 1.47 + vec2(9.2, 12.8) * cracks.ga + 4.7 * ledge.ga;
	float joints = cracks.g + 0.56 * cracks.a + 0.13 * local.r;
	float fissure = (1.0 - smoothstep(0.002, 0.081, abs(joints))) *
		smoothstep(-0.17, 0.25, cracks.r + 0.41 * ledge.g);
	float runnel = incisions(cracks, meso, ledge);

	// A variable strand line at the water datum. Sheltered coves collect
	// finer sand, exposed points and the backshore grade into shingle.
	float shore = (1.0 - smoothstep(3.0, 18.0, heightAboveWater + 5.0 * hummock)) * gentle;
	float exposed = 1.0 - smoothstep(0.32, 0.78, climateBeach + 0.19 * local.g + 0.24 * meso.g);
	float wrack = smoothstep(0.04, 0.34, local.r + meso.b + 0.65 * meadow);
	float shelf = (1.0 - smoothstep(41.0, 99.0, heightAboveWater)) * exposed * moist
		* (1.0 - smoothstep(0.04, 0.55, grassCoverage));
	float stone = shelf * smoothstep(0.4, 8.2, heightAboveWater + slopeAmount * 38.0 + 4.8 * local.a + 3.1 * meso.g);
	float rockExposure = max(slopeAmount, 0.29 * stone);
	float shingle = shore * mix(0.75, 1.0, exposed) * (1.0 - stone);
	if (vLevels.x > 0.0) {
		float gravel = 1.0 - smoothstep(0.65, 4.7, bank + 2.4 * hummock);
		shingle = max(shingle, gravel * (1.0 - ledges) * (0.78 + 0.22 * wrack));
	}
	float sandBeach = (1.0 - exposed) * (1.0 - 0.70 * wrack * aboveShore);
	float desertBench = smoothstep(93.0, 169.0, heightAboveWater + 31.0 * region.g + 19.0 * meso.r + 10.0 * local.g);
	float dunes = max(arid, dry * (1.0 - highland)) * (1.0 - 0.76 * ledges)
		* (1.0 - desertBench * (0.85 + 0.14 * wrack));
	float shoreline = 1.0 - smoothstep(0.9, 4.5, bank + 1.2 * local.r);

	// Thin lenses of loose talus below the rock line. Moss grows on cool,
	// humid outcrops. The exposed sedimentary cap is warm in the rain shadow.
	float stony = (1.0 - grassCoverage) * (0.6 + 0.4 * highland);
	float talus = smoothstep(0.03, 0.88, highland + ledges * 0.8 + 0.26 * hummock) * (1.0 - dry);
	float scree = (0.38 + 0.55 * stony) * smoothstep(0.02, 0.17, slopeAmount + 0.06 * breakup)
		* (1.0 - smoothstep(0.18, 0.39, slopeAmount)) * smoothstep(-0.4, 0.24, meso.b + local.b);
	float apron = dry * desertBench * smoothstep(-0.26, 0.38, meso.a + 0.63 * local.g + 0.39 * meadow);
	float debris = rockfall(heightAboveWater, slopeAmount, erosion, dry, forest, region, meso, local, runnel);
	scree = max(scree, (apron * 0.89 + debris * 0.87) * (1.0 - ledges));
	float sandstone = dry * max(0.36 * apron, smoothstep(0.012, 0.169, slopeAmount + breakupFine * 0.036));
	float block = smoothstep(-0.39, 0.45, 0.78 * meso.r + local.g * 0.4 + region.g + 0.23 * terrainNormal.z);
	float jointed = max(ledges, stone) * (1.0 - dry) * (0.12 + block * 0.71);
	float bedsMask = sandstone * (0.14 + 0.42 * block) * smoothstep(-0.39, 0.29, ledge.g + meso.a);
	float lichen = moist * (1.0 - highland * 0.78) * (1.0 - shoreline)
		* smoothstep(-0.05, 0.34, local.g - terrainNormal.z * 0.11 + 0.25 * meso.b)
		* smoothstep(0.025, 0.19, slopeAmount) * (1.0 - smoothstep(0.24, 0.63, slopeAmount)) * 0.69;

	float dryMeadow = (1.0 - dry) * aboveShore * (1.0 - debris);
	float crag = smoothstep(0.05, 0.28, slopeAmount + 0.074 * local.r + 0.054 * cracks.g);
	float turf = (1.0 - shoreline) * (1.0 - 0.77 * crag) * (1.0 - debris);
	float underGrass = (1.0 - shoreline) * (1.0 - 0.48 * moist) * (1.0 - debris);
	float heath = grassCoverage * aboveShore * gentle * (0.48 + forest * 0.43) * (1.0 - 0.62 * crag) * (1.0 - debris) *
		smoothstep(-0.15, 0.49, meadow + local.g + meso.a * 0.59);
	// Under closed woodland, mats of needles and broken twigs give way to
	// moss on the damp side of hummocks. Fallen leaves follow sheltered groves.
	float clonal = smoothstep(0.54, 0.73, vGrove + (0.4 - climateM) * 0.13)
		* (1.0 - smoothstep(0.069, 0.129, heightAboveWater / uTerrainHeightScale + (hm.g - 0.5) * 0.025));
	float duff = (0.77 + 0.23 * smoothstep(-0.36, 0.44, meso.a + local.r - meadow)) * aboveShore;
	float groveFloor = forest * gentle * aboveShore * smoothstep(0.31, 0.77, grassCoverage);
	float woodlandMoss = groveFloor * moist * smoothstep(-0.19, 0.31, meadow + 0.68 * local.g + 0.31 * meso.a);
	float leafLitter = groveFloor * clonal * smoothstep(-0.42, 0.13, -meadow + 0.53 * local.r + 0.37 * meso.g);

	// Uneven snowline and wind-scoured ridges. Retain cornices and shaded
	// gullies while the exposed faces of the same ridge shed snow.
	vec2 drift = snowSite(normalizedHeight, terrainNormal, erosion, region, meso, local, cracks, ledge);
	float snowHeight = drift.x;
	float snowSlope = drift.y;
	float snow = coverSnow(climateM, slopeAmount);
	float drought = swardDryness(climateM, forest, meadowBreakup, local, meso);

	float sunGrass = clamp(0.55 + 0.63 * meso.g + 0.42 * local.r + 0.35 * meadow, 0.0, 1.0);
	float green = clamp(0.20 + 0.64 * moist + 0.32 * grassCoverage - 0.66 * dry - 0.32 * sunGrass, 0.0, 1.0);
	vec3 grassTint = mix(vec3(1.16, 1.10, 0.88), vec3(0.44, 1.04, 0.61), green);
	grassTint *= mix(0.84, 1.24, sunGrass) * mix(1.0, 0.74, forest);
	grassTint *= mix(vec3(0.95, 0.98, 1.04), vec3(1.83, 1.17, 1.16), smoothstep(0.14, 0.82, drought));
	vec3 heathTint = mix(vec3(1.16, 1.14, 1.30), vec3(0.65, 1.13, 1.62), green);
	vec3 forestTint = mix(vec3(0.64, 0.64, 0.62), vec3(0.51, 0.74, 0.51), moist * sunGrass);
	vec3 cliffTint = mix(vec3(0.38, 0.43, 0.48), vec3(0.86, 0.91, 0.97),
		clamp(0.4 + meso.g + 0.32 * breakup + 0.53 * highland, 0.0, 1.0));
	vec3 mesaTint = mix(vec3(0.86, 0.79, 0.81), vec3(1.19, 1.07, 0.92), clamp(0.54 + region.g, 0.0, 1.0));
	vec3 screeTint = mix(vec3(1.0), vec3(0.99, 0.79, 0.69), dry);
	vec3 soilTint = mix(vec3(1.0), vec3(1.09, 1.08, 1.05), dry * desertBench);
	vec3 sandTint = mix(vec3(1.09, 1.05, 0.94), vec3(1.17, 0.97, 0.88), clamp(0.36 + region.r, 0.0, 1.0));

	Choices choices = Choices(vec3(0.0), vec3(0.0), 1.0);
	float snowMask = 0.0;
	%%LAYER_BODY%%
	Surface surf = combineLayers(layers);
	vec3 fc = surf.color;
	vec3 grad = surf.bump;
	float drySandMask = dunes * gentle * (1.0 - grassCoverage) * (1.0 - snowMask);
	float cleanSandMask = max(shore * sandBeach, drySandMask);

	// A few resistant ledges, broad oxidation streaks, softer seams and
	// occasional undercuts. Fine beds disappear as their footprint shrinks.
	float scarp = max(ledges, stone) * (1.0 - snowMask);
	float patina = (1.0 - smoothstep(2.0, 57.0, heightAboveWater + 13.4 * meso.a)) * (1.0 - dry);
	vec3 rock = mix(vec3(0.55, 0.65, 0.80), vec3(1.34, 1.26, 1.11), runnel);
	rock *= (1.0 - 0.45 * fissure) * (1.0 + 0.36 * ledge.r + 0.26 * cracks.b);
	rock *= mix(vec3(1.0), vec3(0.57, 0.64, 0.70), patina);
	rock *= mix(vec3(1.0), vec3(0.82, 0.87, 0.86), stone);
	float layerDepth = strata + 2.9 * ledge.r + 0.47 * cracks.a;
	float bandwidth = fwidth(layerDepth);
	float laminae = sin(1.17 * layerDepth + 9.4 * ledge.g) * (1.0 - smoothstep(0.84, 3.9, bandwidth));
	float seam = sin(0.067 * layerDepth + 0.74 * region.g) + 0.62 * sin(0.128 * layerDepth + 4.5 * ledge.g);
	float ledgeEdge = smoothstep(0.49, 1.41, seam + 0.24 * ledge.r);
	float strataGain = 0.77 + 0.16 * ledge.r + 0.034 * laminae + 0.32 * ledgeEdge;
	// Resistant pale cap, iron-rich red member and cooler basal beds.
	// Dark varnish streaks run down from breaks in the pale rim.
	vec3 beds = mix(vec3(0.68, 0.72, 0.94), vec3(1.06, 0.81, 0.76), smoothstep(178.0, 194.0, layerDepth));
	beds = mix(beds, vec3(1.19, 1.49, 1.70), smoothstep(264.0, 273.0, layerDepth));
	beds *= 1.0 - 0.38 * (1.0 - runnel) * smoothstep(0.11, 0.39, -cracks.g + 0.29 * ledge.a);
	rock *= mix(vec3(1.0), beds * strataGain, dry);
	fc *= mix(vec3(1.0), rock, scarp);
	grad += scarp * vec3(0.22 * cracks.b, 0.21 * ledge.r, 0.30 * cracks.g);
	fc *= 1.0 + (0.21 * meso.r + 0.136 * local.g + 0.14 * region.r) * (1.0 - 0.56 * snowMask);

	// Ripple trains fan out on slip faces and die into hardpan. Warp and
	// change the spacing where two different wind directions overlap.
	float wave = dot(xz, vec2(0.94, -0.34)) * 34.1 + 5.1 * local.r + 38.4 * local.g
		+ 19.0 * meso.g + 21.7 * meadow + 3.4 * local.a;
	float rippleStrength = drySandMask * (1.0 - smoothstep(0.48, 3.2, fwidth(wave)))
		* smoothstep(-0.18, 0.35, meso.g + local.b - 0.77 * meadow);
	float ripple = sin(wave) + 0.31 * sin(wave * 2.0 + 0.4) + 0.25 * sin(0.74 * wave + 9.5 * local.a);
	grad.xz += vec2(0.94, -0.34) * ripple * rippleStrength * 0.119;

	// Forest beyond the last crown LOD follows the same tree suitability
	// as the streamed groves and fades continuously towards the horizon.
	float shadowLoss = smoothstep(1650.0, 2490.0, cameraDist);
	float crownLoss = smoothstep(2550.0, 4530.0, length(vRelPos * vec3(1.0, 0.52, 1.0)));
	float distantPines = (0.43 * shadowLoss + 0.57 * crownLoss) * forest * grassCoverage * gentle;
	vec3 spruce = vec3(0.037, 0.069, 0.041) * (1.0 + 0.42 * meso.r + 0.26 * local.g);
	fc = mix(fc, spruce, distantPines);
	float wetBand = 1.0 - smoothstep(0.34, 1.78, bank + 0.53 * (local.a + local.r));
	float highTide = 1.0 - smoothstep(1.1, 4.6, heightAboveWater + 0.5 * ledge.r + 0.24 * breakupFine);
	fc *= mix(vec3(1.0), vec3(0.38, 0.48, 0.32), scarp * highTide * exposed);
	fc *= mix(vec3(1.0), vec3(0.46, 0.52, 0.56), wetBand);

	// Reorient scan gradients into the tangent plane of the smooth atlas.
	float grain = mix(0.59, 1.37, scarp) * mix(1.0, 0.48, snowMask);
	grad -= terrainNormal * dot(terrainNormal, grad);
	vec3 fn = normalize(terrainNormal + grad * grain);
	fc *= 1.0 + (surf.height - 0.5) * mix(0.44, 0.16, snowMask);

	float weatherWet = cameraHorizDist < 1200.0
		? uWetRoad * smoothstep(0.0, 1.5, bank) * (1.0 - snowMask) * (1.0 - smoothstep(760.0, 1200.0, cameraHorizDist))
		: 0.0;
	float puddlePools = 0.0;
	if (weatherWet > 0.005) {
		// Water penetrates moss, litter, sand and deep turf. Broad pools
		// only survive on exposed, nearly level patches of stone or mud.
		float porous = max(cleanSandMask, max(groveFloor, grassCoverage * gentle));
		float basin = puddlePatch(meadowBreakup + 0.18 * (patchNoise - 0.5) + 0.11 * (0.5 - surf.height));
		puddlePools = weatherWet * puddleFlatness(terrainNormal.y) * basin * (1.0 - 0.95 * porous);
		fc *= 1.0 - weatherWet * (0.18 + 0.26 * puddlePools);
		fn = normalize(mix(fn, terrainNormal, puddlePools * 0.70));
	}

	// ---------------------------------------------------------------
	// Lambertian diffuse, sky fill, contact and terrain shadows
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

	// Reduce cavity darkening on loose deposits.
	float aoRelief = (1.0 - cleanSandMask * 0.85) * mix(0.24, 1.0, smoothstep(0.05, 0.22, slopeAmount));
	float creviceAO = mix(1.0, mix(0.72, 1.10, erosion), aoRelief);
	float cavityDarken = mix(1.0, mix(0.84, 1.05, erosion), aoRelief);

	vec3 finalColor = reflectedLight.directDiffuse * cavityDarken
		+ (reflectedLight.indirectDiffuse * 1.23 + fc * uBounceColor * 1.35) * creviceAO;

	// Physically-motivated specular sheen: wet shoreline, dunes, snow, & rain puddles (near/mid only)
	if (cameraDist < 5500.0) {
		vec3 viewDir = normalize(-vRelPos);
		vec3 sunDirN = normalize(uSunDirection);
		vec3 halfVec = normalize(sunDirN + viewDir);
		float ndoth = max(dot(worldNormal, halfVec), 0.0);
		float ndotl = max(dot(worldNormal, sunDirN), 0.0);
		float fresnel = pow(1.0 - max(dot(worldNormal, viewDir), 0.0), 4.0);

		float sheenFade = 1.0 - smoothstep(3800.0, 5500.0, cameraDist);
		float shoreSheen = sheenFade * wetBand * (1.0 - scarp) * (0.34 + 0.66 * fresnel);
		finalColor += shoreSheen * uApSkyE * 0.13;
		float wetSpec = pow(ndoth, mix(142.0, 38.0, surf.rough)) * wetBand * ndotl * (0.35 + 0.85 * fresnel);
		float duneSheen = pow(ndoth, 18.0) * drySandMask * ndotl * (0.06 + 0.14 * fresnel);
		float snowSheen = pow(ndoth, 36.0) * snowMask * ndotl * (0.12 + 0.25 * fresnel);
		finalColor += sheenFade * uSunColor * directVis * (wetSpec * 0.85 + duneSheen * 0.32 + snowSheen * 0.55);

		if (weatherWet > 0.005) {
			float wFresnel = wetFresnel(worldNormal, viewDir);
			vec3 rainSky = wetSkyColor(uApSkyE * 1.42);
			float film = mix(0.12, 0.031, max(grassCoverage, surf.rough));
			float sheenAmt = weatherWet * (film + 0.57 * puddlePools) * wFresnel * (1.0 - 0.87 * forest);
			finalColor = mix(finalColor, rainSky, clamp(sheenAmt, 0.0, 0.72));
		}
	}

	finalColor = mix(finalColor, seabed, attenuation);
	gl_FragColor = vec4(finalColor * apT + apInscatter, 1.0);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
