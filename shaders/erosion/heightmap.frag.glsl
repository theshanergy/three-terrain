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
uniform float u_texelWorldSize;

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
        // On distant horizon tiers (u_texelWorldSize > 20m), skip sub-Nyquist erosion
        // octaves whose gullies are narrower than a texel. Preserving the spatial-mean
        // baseline height & magnitude keeps elevation seamless across tier boundaries
        // while cutting distant-tier GPU compute cost by 2x-5x and eliminating aliasing.
        float octaveWavelength = u_terrainSize / max(freq, 1e-5);
        if (u_texelWorldSize > 20.0 && octaveWavelength < u_texelWorldSize * 1.4) {
            heightAndSlope.x += fadeTarget * (1.0 - combiMask) * strength;
            magnitude += strength;
            fadeTarget *= (1.0 - combiMask);
            strength *= gain;
            freq *= lacunarity;
            roundingMult *= rounding.w;
            continue;
        }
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

// --- Wind-sculpted asymmetric sand dunes with analytical derivatives ---
// Wavelengths (~260m primary, ~165m secondary at terrainSize=4096) stay cleanly
// above the root atlas Nyquist limit so dune crests render silky-smooth.
vec3 SandDunes(vec2 p) {
    // Wind-aligned basis (crests cross-lit by prevailing sun for crisp slip-face shadow)
    const vec2 uDir = vec2(0.82, 0.5724);
    const vec2 vDir = vec2(-0.5724, 0.82);

    // Gentle low-frequency domain warp so dune chains curve, fork, and breathe organically
    vec3 w1 = noised(p * 3.2 + vec2(41.2, -18.6));
    vec2 dw1 = w1.yz * 3.2;

    float k1 = 14.5;
    float vCoord = dot(p, vDir) * 4.8;
    float phase1 = dot(p, uDir) * k1 + w1.x * 2.6 + sin(vCoord) * 0.65;
    vec2 dPhase1 = uDir * k1 + dw1 * 2.6 + vDir * (cos(vCoord) * 0.65 * 4.8);

    // Asymmetric wave (gentle windward back-slope, steeper leeward slip-face)
    float asym1 = phase1 + 0.34 * sin(phase1);
    float dAsym1 = 1.0 + 0.34 * cos(phase1);
    float wave1 = sin(asym1);
    float dWave1 = cos(asym1) * dAsym1;

    float r1 = sqrt(wave1 * wave1 + 0.055);
    float dune1 = 1.0 - r1;
    vec2 dDune1 = (-wave1 / r1) * dWave1 * dPhase1;

    // Secondary cross-rippling dune chains at slightly shifted angle
    const vec2 uDir2 = vec2(0.66, 0.7513);
    vec3 w2 = noised(p * 5.2 + vec2(-27.4, 63.1));
    vec2 dw2 = w2.yz * 5.2;
    float k2 = 23.0;
    float phase2 = dot(p, uDir2) * k2 + w2.x * 2.1;
    vec2 dPhase2 = uDir2 * k2 + dw2 * 2.1;
    float asym2 = phase2 + 0.25 * sin(phase2);
    float wave2 = sin(asym2);
    float dWave2 = cos(asym2) * (1.0 + 0.25 * cos(phase2));
    float r2 = sqrt(wave2 * wave2 + 0.14);
    float dune2 = 1.0 - r2;
    vec2 dDune2 = (-wave2 / r2) * dWave2 * dPhase2;

    // Vary dune height across multi-kilometer open desert basins and towering ergs
    float ergNoise = noised(p * 0.85 + vec2(-82.5, 19.3)).x;
    float ergAmp = 0.38 + 0.62 * smoothRange(-0.32, 0.42, ergNoise);

    float h = (dune1 * 0.72 + dune2 * 0.28) * ergAmp;
    vec2 dh = (dDune1 * 0.72 + dDune2 * 0.28) * ergAmp;

    // Broad rolling desert swells underneath the dune chains
    vec3 swell = FractalNoise(p + vec2(57.3, -23.7), 3.4, 2, 2.0, 0.45);
    return vec3(h * 0.064 + swell.x * 0.022, dh * 0.064 + swell.yz * 0.022);
}

