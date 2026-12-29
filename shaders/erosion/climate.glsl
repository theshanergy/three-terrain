// Climate fields — seed-deterministic, low-frequency landform & biome layout.
// Shared by the height, surface, and ground cover shaders.
// Coordinate convention: p = worldPos / terrainSize, already offset by climateSeedOffset().

uniform float u_seed;
uniform float u_continentFrequency;
uniform float u_moistureFrequency;

// Integer lattice hashing preserves the fine octaves far from the origin. The
// old fract(x*y*(x+y)) collapsed to one gradient once the product exceeded
// float mantissa precision. Keep in sync with utils/terrain/climate.js.
const uint C_STEP_X = 0x9e3779b9u;
const uint C_STEP_Z = 0x85ebca77u;

uint c_lattice(vec2 x) {
    uvec2 cell = uvec2(ivec2(x));
    return cell.x * C_STEP_X + cell.y * C_STEP_Z + 0xc2b2ae35u;
}

vec2 c_gradient(uint h) {
    h = (h ^ (h >> 16u)) * 0x7feb352du;
    h = (h ^ (h >> 15u)) * 0x846ca68bu;
    h ^= h >> 16u;
    return vec2(h & 65535u, h >> 16u) * (1.0 / 32768.0) - (65535.0 / 65536.0);
}

vec2 c_hash(vec2 x) {
    return c_gradient(c_lattice(x));
}

// Fast scalar gradient noise (no analytical derivatives)
float c_noise(in vec2 p) {
    uint i = c_lattice(floor(p));
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float va = dot(c_gradient(i), f);
    float vb = dot(c_gradient(i + C_STEP_X), f - vec2(1.0, 0.0));
    float vc = dot(c_gradient(i + C_STEP_Z), f - vec2(0.0, 1.0));
    float vd = dot(c_gradient(i + C_STEP_X + C_STEP_Z), f - vec2(1.0, 1.0));
    return va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd);
}

// Gradient noise with analytical derivatives: vec3(value, d/dx, d/dy)
vec3 c_noised(in vec2 p) {
    uint i = c_lattice(floor(p));
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    vec2 ga = c_gradient(i);
    vec2 gb = c_gradient(i + C_STEP_X);
    vec2 gc = c_gradient(i + C_STEP_Z);
    vec2 gd = c_gradient(i + C_STEP_X + C_STEP_Z);
    float va = dot(ga, f);
    float vb = dot(gb, f - vec2(1.0, 0.0));
    float vc = dot(gc, f - vec2(0.0, 1.0));
    float vd = dot(gd, f - vec2(1.0, 1.0));
    return vec3(
        va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd),
        ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd) +
        du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va)
    );
}

vec3 c_fbm(vec2 p) {
    vec3 n = c_noised(p);
    n += c_noised(p * 2.03 + 13.7) * 0.5 * vec3(1.0, 2.03, 2.03);
    return n / 0.70;
}

float c_fbmVal(vec2 p) {
    return (c_noise(p) + c_noise(p * 2.03 + 13.7) * 0.5) / 0.70;
}

// Exact binary fractions keep both seed shifts reproducible for all GUI seeds.
vec2 climateSeedOffset() {
    uvec2 shift = uvec2(uint(u_seed)) * uvec2(3423u, 7979u);
    return vec2(shift & uvec2(16383u)) * (1.0 / 256.0) + vec2(-1.625, -1.5625);
}

// Continentalness c ∈ ~[-1, 1]: -1 deep ocean, ~-0.2 coastline, +1 deep inland.
vec3 climateContinent(vec2 p) {
    float f = u_continentFrequency;
    vec2 q = p * f + vec2(31.4, 17.2);
    vec3 n = c_fbm(q);
    n += c_noised(q * 3.4 + vec2(-19.4, 52.8)) * 0.22 * vec3(1.0, 3.4, 3.4);
    return n * vec3(1.0, f, f);
}

float climateContinentVal(vec2 p) {
    vec2 q = p * u_continentFrequency + vec2(31.4, 17.2);
    return c_fbmVal(q) + c_noise(q * 3.4 + vec2(-19.4, 52.8)) * 0.22;
}

