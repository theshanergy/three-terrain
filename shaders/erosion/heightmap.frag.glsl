// GPU erosion heightmap compute shader
// Generates terrain heightfield with hydraulic erosion simulation
// Output: vec4(height, erosionOcclusion, grassCoverage, trees)

uniform vec3 iResolution;

// Erosion parameters
uniform float u_erosionScale;
uniform float u_erosionStrength;
uniform float u_erosionGullyWeight;
uniform float u_erosionDetail;
uniform float u_ridgeRounding;
uniform float u_creaseRounding;
uniform float u_roundingInitMult;
uniform float u_roundingOctaveMult;
uniform float u_onsetInitial;
uniform float u_onsetOctave;
uniform float u_onsetRidgeInitial;
uniform float u_onsetRidgeOctave;
uniform float u_assumedSlopeValue;
uniform float u_assumedSlopeAmount;
uniform float u_cellScale;
uniform float u_normalization;
uniform int   u_octaves;
uniform float u_lacunarity;
uniform float u_gain;
uniform float u_heightOffset;
uniform float u_heightOffsetPreserve;
uniform float u_heightFrequency;
uniform float u_heightAmp;
uniform int   u_heightOctaves;
uniform float u_heightLacunarity;
uniform float u_heightGain;
uniform float u_waterHeight;
uniform float u_grassHeight;

// Coverage uniforms — define which world region this heightmap covers
uniform vec2 u_coverageOrigin;
uniform float u_coverageSize;
uniform float u_terrainSize;
uniform vec2 u_slotPixelOrigin;

#define BUFFER_SIZE iResolution.xy

COMMON_CODE

CLIMATE_CODE

// --- Phacelle noise for erosion patterns ---
vec4 PhacelleNoise(in vec2 p, vec2 normDir, float freq, float offset, float normalization) {
    vec2 sideDir = normDir.yx * vec2(-1.0, 1.0) * freq * TAU;
    offset *= TAU;
    vec2 pInt = floor(p);
    vec2 pFrac = fract(p);
    vec2 phaseDir = vec2(0.0);
    float weightSum = 0.0;
    for (int i = -1; i <= 2; i++) {
        for (int j = -1; j <= 2; j++) {
            vec2 gridOffset = vec2(i, j);
            vec2 gridPoint = pInt + gridOffset;
            vec2 randomOffset = hash(gridPoint) * 0.5;
            vec2 vectorFromCellPoint = pFrac - gridOffset - randomOffset;
            float sqrDist = dot(vectorFromCellPoint, vectorFromCellPoint);
            float weight = exp(-sqrDist * 2.0);
            weight = max(0.0, weight - 0.01111);
            weightSum += weight;
            float waveInput = dot(vectorFromCellPoint, sideDir) + offset;
            phaseDir += vec2(cos(waveInput), sin(waveInput)) * weight;
        }
    }
    vec2 interpolated = phaseDir / weightSum;
    float magnitude = sqrt(dot(interpolated, interpolated));
    magnitude = max(1.0 - normalization, magnitude);
    return vec4(interpolated / magnitude, sideDir);
}

// --- Erosion utility functions ---
float pow_inv(float t, float power) {
    return 1.0 - pow(1.0 - clamp01(t), power);
}

float ease_out(float t) {
    float v = 1.0 - clamp01(t);
    return 1.0 - v * v;
}

float smooth_start(float t, float smoothing) {
    if (t >= smoothing)
        return t - 0.5 * smoothing;
    return 0.5 * t * t / smoothing;
}

vec2 safe_normalize(vec2 n) {
    float l = length(n);
    return (abs(l) > 1e-10) ? (n / l) : n;
}

// --- Main erosion filter ---
vec4 ErosionFilter(
    in vec2 p, vec3 heightAndSlope, float fadeTarget,
    float strength, float gullyWeight, float detail, vec4 rounding, vec4 onset, vec2 assumedSlope,
    float scale, int octaves, float lacunarity,
    float gain, float cellScale, float normalization,
    out float ridgeMap, out float debug
) {
    strength *= scale;
    fadeTarget = clamp(fadeTarget, -1.0, 1.0);
    vec3 inputHeightAndSlope = heightAndSlope;
    float freq = 1.0 / (scale * cellScale);
    float slopeLength = max(length(heightAndSlope.yz), 1e-10);
    float magnitude = 0.0;
    float roundingMult = 1.0;
    float roundingForInput = mix(rounding.y, rounding.x, clamp01(fadeTarget + 0.5)) * rounding.z;
    float combiMask = ease_out(smooth_start(slopeLength * onset.x, roundingForInput * onset.x));
    float ridgeMapCombiMask = ease_out(slopeLength * onset.z);
    float ridgeMapFadeTarget = fadeTarget;
    vec2 gullySlope = mix(heightAndSlope.yz, heightAndSlope.yz / slopeLength * assumedSlope.x, assumedSlope.y);

    for (int i = 0; i < octaves; i++) {
        vec4 phacelle = PhacelleNoise(p * freq, safe_normalize(gullySlope), cellScale, 0.25, normalization);
        phacelle.zw *= -freq;
        float sloping = abs(phacelle.y);
        gullySlope += sign(phacelle.y) * phacelle.zw * strength * gullyWeight;
        vec3 gullies = vec3(phacelle.x, phacelle.y * phacelle.zw);
        vec3 fadedGullies = mix(vec3(fadeTarget, 0.0, 0.0), gullies * gullyWeight, combiMask);
        heightAndSlope += fadedGullies * strength;
        magnitude += strength;
        fadeTarget = fadedGullies.x;
        float roundingForOctave = mix(rounding.y, rounding.x, clamp01(phacelle.x + 0.5)) * roundingMult;
        float newMask = ease_out(smooth_start(sloping * onset.y, roundingForOctave * onset.y));
        combiMask = pow_inv(combiMask, detail) * newMask;
        ridgeMapFadeTarget = mix(ridgeMapFadeTarget, gullies.x, ridgeMapCombiMask);
        float newRidgeMapMask = ease_out(sloping * onset.w);
        ridgeMapCombiMask = ridgeMapCombiMask * newRidgeMapMask;
        strength *= gain;
        freq *= lacunarity;
        roundingMult *= rounding.w;
    }

    ridgeMap = ridgeMapFadeTarget * (1.0 - ridgeMapCombiMask);
    debug = fadeTarget;
    vec3 heightAndSlopeDelta = heightAndSlope - inputHeightAndSlope;
    return vec4(heightAndSlopeDelta, magnitude);
}

