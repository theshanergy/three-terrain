// GPU erosion heightmap compute shader
// Generates a heightfield with slope-directed procedural erosion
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

CLIMATE_CODE

COMMON_CODE

// --- Phacelle noise for erosion patterns ---
vec2 PhacelleNoise(vec2 p, vec2 sideDir, float normalization) {
    // A 3×3 neighbourhood is complete with 0.28 cell jitter and compact
    // 1.21 cell support. Omitted centres are always at least 1.22 away.
    vec2 pInt = floor(p + 0.5);
    vec2 pFrac = p - pInt;
    uint base = c_lattice(pInt);
    vec2 phaseDir = vec2(0.0);
    float weightSum = 0.0;
    for (int i = -1; i <= 1; i++) {
        for (int j = -1; j <= 1; j++) {
            vec2 gridOffset = vec2(i, j);
            uint gridPoint = base + uint(i) * C_STEP_X + uint(j) * C_STEP_Z;
            vec2 jitter = c_gradient(gridPoint);
            vec2 randomOffset = jitter * 0.28;
            vec2 vectorFromCellPoint = pFrac - gridOffset - randomOffset;
            float sqrDist = dot(vectorFromCellPoint, vectorFromCellPoint);
            float weight = exp(-sqrDist * 2.6);
            weight = max(0.0, weight - 0.0225);
            weightSum += weight;
            // Use the low byte of the hashed X jitter for phase. Otherwise
            // every cell anchors a crest and a steady slope reveals the grid.
            float waveInput = dot(vectorFromCellPoint, sideDir) + TAU * fract(jitter.x * 128.0);
            phaseDir += vec2(cos(waveInput), sin(waveInput)) * weight;
        }
    }
    // Fade smoothly where waves cancel. Hard normalization makes a
    // visible crease where the phase length crosses the floor.
    float floorLength = max(1.0 - normalization, 1e-6) * weightSum;
    float inv = inversesqrt(dot(phaseDir, phaseDir) + floorLength * floorLength);
    return phaseDir * inv;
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
    float gain, float cellScale, float normalization, out float ridgeMap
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

    // Rotate the lattice between octaves. Rotate the sampling direction
    // with it so the slope passed to each tributary stays in world space.
    const mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
    vec2 axis = turn[0];
    float distantCutoff = u_texelWorldSize > 20.0 ? u_texelWorldSize * 1.4 / u_terrainSize : 0.0;
    for (int i = 0; i < octaves; i++) {
        // On distant horizon tiers (u_texelWorldSize > 20m), skip sub-Nyquist erosion
        // octaves whose gullies are narrower than a texel. Preserving the spatial-mean
        // baseline height & magnitude keeps elevation seamless across tier boundaries
        // while cutting distant-tier GPU compute cost by 2x-5x and eliminating aliasing.
        if (distantCutoff * max(freq, 1e-5) > 1.0) {
            heightAndSlope.x += fadeTarget * (1.0 - combiMask) * strength;
            magnitude += strength;
            fadeTarget *= (1.0 - combiMask);
            strength *= gain;
            freq *= lacunarity;
            roundingMult *= rounding.w;
            continue;
        }
        vec2 across = safe_normalize(gullySlope).yx * vec2(-1.0, 1.0) * cellScale * TAU;
        mat2 frame = mat2(axis, -axis.y, axis.x);
        vec2 wave = PhacelleNoise((frame * p) * freq, frame * across, normalization);
        axis = turn * axis;
        // Turn gradually with the parent channel's cross-slope. At its
        // bottom the turn falls to zero, keeping the main channel intact.
        vec3 gullies = vec3(wave.x, -wave.y * freq * across);
        gullySlope += gullies.yz * (0.7 + 0.7 * combiMask) * strength * gullyWeight;
        vec3 fadedGullies = mix(vec3(fadeTarget, 0.0, 0.0), gullies * gullyWeight, combiMask);
        heightAndSlope += fadedGullies * strength;
        magnitude += strength;
        fadeTarget = fadedGullies.x;
        float sloping = abs(wave.y);
        float roundingForOctave = mix(rounding.y, rounding.x, clamp01(wave.x + 0.5)) * roundingMult;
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
    vec3 heightAndSlopeDelta = heightAndSlope - inputHeightAndSlope;
    return vec4(heightAndSlopeDelta, magnitude);
}

// --- Fractal noise for base terrain height ---
vec3 FractalNoise(vec2 p, float freq, int octaves, float lacunarity, float gain) {
    vec3 n = vec3(0.0);
    float nf = freq;
    float na = 1.0;
    for (int i = 0; i < octaves; i++) {
        n += c_noised(p * nf) * na * vec3(1.0, nf, nf);
        na *= gain;
        nf *= lacunarity;
    }
    return n;
}

float smoothRange(float a, float b, float x) {
    float t = clamp((x - a) / (b - a), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

// A dune crest repeats every PI radians. The doubled phase keeps every
// slip face on the same side of the wind, with a gentler stoss slope.
vec3 duneCrest(vec3 phase, float skew) {
    float a = phase.x - skew * cos(2.0 * phase.x);
    float wave = sin(a);
    float r = sqrt(wave * wave + 0.008);
    float slope = (-wave / r) * cos(a) * (1.0 + 2.0 * skew * sin(2.0 * phase.x));
    return vec3(1.0 - r, slope * phase.yz);
}

// Wind-aligned dunefields alternate with exposed low, rolling sand sheets.
// Crest spacing is about 400 m, 220 m and 95 m at the default scale.
vec3 SandDunes(vec2 p, out float sand) {
    vec3 swell = FractalNoise(p + vec2(57.3, -23.7), 3.4, 2, 2.0, 0.45);
    vec3 relief = swell * 0.029;
    float supply = c_noise(p * 0.85 + vec2(-82.5, 19.3));
    sand = 0.16 + 0.84 * smoothRange(-0.36, 0.23, supply);
    // Carry the mean sand height into roots coarser than a half-period.
    if (u_texelWorldSize >= u_terrainSize / 20.0) {
        relief.x += 0.012 * sand + 0.0006;
    } else {
        const vec2 wind = vec2(0.82, 0.5724);
        const vec2 crosswind = vec2(0.953, -0.303);
        vec3 warp = c_noised(p * 4.8 + vec2(41.2, -18.6));
        vec3 ripple = c_noised(p * 9.2 + vec2(-27.4, 63.1));
        vec3 bend = c_noised(p * 0.76 + vec2(15.3, 3.84)) * vec3(15.0, 11.40, 11.40);
        vec3 phase = bend + vec3(dot(p, wind), wind) * 32.0 + warp * vec3(3.75, 18.0, 18.0);
        vec3 crossPhase = bend * 1.42 + vec3(dot(p, crosswind), crosswind) * 58.0 + ripple * vec3(2.7, 24.84, 24.84);
        // A second seasonal wind forms intersecting arms in the lee of the
        // long reversing dunes. Sand sheets break both into shorter arcs.
        float lee = smoothRange(-0.28, 0.17, ripple.x - warp.x * 0.37);
        relief += duneCrest(phase, 0.21) * (0.024 - 0.006 * lee) * sand;
        relief += duneCrest(crossPhase, 0.13) * (0.003 + 0.008 * lee) * sand;
        if (u_texelWorldSize < u_terrainSize / 92.0) {
            vec3 arc = c_noised(p * 24.3 + 62.8);
            vec3 crest = phase * 3.73 + crossPhase * 0.39 + arc * vec3(3.2, 77.76, 77.76);
            float spill = smoothRange(-0.22, 0.21, ripple.x + warp.x * 0.54 - arc.x * 0.32);
            relief += duneCrest(crest, 0.18) * (0.00035 + spill * (0.0027 + sand * 0.0006));
        } else {
            relief.x += 0.00065 + 0.0001 * sand;
        }
    }
    return relief;
}

// Oriented, folded bedrock forms long divides above some high basins.
// Carry the derivative through the fold so erosion follows the shoulders.
vec3 alpineDivide(vec2 p, vec3 mountains) {
    const mat2 strike = mat2(1.38, 0.39, -0.85, 0.66);
    vec2 q = strike * p + vec2(21.8, -43.7);
    vec3 fold = c_noised(q) + c_noised(q * 2.81 + 38.2) * vec3(0.12, 0.3372, 0.3372);
    float r = sqrt(fold.x * fold.x + 0.009);
    float ridge = max(1.0 - 1.95 * r, 0.0);
    float lift = ridge * ridge * mountains.x * mountains.x;
    vec2 d = -1.95 * fold.x / r * (fold.yz * strike);
    vec2 grad = 2.0 * ridge * mountains.x * (d * mountains.x + ridge * mountains.yz);
    return vec3(lift, grad);
}

// Incise the uplift first so the erosion filter can follow both walls.
// Wet ranges have broad glacial troughs and hanging side valleys. The
// same cuts narrow into shallow washes and canyons through dry mesas.
vec3 carveTrough(vec2 p, vec3 continent, float humid, inout vec3 mountains) {
    const mat2 strike = mat2(0.87, -0.31, 0.57, 0.61);
    vec2 q = strike * p + vec2(-14.31, 86.24);
    vec3 path = c_noised(q) + c_noised(q * 2.03 + 27.8) * vec3(0.135, 0.27405, 0.27405);
    vec3 bend = c_noised(q * 5.42 - 38.3) * vec3(0.057, 0.30894, 0.30894)
        + c_noised(q * 12.7 + 63.1) * vec3(0.021, 0.2667, 0.2667);
    path.yz = path.yz * strike;
    path += (continent + vec3(0.11, 0.0, 0.0)) * 0.13;
    bend.yz = bend.yz * strike;
    // Let the stream meander across the floor without steering the whole
    // mountain face (and every smaller gully) around each tight bend.
    vec3 route = path + bend;
    path += 0.36 * bend;
    if (abs(path.x) >= 0.284 && abs(route.x) >= 0.31) return vec3(0.32, -1.0, 0.0);

    vec3 catchment = c_noised(q * 1.53 - vec2(33.71, 25.6));
    float ds;
    float supply = c_smoothstepD(-0.46, 0.19, catchment.x, ds);
    vec2 dSupply = ds * 1.53 * (catchment.yz * strike);
    float spread = mix(0.089, 0.104, humid);
    float width = mix(0.091, 0.18, humid) + spread * supply;
    float power = mix(0.46, 0.85, humid);
    float depth = 0.1 + power * supply;
    float u = path.x / width;
    // The cut and its first two derivatives vanish at the shoulders.
    // This keeps the fall line continuous as the valley joins the upland.
    float shoulder = max(1.0 - u * u, 0.0);
    float carve = shoulder * shoulder * shoulder;
    vec2 du = (path.yz - u * spread * dSupply) / width;
    vec2 dCarve = -6.0 * shoulder * shoulder * u * du;
    vec2 dCut = depth * dCarve + carve * power * dSupply;
    float cut = carve * depth;
    mountains.yz = mountains.yz * (1.0 - cut) - mountains.x * dCut;
    mountains.x *= 1.0 - cut;
    return vec3(route.x, catchment.x, length(route.yz));
}

// Reuse the incision and joint lines to form one continuous alignment
// from a glacial trough to its lowland floodplain. Wetter pockets widen
// into lakes. Intermittent bars break up shallow channels in softer beds.
float drainage(vec2 p, vec3 route, vec2 rock, float humid, float land, inout float h) {
    float rain = smoothRange(-0.14, 0.018, route.y) * smoothRange(0.31, 0.22, abs(route.x));
    if (rain <= 0.0) return 0.0;
    float bend = dot(rock, vec2(0.061, 0.022));
    float channel = route.x + bend;
    float width = clamp(0.62 + 0.35 * route.z, 0.63, 1.15);
    float wash = smoothRange(0.058 * width, 0.004 * width, abs(channel));
    float altitude = h - u_waterHeight;
    float flood = rain * humid * land * smoothRange(0.080, 0.034, altitude);
    if (flood > 0.0 && altitude > -0.012) {
        float gravel = u_texelWorldSize < u_terrainSize / 60.0
            ? c_noise(mat2(39.4, -12.3, 18.6, 72.3) * p + 54.8) : 0.0;
        float lake = smoothRange(0.125, 0.32, route.y + 0.24 * rock.x);
        float edge = (0.002 + 0.045 * lake) * width;
        // Inside bends accrete low terraces. The opposite bank stays steep.
        float lean = clamp(channel / 0.025, -1.0, 1.0);
        float margin = smoothRange(-0.35, 0.38, lean * (rock.x - 0.18 * rock.y));
        float apron = (0.084 + 0.046 * lake) * width * (0.84 + 0.42 * margin);
        float u = (abs(channel + 0.0036 * gravel) - edge) / apron;
        float bench = 0.18 * smoothRange(0.0, 0.28, u) + 0.82 * smoothRange(0.28, 1.0, u);
        float pool = 1.0 - mix(smoothRange(0.0, 1.0, u), bench, margin);
        float bar = smoothRange(0.07, 0.34, rock.y + 0.36 * rock.x) * smoothRange(0.39, 0.81, margin);
        float bed = -0.0021 + 0.0026 * bar - 0.0042 * lake + 0.0014 * gravel;
        h -= max(altitude - bed, 0.0) * pool * flood;
        wash = max(wash, pool * humid);
    }
    return wash * rain * land;
}

// Loose blocks on the talus below sandstone cliffs. Each tilted plane
// ends before the nearest omitted neighbour (0.76 cells).
float looseBlocks(vec2 p) {
    vec2 cell = floor(p);
    vec2 local = p - cell;
    uint base = c_lattice(cell);
    float h = 0.0;
    for (int i = 0; i <= 1; i++) {
        for (int j = 0; j <= 1; j++) {
            uint index = base + uint(i) * C_STEP_X + uint(j) * C_STEP_Z;
            vec2 shift = c_gradient(index);
            vec2 shape = c_gradient(index ^ 0x523041b3u);
            vec2 d = local - vec2(i, j) - 0.24 * shift;
            vec2 axis = normalize(vec2(1.0, 0.91 * shape.x));
            vec2 uv = vec2(dot(d, axis), dot(d, vec2(-axis.y, axis.x)));
            vec2 size = vec2(0.43, 0.294) + vec2(0.161, 0.129) * shift.yx;
            vec2 edge = size * 0.51 - abs(uv);
            float bevel = 0.71 * (edge.x + edge.y) + 0.22 * shape.x * uv.x - 0.063;
            float gap = min(min(edge.x, edge.y), bevel);
            float dip = uv.x * shift.x - uv.y;
            float top = 0.15 + 0.09 * shape.y - 0.24 * dip;
            float split = max(0.0, 0.047 - abs(uv.x + shape.x * uv.y + 0.12 * shift.y));
            float block = min(top, 1.52 * (gap + 0.032)) - 1.07 * split;
            h = max(h, max((gap + 0.185) * 0.29, block));
        }
    }
    return h;
}

// Thin hard beds stand above broad talus aprons. A gentle regional dip
// makes caprock line up between adjacent mesas without a global staircase.
float caprock(vec2 p, float height, vec2 joints) {
    float dip = c_noise(p * 0.38 + vec2(58.1, -81.2)) * 0.014;
    float h = height - u_waterHeight - dip - 0.009 * joints.x;
    float split = joints.y * 0.009;
    float lower = smoothRange(0.035, 0.046, h + split);
    float rim = smoothRange(0.055, 0.065, h - 0.65 * split);
    float cap = smoothRange(0.081, 0.092, h + 0.54 * split);
    float intact = smoothRange(-0.24, 0.13, joints.x + 0.66 * joints.y);
    float bench = h * 0.37 + lower * 0.014 + rim * 0.017 + cap * (0.019 + 0.016 * intact);
    float profile = (bench - h) * smoothRange(0.022, 0.060, h) * (0.80 + 0.20 * intact);
    if (h < 0.015 || u_texelWorldSize >= u_terrainSize / 30.0) return profile;

    // Joints cut through the rim and its softer supporting beds. Partly
    // detached slabs ride down broad aprons between the wash channels.
    vec2 q = mat2(35.7, 14.4, -18.3, 27.1) * p + 0.58 * joints;
    float spur = c_noise(q - 32.7);
    float chip = u_texelWorldSize < u_terrainSize / 74.0
        ? c_noise(mat2(1.83, -0.54, 0.17, 2.16) * q + 55.1) : 0.0;
    float runs = 0.65 * joints.y + 0.38 * spur - 0.21 * joints.x;
    float gully = max(0.0, 0.17 - abs(runs + 0.067 * chip));
    float crack = max(0.0, 0.15 - abs(spur - 0.58 * joints.x + 0.22 * chip));
    float scarp = 0.003 * spur - 0.036 * gully - 0.015 * crack;
    scarp *= 0.27 + 0.54 * smoothRange(0.076, 0.088, h);
    float scree = clamp((chip + 0.54 * spur + 0.32 * joints.y - 0.09) * 0.008, 0.0, 0.0018);
    float apron = smoothRange(0.072, 0.053, h) * smoothRange(0.048, 0.21, abs(runs));
    apron *= 0.31 + 0.69 * smoothRange(0.03, 0.20, abs(joints.x + 0.54 * joints.y));
    float debris = 0.0;
    if (apron > 0.0 && u_texelWorldSize < u_terrainSize / 70.0) {
        vec2 debrisField = mat2(28.3, -11.2, 15.7, 38.4) * p + vec2(21.87, -15.3) + 0.34 * joints
            + 0.14 * vec2(spur, -chip);
        debris = apron * (looseBlocks(debrisField) * 0.026 + scree);
    }
    return profile + (scarp + debris) * smoothRange(0.015, 0.041, h);
}

// Let tilted beds interrupt the steepest exposed rock faces.
float headwall(vec2 p, vec2 joints, float h) {
    // Project the dipping beds through the eroded relief. Offsetting
    // smoothstep by the phase matches both ends of the repeating profile.
    float unit = (h + dot(p, vec2(-0.24, 0.10))) * 23.7;
    float rim = fract(unit + 0.29 * joints.x + 0.14 * joints.y);
    float bench = smoothRange(0.27, 0.62, rim) - rim;
    float block = smoothRange(-0.31, 0.19, joints.x - joints.y * 0.35);
    float crag = 0.005 * block * bench;
    if (u_texelWorldSize < u_terrainSize / 82.0) {
        vec2 q = mat2(11.2, 4.3, -4.3, 11.2) * p + 0.31 * joints + vec2(51.39, 23.84);
        vec2 z = mat2(3.1, -1.5, 1.4, 3.1) * q + joints.yx * 0.39;
        float seam = c_noise(z + 53.7);
        float flake = min(0.15, abs(seam + 0.17 * joints.y)) - 0.092;
        crag += 0.006 * (flake + 0.56 * seam + 0.36 * joints.y);
    }
    return crag;
}

// Below the steep walls glacial till forms long broken ridges on
// the margins of the ice path, leaving room in the middle for runoff.
float moraine(vec2 p, float channel, vec2 joints, float shelter, inout float height) {
    float h = height - u_waterHeight;
    float valley = shelter * smoothRange(0.023, 0.055, h) * smoothRange(0.148, 0.093, h);
    valley *= smoothRange(0.112, 0.043, abs(channel));
    if (valley <= 0.0 || u_texelWorldSize >= u_terrainSize / 64.0) return 0.0;

    vec2 q = mat2(34.7, -15.1, 19.3, 42.3) * p + 0.45 * joints;
    float gravel = c_noise(q + vec2(-25.1, 63.9));
    float margin = abs(channel + 0.0085 * joints.y + 0.004 * gravel) - (0.036 + 0.013 * joints.x);
    float rib = max(0.0, 1.0 - max(-margin * 66.0, margin * 29.0));
    float cap = clamp(0.43 + 1.98 * (joints.x + 0.91 * joints.y + 0.54 * gravel), 0.0, 1.0);
    float stone = clamp(2.8 * (gravel - 0.46 * joints.y), 0.0, 0.83);
    float till = min(1.27 * rib, 0.17 + 0.74 * cap) + 0.29 * stone;
    height += valley * (0.0036 * till + 0.0026 * gravel);
    return valley * smoothRange(0.29, 0.91, till);
}

// Sheltered cirques collect a deep apron of snow. Firn softens some
// ledges, with narrower ribs and scours across the exposed upper slopes.
float snowDrift(vec2 p, vec2 slope, vec2 joints) {
    float lee = smoothRange(-0.85, 0.65, dot(slope, vec2(0.39, 0.92)));
    float basin = smoothRange(-0.37, 0.19, joints.x + 0.39 * joints.y);
    float drift = 0.004 + 0.012 * lee + 0.010 * basin;
    if (u_texelWorldSize < u_terrainSize / 90.0) {
        vec2 q = mat2(58.6, -17.4, 31.7, 104.3) * p + 2.3 * joints;
        float scour = c_noise(q - 45.2);
        drift += (0.003 * lee + 0.0014) * (0.21 - abs(scour));
    }
    return drift;
}

// Continue the inland beds into the sea. Depth eats into the sides of
// each headland, so only the most resistant rock survives offshore.
float waveCutShelf(vec2 p, float h, float bedrock, float plate, float joint, float chips) {
    float shoal = smoothRange(-0.024, -0.005, h);
    if (shoal <= 0.0) return 0.0;

    float weak = c_noise(p * 0.82 + vec2(13.7, -63.1));
    float hard = smoothRange(-0.025, -0.27, weak);
    float fault = abs(joint + 0.42 * plate + 0.15 * chips);
    float channel = max(0.0, 0.18 - fault);
    float margin = bedrock - 0.35 * weak + (0.29 + 0.26 * hard) * joint + 0.088 * chips
        - 0.65 * channel + 12.0 * min(h, 0.0);
    float roof = 0.005 + 0.022 * bedrock + 0.004 * plate + 0.012 * joint - 0.025 * channel
        + 0.018 * hard;

    // Incise the exposed face more deeply than the roof. A shallow toe
    // extends past the cliff and falls away below the waterline.
    float fracture = u_texelWorldSize < u_terrainSize / 52.0
        ? c_noise(mat2(17.4, 36.1, -29.0, 65.8) * p + vec2(plate, joint) * 1.8) : 0.0;
    float cut = max(0.0, 0.17 - abs(chips + 0.34 * joint + 0.32 * fracture));
    float breakers = smoothRange(0.008, -0.004, h);
    float face = (margin - 0.041 + 0.041 * fracture - 0.24 * cut) * mix(0.032, 0.17, breakers);
    float toe = 0.028 * (margin + 0.035) - 0.010 * cut;
    float cliff = max(0.0, min(roof - 0.005 * cut, max(face, toe)));
    return shoal * (cliff + 0.0025 * joint + 0.002 * chips - 0.00115);
}

// Erosion leaves the same resistant strata as outcrops on the plains,
// wave-cut headlands and stacks at sea. Open beaches and dune seas bury
// most of this relief. Talus shoulders are broader than the resistant rims.
float weatheredBeds(vec2 p, float h, float beach, float dry, float sand, float mountain, out vec2 joints) {
    joints = vec2(0.0);
    float shelf = smoothRange(-0.045, -0.008, h);
    if (shelf <= 0.0) return 0.0;

    float low = smoothRange(0.092, 0.014, h);
    float mass = c_noise(p * 2.2 + vec2(19.1, -41.4));
    float plate = c_noise(p * 5.42 + vec2(10.41, 31.21));
    vec2 bed = mat2(9.4, 8.3, -6.7, 13.5) * p + vec2(plate, -mass) * 0.84;
    float joint = u_texelWorldSize < u_terrainSize / 24.0 ? c_noise(bed + 30.21) : 0.0;
    float chips = u_texelWorldSize < u_terrainSize / 52.0
        ? c_noise(mat2(2.2, -0.91, 0.77, 2.67) * bed - 19.31) + c_noise(bed * 5.37 + 91.8) * 0.38 : 0.0;

    joints = vec2(plate, joint + chips * 0.42);
    float shore = smoothRange(0.025, 0.003, h);
    float openBeach = smoothRange(0.31, 0.89, beach) * shore;
    float marine = smoothRange(0.016, 0.002, h) * (1.0 - openBeach);
    float exposure = shelf * (1.0 - 0.95 * sand) * (1.0 - 0.88 * openBeach);
    float group = smoothRange(-0.17, 0.19, mass + plate * 0.32);
    // The broad beds impound lowland lakes. Keep their fine fractures
    // on the exposed rims, with gentler aprons masking the small chips.
    float bedrock = mass * 0.66 + plate * 0.91;
    float rock = bedrock + joint * 0.65 + chips * 0.24;
    float talus = smoothRange(-0.16, 0.46, bedrock + 0.29 * joint + 0.03 * chips);
    float rim = smoothRange(0.19, 0.35, rock);
    float bluff = talus * (0.003 + 0.008 * group + 0.003 * dry);
    bluff += talus * (0.003 * joint + 0.001 * chips + 0.004 * plate);
    float crest = 0.002 * group;
    crest += dry * clamp(0.036 - h - bluff + 0.003 * mass, 0.001, 0.017) * group;
    bluff += rim * crest;

    // Follow the weak seams into meandering gullies, tidal channels and
    // washes. Low banks give way to gravelly beach berms on sandy shores.
    float seam = plate + joint * 0.41 + chips * 0.14;
    float wash = smoothRange(0.094, 0.010, abs(seam)) * smoothRange(0.32, -0.12, mass);
    float banks = joint * 0.0023 + chips * 0.00072 - wash * 0.0014;
    float berm = smoothRange(0.006, -0.002, abs(h - 0.0013));
    float foothill = smoothRange(0.02, 0.19, mountain) * smoothRange(0.013, 0.039, h);
    float shape = (bluff + banks) * low * (1.0 - 0.53 * foothill);
    float slot = max(0.0, 0.22 - abs(plate * 0.31 + joint * 0.68 + chips * 0.36));
    float buttress = plate * 0.27 + joint * 0.68 + chips * 0.34 - slot;
    float granite = smoothRange(0.082, 0.34, plate + 0.42 * joint - mass * 0.37);
    shape += (1.0 - low) * mix(buttress * (0.002 + 0.002 * mountain) +
        granite * mountain * 0.004, buttress * 0.005, dry);
    if (marine > 0.0) {
        float platform = waveCutShelf(p, h, bedrock, plate, joint, chips);
        shape = mix(shape, platform, marine);
    }
    return shape * exposure
        + (0.0012 * chips + berm * 0.00094) * openBeach * shelf;
}

// --- Tree coverage determination ---
// Trees thrive in BOTH lush flatland forests (broken by sunlit meadows) and up
// humid mountain foothills & saddles, while staying strictly clear of open
// dunes/deserts, semi-arid sand basins, sandy beaches, sheer cliffs, and snowfields.
float GetTreesAmount(
    float height, float normalY, float occlusion, float ridgeMap,
    float waterHeight, float grassHeight, float moisture, float humidW,
    float beachW, float mountainW, vec2 p, float shelter, float river, float coastal
) {
    // Neutral occlusion bias on flatlands (occlusion ≈ 0.5) so flatland forests
    // are not pushed below shoreline threshold; gullies still soften treeline.
    float treeHeight = height + (occlusion - 0.50) * 0.018;

    // Trees grow near humid rocky/grassy shores (~24m+) and step cleanly back
    // behind wide sandy beaches (~65m+) so pines never stand on beach sand.
    float shoreNoise = -shelter * 0.004;
    float shoreStart = waterHeight + mix(0.0055, 0.016, beachW) + shoreNoise;
    shoreStart = mix(shoreStart, waterHeight + 0.0028 + shoreNoise, river);
    // Short groves can take hold above the spray on the sheltered side
    // of a rocky cape. Keep sand bars and exposed stacks open.
    shoreStart = mix(shoreStart, waterHeight + 0.0028, coastal);
    float shoreWidth = mix(0.012 - 0.005 * river, 0.0045, coastal);
    float shoreFade = smoothRange(shoreStart, shoreStart + shoreWidth, treeHeight);

    // Sheltered stands extend a little way into the meadow transition.
    float dryNoise = shelter * 0.11;
    float dryFade = smoothRange(0.10, 0.36, moisture + dryNoise);
    dryFade = pow(dryFade, 1.15);

    float localTreeline = grassHeight + mix(0.0, 0.032, humidW) + shelter * 0.018;
    float alpineFade = smoothRange(localTreeline + 0.018, localTreeline - 0.035, treeHeight);

    float slopeFade = smoothRange(0.87, 0.975, normalY);
    float stableSoil = smoothRange(-0.08, 0.24, occlusion);
    float ridgeFade = mix(0.10, 1.0, smoothRange(-1.25, -0.08, ridgeMap));

    // Flatlands break into expansive multi-kilometer forests and broad sunlit meadows
    float flatW = 1.0 - mountainW;
    float woodlandNoise = c_noise((p + vec2(33.7, -51.2)) * 1.35) * 0.5 + 0.5;
    float flatWoodland = smoothRange(0.28, 0.58, woodlandNoise * 0.80 + 0.10 + shelter * 0.12);
    float biomePattern = mix(1.0, mix(0.04, 1.15, flatWoodland), flatW);

    float stand = dryFade * biomePattern;
    stand = max(stand, 0.85 * coastal * smoothRange(0.04, 0.20, moisture));
    return clamp01(shoreFade * alpineFade * slopeFade * stableSoil * ridgeFade * stand);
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
    // Continue the analytic shelf profile through the deep ocean.
    if (cD.x <= -0.36) {
        float depth = C_OCEAN_DEPTH * (1.0 - smoothRange(-0.50, -0.20, cD.x));
        return vec4(u_waterHeight - depth, 0.5, 0.0, 0.0);
    }
    float climateM = climateMoisture(p);
    vec3 oD = cD.x > C_INLAND.x ? climateOrogeny(p) : vec3(0.0);
    float landW = climateLandW(cD.x);
    float inlandW = climateInlandW(cD.x);
    float humidW = climateHumidW(climateM);
    float dryW = climateDryW(climateM);
    float beachW = climateBeachW(p, climateM);

    vec3 mountains;
    float lift;
    vec3 cont = climateContinentalOffset(cD, oD, u_waterHeight, humidW, beachW, mountains, lift);
    // The moraine follows the climate of the surrounding range, even
    // where carving the valley below takes the floor down to sea level.
    float glaciation = smoothRange(0.18, 0.98, humidW);
    float upland = glaciation * smoothRange(0.39, 0.69, mountains.x);
    vec3 route = vec3(0.32, -1.0, 0.0);
    if (mountains.x > 0.0 || (landW > 0.0 && climateM > -0.405)) {
        route = carveTrough(p, cD, humidW, mountains);
    }
    cont += mountains * lift;
    float mountainW = mountains.x;
    float duneW = landW * dryW * (1.0 - mountainW * 0.85);
    float flatHumidW = landW * humidW * (1.0 - mountainW);

    // Smooth beach coves right near the waterline so sandy shores slope gently
    // into the sea while keeping inland dunes and headlands sculptural.
    float coastBeachSmooth = beachW * (1.0 - smoothRange(-0.18, 0.02, cD.x));
    float baseScale = mix(0.28, mix(0.62, 1.0, mountainW), landW) * (1.0 - coastBeachSmooth * 0.68);
    float duneScale = landW * (1.0 - coastBeachSmooth * 0.60) * smoothRange(0.42, 0.0, mountainW);

    // Reuse rolling hill gradients under the foothills and skip absent biomes.
    vec3 flatRelief = vec3(0.0);
    vec3 foothills = vec3(0.0);
    if (dryW < 1.0 || humidW > 0.0) {
        vec3 hills = FractalNoise(p + vec2(-112.4, 68.9), 1.65, 3, 2.0, 0.45);
        float foothillW = landW * inlandW * humidW * (1.0 - mountainW * 0.55);
        foothills = (hills + vec3(1.0, 0.0, 0.0)) * (0.018 * foothillW);
        vec3 ground = c_noised(p * 5.8 + vec2(57.3, -23.7));
        flatRelief = hills * 0.044 + ground * vec3(0.016, 0.0928, 0.0928);
    }
    float sand = 0.0;
    vec3 duneRelief = vec3(0.0);
    if (dryW > 0.0 && duneScale > 0.0) {
        float duneCoastRamp = smoothRange(-0.19, 0.06, cD.x);
        duneRelief = SandDunes(p, sand) * (0.18 + 0.82 * duneCoastRamp);
    }
    vec3 relief = mix(flatRelief * baseScale, duneRelief * duneScale, dryW);
    if (mountainW > 0.0) {
        vec3 mRelief = FractalNoise(p, u_heightFrequency, u_heightOctaves, u_heightLacunarity, u_heightGain) * (u_heightAmp * 1.45);
        mRelief *= baseScale * (1.0 - dryW * 0.55);
        vec2 grad = (mRelief.x - relief.x) * mountains.yz;
        relief = mix(relief, mRelief, mountainW);
        relief.yz += grad;
        if (humidW > 0.0) relief += alpineDivide(p, mountains) * (u_heightAmp * 0.90 * humidW);
    }

    relief += foothills;

    float fadeTarget = clamp(relief.x / (u_heightAmp * 0.6), -1.0, 1.0);
    vec3 n = relief * 0.5 + vec3(0.5, 0.0, 0.0) + cont;

    // Keep the mean erosion depth tied to uplift. Carry the cuts down
    // sloping foothills even as the uplift falls away, fading on flats
    // and in dune fields where the wind shapes the surface.
    float terrainErosionFactor = mix(mix(0.20, 0.04, duneW), 1.0, mountainW);
    float strength = u_erosionStrength * terrainErosionFactor * mix(0.30, 1.0, landW);
    float slope = length(n.yz);
    float flank = smoothRange(0.12, 0.60, slope) * (1.0 - mountainW);
    float runoff = smoothRange(0.0, 0.46, mountainW + 0.23 * slope);
    float channel = mix(0.54, 1.17, runoff) + 0.48 * flank;
    float wash = mix(0.02, 0.57, smoothRange(0.0, 0.46, mountainW));
    float gullyWeight = u_erosionGullyWeight * mix(channel, wash, dryW);

    float ridgeMap;
    vec4 h = ErosionFilter(
        p, n, fadeTarget,
        strength, gullyWeight, u_erosionDetail,
        vec4(u_ridgeRounding, u_creaseRounding, u_roundingInitMult, u_roundingOctaveMult),
        vec4(u_onsetInitial, u_onsetOctave, u_onsetRidgeInitial, u_onsetRidgeOctave),
        vec2(u_assumedSlopeValue, u_assumedSlopeAmount),
        u_erosionScale, u_octaves, u_lacunarity,
        u_gain, u_cellScale, u_normalization, ridgeMap);

    float offset = mix(u_heightOffset, -fadeTarget, u_heightOffsetPreserve) * h.w;
    float eroded = n.x + h.x + offset;
    if (cD.x < -0.27) {
        eroded = mix(cont.x + 0.5, eroded, smoothRange(-0.36, -0.27, cD.x));
    }
    vec2 joints;
    float skerry = smoothRange(0.006, -0.002, eroded - u_waterHeight) * smoothRange(0.85, 0.20, beachW);
    float beds = weatheredBeds(p, eroded - u_waterHeight, beachW, dryW, sand * dryW * duneScale, mountainW, joints);
    float mesa = dryW * smoothRange(0.18, 0.68, mountainW);
    if (mesa > 0.0) eroded += caprock(p, eroded, joints) * mesa;
    eroded += beds;
    float wall = glaciation * smoothRange(0.19, 0.39, mountainW) * smoothRange(0.27, 0.92, dot(n.yz, n.yz));
    if (wall > 0.0 && u_texelWorldSize < u_terrainSize / 45.0) {
        eroded += wall * headwall(p, joints, eroded - u_waterHeight);
    }

    float snowline = max(u_grassHeight, u_waterHeight + 0.020);
    float firn = humidW * smoothRange(snowline, snowline + 0.068, eroded);
    if (firn > 0.0) eroded += 0.42 * firn * snowDrift(p, n.yz, joints);
    float till = moraine(p, route.x, joints, upland, eroded);
    float riparian = drainage(p, route, joints, humidW, landW, eroded);
    // Runoff pools in narrow arroyos across the talus below sandstone
    // shelves. These retain dry grass longer than unbroken sand sheets.
    float foot = smoothRange(0.012, 0.033, eroded - u_waterHeight)
        * smoothRange(0.078, 0.047, eroded - u_waterHeight);
    float arroyo = foot * dryW * smoothRange(0.10, 0.54, mountainW)
        * smoothRange(0.157, 0.025, abs(joints.x + 0.54 * joints.y));
    eroded -= arroyo * 0.0022;
    riparian = max(riparian, arroyo);

    // Forest and meadow masks only influence vegetation and material choice.
    // Raising the terrain by tree density would produce ridges along clearings.
    float reliefRatio = h.x / max(h.w, 1e-5);
    float erosionOcclusion = clamp01(reliefRatio * 0.5 + 0.5);
    if (eroded < u_waterHeight - 0.003 || eroded > u_grassHeight + 0.15 || climateM < -0.42) {
        return vec4(eroded, erosionOcclusion, 0.0, 0.0);
    }
    // Shelter affects treeline, available soil moisture, and the extent of
    // individual stands together. Shapes below one cell are averaged out.
    float stand = u_texelWorldSize < u_terrainSize / 12.0 ? c_noise((p + vec2(62.3, -44.7)) * 6.5) : 0.0;
    float gap = u_texelWorldSize < u_terrainSize / 42.0
        ? c_noise((p + vec2(-29.1, 88.4)) * 22.0) : 0.0;
    float edgeBreakup = stand * 0.65 + gap * 0.35;
    // Spray scours low ledges and the exposed flanks. Soil survives
    // behind high ribs on the sheltered tops of the offshore remnants.
    float lee = smoothRange(-0.27, 0.11, stand + 0.42 * gap - 0.28 * joints.y);
    float spray = smoothRange(0.0030, 0.0105, eroded - u_waterHeight + 0.003 * joints.x);
    float summit = smoothRange(0.005, 0.013, eroded - u_waterHeight);
    float soil = 1.0 - skerry * (1.0 - mix(lee, 1.0, summit) * spray);
    soil *= 1.0 - 0.57 * till;
    float trees = -1.0;
    float treesAmount = 0.0;
    float occ = reliefRatio + 0.5;
    if (climateM > 0.02 && eroded > u_waterHeight && eroded < u_grassHeight + 0.09) {
        vec2 deriv = n.yz + h.yz;
        float normalY = 1.0 / sqrt(1.0 + dot(deriv, deriv));
        float coastal = lee * spray * smoothRange(0.69, 0.23, beachW) * humidW
            * smoothRange(0.022, 0.012, eroded - u_waterHeight);
        treesAmount = GetTreesAmount(
            eroded, normalY, occ, ridgeMap,
            u_waterHeight, u_grassHeight, climateM, humidW, beachW, mountainW, p, edgeBreakup, riparian * humidW, coastal
        );

        // Stand & glade structure: cohesive forests with natural clearings
        float standNoise = stand * 0.5 + 0.5;
        float standMask = smoothRange(0.08, 0.58, standNoise);
        float gapNoise = gap * 0.5 + 0.5;
        float gapMask = smoothRange(0.14, 0.82, gapNoise);
        // Flatland woods stay slightly more cohesive inside woodland stands
        float standFloor = mix(0.14, 0.34, flatHumidW);
        float forestPatch = mix(standFloor, 1.20, standMask) * mix(0.45, 1.0, gapMask);
        treesAmount = clamp01(treesAmount * forestPatch * soil * (1.0 + 0.46 * coastal));

        // Clump noise wavelength (terrainSize / 90 ≈ 45m) stays above the root
        // blend map's Nyquist limit (2 × 16m texels) to avoid moiré tree grids.
        float treeClump = u_texelWorldSize <= 20.0 || u_texelWorldSize < u_terrainSize / 180.0
            ? pow(clamp01(c_noise((p + 0.5) * min(90.0, u_terrainSize / 36.0)) * 0.5 + 0.5), 1.5) : 0.37;
        trees = mix(-1.0, (treesAmount * 1.60 - treeClump * 0.54) * 1.55, smoothRange(0.0, 0.08, treesAmount));
    }

    float grassCoverage;
    {
        // Green ground coverage — lush flatland meadows, coastal bluffs, forested
        // foothills, and alpine pastures; open deserts/dunes & sandy beaches stay 0.
        float occClamped = clamp01(occ);
        float alpineCoverHeight = eroded + (occClamped - 0.55) * 0.018;

        // Match the beach setback using the surface height before shading.
        float beachSetback = smoothRange(0.24, 0.68, beachW);
        float coastStart = u_waterHeight + mix(0.0026, 0.0055, beachSetback) - riparian * 0.0018 + edgeBreakup * 0.0016;
        float coastEnd   = coastStart + mix(0.0022, 0.0055, beachSetback);
        float lowlandFade = smoothRange(max(u_waterHeight, coastStart), coastEnd, eroded);

        // Thin into broken alpine turf and loose rock before permanent snow.
        float alpineNoise = edgeBreakup * 0.039;
        float alpineGrassFade = smoothRange(u_grassHeight + 0.072, u_grassHeight - 0.021, alpineCoverHeight - alpineNoise);

        // Organically feathered moisture boundary:
        // m < -0.20 = pure open desert/dunes; -0.20..0.10 = golden steppe; > 0.10 = lush green
        float seepage = 0.205 * riparian * smoothRange(-0.405, -0.185, climateM);
        float greenMoisture = smoothRange(-0.20, 0.10, climateM + edgeBreakup * 0.22 + seepage);
        float meadowCover = lowlandFade * alpineGrassFade * greenMoisture * soil;

        // Give forest soil a continuous ground cover beneath stands.
        float forestFloorBoost = clamp01(treesAmount * 1.2) * lowlandFade;
        grassCoverage = clamp01(max(meadowCover, forestFloorBoost * 0.90));
    }

    // Output: height, erosion occlusion, grass coverage, tree amount
    // Auxiliary channels mapped to [0, 1] for clean texture interpolation
    float treesVal = clamp01(trees * 0.5 + 0.5);

    return vec4(eroded, erosionOcclusion, grassCoverage, treesVal);
}

void main() {
    vec2 fragCoord = gl_FragCoord.xy - u_slotPixelOrigin;
    if (fragCoord.x < 0.0 || fragCoord.y < 0.0 || fragCoord.x >= BUFFER_SIZE.x || fragCoord.y >= BUFFER_SIZE.y) {
        discard;
    }
    // Atlas origins include an apron and half a texel. The shadow field
    // begins on a full texel. Recover the shared half-grid before adding
    // local coordinates so distant adjacent roots agree at their borders.
    vec2 stepSize = u_coverageSize / BUFFER_SIZE;
    vec2 origin = u_coverageOrigin / stepSize;
    vec2 snap = round(origin * 2.0) * 0.5;
    // Only correct round-off, leaving arbitrary non-grid sample windows intact.
    origin = mix(origin, snap, lessThanEqual(abs(snap - origin), abs(origin) * 2e-7));
    vec2 worldPos = (origin + fragCoord) * stepSize;
    vec2 p = worldPos / u_terrainSize;
    gl_FragColor = Heightmap(p);
}