// --- Tree coverage determination ---
// Trees thrive in BOTH lush flatland forests (broken by sunlit meadows) and up
// humid mountain foothills & saddles, while staying strictly clear of open
// dunes/deserts, semi-arid sand basins, sandy beaches, sheer cliffs, and snowfields.
float GetTreesAmount(
    float height, float normalY, float occlusion, float ridgeMap,
    float waterHeight, float grassHeight, float moisture, float humidW,
    float dryW, float beachW, float mountainW, vec2 p
) {
    // Neutral occlusion bias on flatlands (occlusion ≈ 0.5) so flatland forests
    // are not pushed below shoreline threshold; gullies still soften treeline.
    float treeHeight = height + (occlusion - 0.50) * 0.018;

    // Trees grow near humid rocky/grassy shores (~24m+) and step cleanly back
    // behind wide sandy beaches (~65m+) so pines never stand on beach sand.
    float shoreNoise = noised((p + vec2(23.4, -61.8)) * 9.0).x * 0.004;
    float shoreStart = waterHeight + mix(0.0055, 0.016, beachW) + shoreNoise;
    float shoreFade = smoothRange(shoreStart, shoreStart + 0.012, treeHeight);

    // Strictly tree-free in open deserts, sand dunes, and dry arid margins
    // (dryW > 0 whenever moisture < +0.06; keep forests strictly in humid soil/meadows).
    float dryNoise = noised((p + vec2(-15.7, 48.2)) * 5.2).x * 0.08;
    float dryFade = smoothRange(0.10, 0.36, moisture + dryNoise) * (1.0 - smoothRange(0.02, 0.25, dryW));
    dryFade = pow(dryFade, 1.15);

    float treelineNoise = noised((p + vec2(-71.2, 9.6)) * 5.5).x * 0.5 + 0.5;
    float localTreeline = grassHeight + mix(0.0, 0.032, humidW) + (treelineNoise - 0.5) * 0.028;
    float alpineFade = smoothRange(localTreeline + 0.018, localTreeline - 0.035, treeHeight);

    float slopeFade = smoothRange(0.87, 0.975, normalY);
    float stableSoil = smoothRange(-0.08, 0.24, occlusion);
    float ridgeFade = mix(0.10, 1.0, smoothRange(-1.25, -0.08, ridgeMap));

    // Flatlands break into expansive multi-kilometer forests and broad sunlit meadows
    float flatW = 1.0 - mountainW;
    float woodlandNoise = noised((p + vec2(33.7, -51.2)) * 1.35).x * 0.5 + 0.5;
    float woodlandDetail = noised((p + vec2(-84.2, 17.9)) * 4.8).x * 0.5 + 0.5;
    float flatWoodland = smoothRange(0.28, 0.58, woodlandNoise * 0.80 + woodlandDetail * 0.20);
    float biomePattern = mix(1.0, mix(0.04, 1.15, flatWoodland), flatW);

    return clamp01(shoreFade * alpineFade * slopeFade * stableSoil * ridgeFade * dryFade * biomePattern);
}

