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

#define BUFFER_SIZE iResolution.xy

COMMON_CODE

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

// --- Tree coverage determination ---
float GetTreesAmount(float height, float normalY, float occlusion, float ridgeMap, float waterHeight, float grassHeight) {
    return ((
        smoothstep(grassHeight + 0.05, grassHeight + 0.01, height + 0.01 + (occlusion - 0.8) * 0.05)
        * smoothstep(0.0, 0.4, occlusion)
        * smoothstep(0.95, 1.0, normalY)
        * smoothstep(-1.4, 0.0, ridgeMap)
        * smoothstep(waterHeight + 0.000, waterHeight + 0.007, height)
    ) - 0.5) / 0.6;
}

// --- Main heightmap generation ---
vec4 Heightmap(vec2 p) {
    float heightFunctionScale = 1.0;
    vec2 pHeight = p / heightFunctionScale;

    vec3 n = FractalNoise(pHeight, u_heightFrequency, u_heightOctaves, u_heightLacunarity, u_heightGain)
        * u_heightAmp * vec3(heightFunctionScale, 1.0, 1.0);

    float fadeTarget = clamp(n.x / (u_heightAmp * 0.6), -1.0, 1.0);
    n = n * 0.5 + vec3(0.5, 0, 0);

    float ridgeMap, debug;
    vec4 h = ErosionFilter(
        p, n, fadeTarget,
        u_erosionStrength, u_erosionGullyWeight, u_erosionDetail,
        vec4(u_ridgeRounding, u_creaseRounding, u_roundingInitMult, u_roundingOctaveMult),
        vec4(u_onsetInitial, u_onsetOctave, u_onsetRidgeInitial, u_onsetRidgeOctave),
        vec2(u_assumedSlopeValue, u_assumedSlopeAmount),
        u_erosionScale, u_octaves, u_lacunarity,
        u_gain, u_cellScale, u_normalization,
        ridgeMap, debug);

    float offset = mix(u_heightOffset, -fadeTarget, u_heightOffsetPreserve) * h.w;
    float eroded = n.x + h.x + offset;

    // Tree coverage + grass ground coverage
    float trees = -1.0;
    float grassCoverage = 0.0;
    {
        vec2 deriv = n.yz + h.yz;
        float normalY = 1.0 / sqrt(1.0 + dot(deriv, deriv));
        float treesAmount = GetTreesAmount(eroded, normalY, h.x / h.w + 0.5, ridgeMap, u_waterHeight, u_grassHeight);
        trees = (1.0 - pow(noised((p + 0.5) * 200.0).x * 0.5 + 0.5, 2.0) - 1.0 + 1.0 * treesAmount) * 1.5;
        if (trees > 0.0) {
            eroded += trees / 300.0;
        }

        // Grass ground coverage — bakes the grassHeight threshold so consumers
        // don't need it. Slope fade + detail noise applied at render resolution.
        float occ = clamp(h.x / h.w + 0.5, 0.0, 1.0);
        grassCoverage = 1.0 - smoothstep(
            u_grassHeight - 0.02,
            u_grassHeight + 0.04,
            eroded + (occ - 0.8) * 0.05
        );
    }

    // Output: height, erosion occlusion, grass coverage, tree amount
    // Auxiliary channels mapped to [0, 1] for clean texture interpolation
    float erosionOcclusion = clamp01(h.x / h.w * 0.5 + 0.5);
    float treesVal = clamp01(trees * 0.5 + 0.5);

    return vec4(eroded, erosionOcclusion, grassCoverage, treesVal);
}

void main() {
    vec2 fragCoord = gl_FragCoord.xy;
    if (fragCoord.x >= BUFFER_SIZE.x || fragCoord.y >= BUFFER_SIZE.y) {
        discard;
    }
    vec2 uv = fragCoord / BUFFER_SIZE;
    // Map texel to world-space, then normalize by terrain size for noise evaluation
    vec2 worldPos = u_coverageOrigin + uv * u_coverageSize;
    vec2 p = worldPos / u_terrainSize;
    gl_FragColor = Heightmap(p);
}