// Moisture m ∈ ~[-1, 1]: -1 arid desert/dunes, 0 steppe transition, +1 lush humid.
// At default scale the broad 24 km weather cells contain roughly 5 km
// pockets. This leaves room for entire ranges within a biome and still lets
// a drive cross a wet coast, meadow, and dry interior in the same session.
float climateMoisture(vec2 p) {
    uvec2 shift = uvec2(uint(u_seed)) * uvec2(1467u, 2891u);
    vec2 seedShift = vec2(shift & uvec2(32767u)) * (1.0 / 256.0);
    vec2 q = p * (u_moistureFrequency * 0.57) + vec2(-71.3, 41.9) + seedShift;
    vec2 warp = vec2(
        c_noise(q * 0.85 + vec2(19.3, -47.1)),
        c_noise(q * 0.85 + vec2(-63.2, 28.4))
    ) * 0.45;
    vec2 qw = q + warp;
    float front = c_noise(qw) + c_noise(qw * 2.03 + 13.7) * 0.32;
    float pocket = c_noise(qw * 5.12 + vec2(37.6, -39.5));
    return 0.065 + (front + pocket * 0.13) / 0.64;
}

// Independent orogeny (mountain-building) field ∈ ~[-1, 1].
vec3 climateOrogeny(vec2 p) {
    float f = u_continentFrequency * 1.9;
    vec2 q = p * f + vec2(-23.8, -59.4);
    vec3 n = c_fbm(q);
    n += c_noised(q * 2.8 + vec2(44.1, 12.7)) * 0.24 * vec3(1.0, 2.8, 2.8);
    return n * vec3(1.0, f, f);
}

float climateOrogenyVal(vec2 p) {
    vec2 q = p * (u_continentFrequency * 1.9) + vec2(-23.8, -59.4);
    return c_fbmVal(q) + c_noise(q * 2.8 + vec2(44.1, 12.7)) * 0.24;
}

// Both the material masks and the erosion gradient use these ranges.
const vec2 C_INLAND = vec2(-0.086, 0.365);
const vec2 C_OROGENY = vec2(-0.205, 0.35);
const float C_OCEAN_DEPTH = 0.16;

float climateLandW(float c)    { return smoothstep(-0.20, -0.08, c); }
float climateInlandW(float c)  { return smoothstep(C_INLAND.x, C_INLAND.y, c); }
float climateHumidW(float m)   { return smoothstep(-0.22, 0.16, m); }
float climateDryW(float m)     { return 1.0 - smoothstep(-0.24, 0.06, m); }
float climateOrogenyW(float o) { return smoothstep(C_OROGENY.x, C_OROGENY.y, o); }

// Natural coastal beach suitability ∈ [0, 1].
float climateBeachW(vec2 p, float m) {
    float f = max(u_continentFrequency * 2.4, 0.9);
    float coastNoise = c_noise(p * f + vec2(84.1, -33.7))
                     + c_noise(p * f * 2.3 + vec2(-17.6, 91.2)) * 0.45;
    float aridBoost = 1.0 - smoothstep(-0.24, 0.16, m);
    float coveBeach = smoothstep(-0.12, 0.32, coastNoise);
    return clamp(mix(coveBeach, 1.0, aridBoost * 0.90), 0.0, 1.0);
}

// smoothstep with derivative w.r.t. t
float c_smoothstepD(float a, float b, float t, out float dW) {
    float u = clamp((t - a) / (b - a), 0.0, 1.0);
    dW = 6.0 * u * (1.0 - u) / (b - a);
    return u * u * (3.0 - 2.0 * u);
}

// Return the continental shelf and separate out the uplift field. Valley
// carving acts on uplift before any local relief or erosion is added.
vec3 climateContinentalOffset(vec3 cD, vec3 oD, float seaLevel, float humidW, float beachW, out vec3 mountains, out float lift) {
    float coast      = seaLevel - 0.5;
    float OCEAN      = coast - C_OCEAN_DEPTH;
    float COAST_LOW  = coast + mix(0.018, 0.008, beachW);
    float FLAT_LAND  = coast + mix(0.016, 0.032, humidW);
    float MTN_HIGH   = coast + mix(0.124, 0.277, humidW);

    float w;
    float s = c_smoothstepD(-0.50, -0.20, cD.x, w);
    float off = mix(OCEAN, coast, s);
    vec2 d = (coast - OCEAN) * w * cD.yz;

    s = c_smoothstepD(-0.20, 0.04, cD.x, w);
    d = d * (1.0 - s) + (COAST_LOW - off) * w * cD.yz;
    off = mix(off, COAST_LOW, s);

    s = c_smoothstepD(0.04, 0.34, cD.x, w);
    d = d * (1.0 - s) + (FLAT_LAND - off) * w * cD.yz;
    off = mix(off, FLAT_LAND, s);

    float wC, wO;
    float inM  = c_smoothstepD(C_INLAND.x, C_INLAND.y, cD.x, wC);
    float oroM = c_smoothstepD(C_OROGENY.x, C_OROGENY.y, oD.x, wO);
    lift = MTN_HIGH - FLAT_LAND;
    mountains = vec3(inM * oroM, wC * oroM * cD.yz + inM * wO * oD.yz);

    return vec3(off, d);
}