// --- Main heightmap generation ---
vec4 Heightmap(vec2 pIn) {
    // World seed offsets every noise domain — same seed, same world.
    vec2 p = pIn + climateSeedOffset();

    // Climate fields:
    // - continentalness: ocean → coastline → inland
    // - moisture: arid open dunes/deserts ↔ steppe ↔ lush humid forests/alpine
    // - orogeny: broad flatlands (forests & dune seas) vs mountain ranges/mesas
    vec3 cD = climateContinent(p);
    float climateM = climateMoisture(p);
    vec3 oD = climateOrogeny(p);
    float landW = climateLandW(cD.x);
    float inlandW = climateInlandW(cD.x);
    float humidW = climateHumidW(climateM);
    float dryW = climateDryW(climateM);
    float orogenyW = climateOrogenyW(oD.x);
    float beachW = climateBeachW(p, climateM);

    float mountainW = inlandW * orogenyW;
    float duneW = landW * dryW * (1.0 - mountainW * 0.85);
    float flatHumidW = landW * humidW * (1.0 - mountainW);

    // Continental base elevation (ocean floor → beach shelf/bluff → flatland → mountains)
    vec3 cont = climateContinentalOffset(cD, oD, u_waterHeight, humidW, beachW);

    // Smooth beach coves right near the waterline so sandy shores slope gently
    // into the sea while keeping inland dunes and headlands sculptural.
    float coastBeachSmooth = beachW * (1.0 - smoothRange(-0.18, 0.02, cD.x));
    float baseScale = mix(0.28, mix(0.62, 1.0, mountainW), landW) * (1.0 - coastBeachSmooth * 0.68);
    float duneScale = landW * (1.0 - coastBeachSmooth * 0.60);

    // Biome-specific local relief (skip zero-weight noise branches for 35-50% faster bakes)
    vec3 flatRelief = vec3(0.0);
    if (dryW < 0.999 && mountainW < 0.999) {
        vec3 flatHills = FractalNoise(p + vec2(-112.4, 68.9), 1.65, 3, 2.0, 0.45) * 0.044;
        vec3 gentleMicro = FractalNoise(p + vec2(57.3, -23.7), 4.8, 2, 2.0, 0.4) * 0.016;
        flatRelief = flatHills + gentleMicro;
    }
    vec3 duneRelief = vec3(0.0);
    if (dryW > 0.001 && duneScale > 0.001 && mountainW < 0.999) {
        float duneCoastRamp = smoothRange(-0.19, 0.06, cD.x);
        duneRelief = SandDunes(p) * (0.18 + 0.82 * duneCoastRamp);
    }
    vec3 relief = mix(flatRelief * baseScale, duneRelief * duneScale, dryW);
    if (mountainW > 0.001) {
        vec3 mRelief = FractalNoise(p, u_heightFrequency, u_heightOctaves, u_heightLacunarity, u_heightGain) * (u_heightAmp * 1.45);
        relief = mix(relief, mRelief * baseScale, mountainW);
    }

    // Gentle low-frequency rolling hills across humid inland transitions/foothills
    float foothillW = landW * smoothRange(-0.04, 0.34, cD.x) * humidW * (1.0 - mountainW * 0.55);
    if (foothillW > 0.001) {
        vec3 foothillNoise = FractalNoise(p + vec2(-112.4, 68.9), 1.45, 3, 2.0, 0.45);
        vec3 foothillHills = vec3(foothillNoise.x * 0.5 + 0.5, foothillNoise.yz * 0.5) * 0.036;
        relief += foothillHills * foothillW;
    }

    float fadeTarget = clamp(relief.x / (u_heightAmp * 0.6), -1.0, 1.0);
    vec3 n = relief * 0.5 + vec3(0.5, 0.0, 0.0) + cont;

    // Erosion carves deeply in alpine ranges and desert mesas, lightly shapes
    // humid flatlands, and leaves wind-swept sand dunes silky and un-gullied.
    float terrainErosionFactor = mix(mix(0.20, 0.04, duneW), 1.0, mountainW);
    float strength = u_erosionStrength * terrainErosionFactor * mix(0.30, 1.0, landW);
    float gullyWeight = u_erosionGullyWeight * mix(mix(0.14, 0.02, duneW), 1.0, mountainW);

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
        float occ = h.x / max(h.w, 1e-5) + 0.5;
        float treesAmount = GetTreesAmount(
            eroded, normalY, occ, ridgeMap,
            u_waterHeight, u_grassHeight, climateM, humidW, dryW, beachW, mountainW, p
        );

        // Stand & glade structure: cohesive forests with natural clearings
        float standNoise = noised((p + vec2(17.1, -29.4)) * 7.5).x * 0.5 + 0.5;
        float standMask = smoothRange(0.08, 0.58, standNoise);
        float gapNoise = noised((p + vec2(-41.0, 77.7)) * 26.0).x * 0.5 + 0.5;
        float gapMask = smoothRange(0.14, 0.82, gapNoise);
        // Flatland woods stay slightly more cohesive inside woodland stands
        float standFloor = mix(0.14, 0.34, flatHumidW);
        float forestPatch = mix(standFloor, 1.20, standMask) * mix(0.45, 1.0, gapMask);
        treesAmount = clamp01(treesAmount * forestPatch);

        // Clump noise wavelength (terrainSize / 90 ≈ 45m) stays above the root
        // blend map's Nyquist limit (2 × 16m texels) to avoid moiré tree grids.
        float treeClump = pow(noised((p + 0.5) * 90.0).x * 0.5 + 0.5, 1.5);
        trees = (treesAmount * 1.60 - treeClump * 0.54) * 1.55;
        if (trees > 0.0) {
            eroded += trees / 300.0;
        }

        // Green ground coverage — lush flatland meadows, coastal bluffs, forested
        // foothills, and alpine pastures; open deserts/dunes & sandy beaches stay 0.
        float occClamped = clamp01(occ);
        float alpineCoverHeight = eroded + (occClamped - 0.55) * 0.018;

        // Multi-scale organic breakup so biome edges feather naturally (never contours)
        float edgeBreakup = noised((p + vec2(62.3, -44.7)) * 6.5).x * 0.65
                          + noised((p + vec2(-29.1, 88.4)) * 18.0).x * 0.35;

        // Use raw eroded height near the shoreline (never offset by erosion occlusion!)
        // so non-beach humid coasts carry lush grass right down to the waterline, while
        // sandy beach coves step grass cleanly back inside the beach layer's full zone.
        float beachSetback = smoothRange(0.24, 0.68, beachW);
        float coastStart = u_waterHeight + mix(-0.0005, 0.0055, beachSetback) + edgeBreakup * 0.0016;
        float coastEnd   = coastStart + mix(0.0022, 0.0055, beachSetback);
        float lowlandFade = smoothRange(coastStart, coastEnd, eroded);

        float alpineNoise = edgeBreakup * 0.024;
        float alpineGrassFade = 1.0 - smoothstep(u_grassHeight + 0.02 + alpineNoise, u_grassHeight + 0.11 + alpineNoise, alpineCoverHeight);

        // Organically feathered moisture boundary:
        // m < -0.20 = pure open desert/dunes; -0.20..0.10 = golden steppe; > 0.10 = lush green
        float greenMoisture = smoothRange(-0.20, 0.10, climateM + edgeBreakup * 0.22);
        float meadowCover = lowlandFade * alpineGrassFade * greenMoisture;

        // Anchor pine stands onto mossy meadow/forest floor (both flatland & mountain)
        float forestFloorBoost = clamp01(treesAmount * 1.2) * lowlandFade;
        grassCoverage = clamp01(max(meadowCover, forestFloorBoost * 0.90));
    }

    // Output: height, erosion occlusion, grass coverage, tree amount
    // Auxiliary channels mapped to [0, 1] for clean texture interpolation
    float erosionOcclusion = clamp01(h.x / max(h.w, 1e-5) * 0.5 + 0.5);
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