// --- Fractal noise for base terrain height ---
vec3 FractalNoise(vec2 p, float freq, int octaves, float lacunarity, float gain) {
    vec3 n = vec3(0.0);
    float nf = freq;
    float na = 1.0;
    for (int i = 0; i < octaves; i++) {
        n += noised(p * nf) * na * vec3(1.0, nf, nf);
        na *= gain;
        nf *= lacunarity;
    }
    return n;
}

float smoothRange(float a, float b, float x) {
    float t = clamp((x - a) / (b - a), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

// --- Tree coverage determination ---
// Trees prefer moist, stable, shallow mid-elevation slopes. Shoreline, ridge,
// and treeline fades stay soft so forests break into stands instead of bands.
float GetTreesAmount(float height, float normalY, float occlusion, float ridgeMap, float waterHeight, float grassHeight, float moisture, float humidW, vec2 p) {
    float treeHeight = height + (occlusion - 0.75) * 0.035;
    float shoreFade = smoothRange(waterHeight + 0.012, waterHeight + 0.06, treeHeight);
    float dryFade = smoothRange(-0.56, -0.16, moisture);
    dryFade = pow(dryFade, 1.1);

    float treelineNoise = noised((p + vec2(-71.2, 9.6)) * 5.5).x * 0.5 + 0.5;
    float localTreeline = grassHeight + mix(0.005, 0.045, humidW) + (treelineNoise - 0.5) * 0.03;
    float alpineFade = smoothRange(localTreeline + 0.025, localTreeline - 0.035, treeHeight);

    float slopeFade = smoothRange(0.86, 0.985, normalY);
    float stableSoil = smoothRange(-0.04, 0.28, occlusion);
    float ridgeFade = mix(0.08, 1.0, smoothRange(-1.25, -0.08, ridgeMap));
    return clamp01(shoreFade * alpineFade * slopeFade * stableSoil * ridgeFade * dryFade);
}

// --- Main heightmap generation ---
vec4 Heightmap(vec2 pIn) {
    // World seed offsets every noise domain — same seed, same world.
    vec2 p = pIn + climateSeedOffset();

    // Climate fields: continentalness shapes elevation; moisture changes relief.
    vec3 cD = climateContinent(p);
    vec3 mD = climateMoisture(p);
    float landW = climateLandW(cD.x);
    float inlandW = climateInlandW(cD.x);
    float humidW = climateHumidW(mD.x);
    float mountainW = inlandW * humidW;

    // Continental base elevation (ocean floor → coast → lowland → highland)
    vec3 cont = climateContinentalOffset(cD, u_waterHeight, humidW);

    // Local relief: full mountain fbm in humid inland zones, gentle rolling
    // dunes elsewhere. A separate low-frequency hill term fills the mid-height
    // grass/tree band without lifting the immediate shoreline.
    // The 1.3 boost pushes alpine peaks into the snow band.
    vec3 mRelief = FractalNoise(p, u_heightFrequency, u_heightOctaves, u_heightLacunarity, u_heightGain) * (u_heightAmp * 1.3);
    vec3 dRelief = FractalNoise(p + vec2(57.3, -23.7), 6.0, 2, 2.0, 0.4) * 0.035;
    float reliefScale = mix(0.35, mix(0.3, 1.0, inlandW), landW);
    vec3 hillNoise = FractalNoise(p + vec2(-112.4, 68.9), 1.45, 3, 2.0, 0.45);
    float hillAmp = mix(0.026, 0.06, humidW);
    float hillW = landW * smoothRange(-0.06, 0.34, cD.x) * (1.0 - mountainW * 0.65);
    vec3 rollingHills = vec3(hillNoise.x * 0.5 + 0.5, hillNoise.yz * 0.5) * hillAmp;
    vec3 relief = mix(dRelief, mRelief, mountainW) * reliefScale + rollingHills * hillW;

    float fadeTarget = clamp(relief.x / (u_heightAmp * 0.6), -1.0, 1.0);
    vec3 n = relief * 0.5 + vec3(0.5, 0.0, 0.0) + cont;

    // Erosion carves hard in mountains, barely touches dunes and the seabed.
    float strength = u_erosionStrength * mix(0.22, 1.0, mountainW) * mix(0.35, 1.0, landW);
    float gullyWeight = u_erosionGullyWeight * mix(0.15, 1.0, mountainW);

    float ridgeMap, debug;
    vec4 h = ErosionFilter(
        p, n, fadeTarget,
        strength, gullyWeight, u_erosionDetail,
        vec4(u_ridgeRounding, u_creaseRounding, u_roundingInitMult, u_roundingOctaveMult),
        vec4(u_onsetInitial, u_onsetOctave, u_onsetRidgeInitial, u_onsetRidgeOctave),
        vec2(u_assumedSlopeValue, u_assumedSlopeAmount),
        u_erosionScale, u_octaves, u_lacunarity,
        u_gain, u_cellScale, u_normalization,
        ridgeMap, debug);

    float offset = mix(u_heightOffset, -fadeTarget, u_heightOffsetPreserve) * h.w;
    float eroded = n.x + h.x + offset;

    // Tree coverage bakes ecology into the alpha channel. Grass ground coverage
    // remains a terrain-property mask so the layer stack can tune it directly.
    float trees = -1.0;
    float grassCoverage = 0.0;
    {
        vec2 deriv = n.yz + h.yz;
        float normalY = 1.0 / sqrt(1.0 + dot(deriv, deriv));
        float treesAmount = GetTreesAmount(eroded, normalY, h.x / h.w + 0.5, ridgeMap, u_waterHeight, u_grassHeight, mD.x, humidW, p);
        // Low-frequency stand structure makes forests collect in readable
        // patches; mid-frequency gaps keep those stands from becoming carpets.
        float standNoise = noised((p + vec2(17.1, -29.4)) * 7.5).x * 0.5 + 0.5;
        float standMask = smoothRange(0.08, 0.58, standNoise);
        float gapNoise = noised((p + vec2(-41.0, 77.7)) * 26.0).x * 0.5 + 0.5;
        float gapMask = smoothRange(0.14, 0.82, gapNoise);
        float forestPatch = mix(0.12, 1.18, standMask) * mix(0.42, 1.0, gapMask);
        treesAmount = clamp01(treesAmount * forestPatch);
        // Clump noise wavelength (terrainSize / 90 ≈ 45m) stays above the root
        // blend map's Nyquist limit (2 × 16m texels) to avoid moiré tree grids.
        float treeClump = pow(noised((p + 0.5) * 90.0).x * 0.5 + 0.5, 1.5);
        trees = (treesAmount * 1.58 - treeClump * 0.56) * 1.55;
        if (trees > 0.0) {
            eroded += trees / 300.0;
        }

        // Green ground coverage — coastal meadows, lush forested foothills, and
        // alpine pastures; arid lowlands still read as warm steppe/sand.
        float occ = clamp(h.x / h.w + 0.5, 0.0, 1.0);
        float coverHeight = eroded + (occ - 0.72) * 0.025;
        float lowlandFade = smoothRange(u_waterHeight + 0.006, u_waterHeight + 0.032, coverHeight);
        float alpineGrassFade = 1.0 - smoothstep(u_grassHeight + 0.015, u_grassHeight + 0.115, coverHeight);
        float greenMoisture = smoothRange(-0.62, -0.20, mD.x);
        float meadowCover = lowlandFade * alpineGrassFade * greenMoisture;
        // Anchor pine stands onto mossy meadow/forest floor instead of bare dirt
        float forestFloorBoost = clamp01(treesAmount * 1.15) * lowlandFade;
        grassCoverage = clamp01(max(meadowCover, forestFloorBoost * 0.88));
    }

    // Output: height, erosion occlusion, grass coverage, tree amount
    // Auxiliary channels mapped to [0, 1] for clean texture interpolation
    float erosionOcclusion = clamp01(h.x / h.w * 0.5 + 0.5);
    float treesVal = clamp01(trees * 0.5 + 0.5);

    return vec4(eroded, erosionOcclusion, grassCoverage, treesVal);
}

void main() {
    vec2 fragCoord = gl_FragCoord.xy - u_slotPixelOrigin;
    if (fragCoord.x < 0.0 || fragCoord.y < 0.0 || fragCoord.x >= BUFFER_SIZE.x || fragCoord.y >= BUFFER_SIZE.y) {
        discard;
    }
    vec2 uv = fragCoord / BUFFER_SIZE;
    // Map texel to world-space, then normalize by terrain size for noise evaluation
    vec2 worldPos = u_coverageOrigin + uv * u_coverageSize;
    vec2 p = worldPos / u_terrainSize;
    gl_FragColor = Heightmap(p);
}
