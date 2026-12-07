// Climate fields — seed-deterministic, low-frequency landform & biome layout.
// Self-contained: injected into erosion compute, terrain vertex, and grass field shaders.
// Coordinate convention: p = worldPos / terrainSize, already offset by climateSeedOffset().

uniform float u_seed;
uniform float u_continentFrequency;
uniform float u_moistureFrequency;

vec2 c_hash(in vec2 x) {
    const vec2 k = vec2(0.3183099, 0.3678794);
    x = x * k + k.yx;
    return -1.0 + 2.0 * fract(16.0 * k * fract(x.x * x.y * (x.x + x.y)));
}

// Fast scalar gradient noise (no analytical derivatives)
float c_noise(in vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float va = dot(c_hash(i), f);
    float vb = dot(c_hash(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
    float vc = dot(c_hash(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
    float vd = dot(c_hash(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
    return va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd);
}

// Gradient noise with analytical derivatives: vec3(value, d/dx, d/dy)
vec3 c_noised(in vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    vec2 ga = c_hash(i);
    vec2 gb = c_hash(i + vec2(1.0, 0.0));
    vec2 gc = c_hash(i + vec2(0.0, 1.0));
    vec2 gd = c_hash(i + vec2(1.0, 1.0));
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

vec2 climateSeedOffset() {
    return vec2(mod(u_seed * 13.37, 64.0), mod(u_seed * 31.17, 64.0));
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
float climateMoisture(vec2 p) {
    float f = u_moistureFrequency * 0.22;
    vec2 seedShift = vec2(mod(u_seed * 5.73, 128.0), mod(u_seed * 11.29, 128.0));
    vec2 q = p * f + vec2(-71.3, 41.9) + seedShift;
    vec2 warp = vec2(
        c_noise(q * 0.85 + vec2(19.3, -47.1)),
        c_noise(q * 0.85 + vec2(-63.2, 28.4))
    ) * 0.45;
    vec2 qw = q + warp;
    return (c_noise(qw) + c_noise(qw * 2.03 + 13.7) * 0.32) / 0.62;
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

// Climate weights. The coastline sits at c = -0.2 (see continental spline).
float climateLandW(float c)    { return smoothstep(-0.20, -0.08, c); }
float climateInlandW(float c)  { return smoothstep(-0.04, 0.34, c); }
float climateHumidW(float m)   { return smoothstep(-0.22, 0.16, m); }
float climateDryW(float m)     { return smoothstep(0.06, -0.24, m); }
float climateOrogenyW(float o) { return smoothstep(-0.18, 0.34, o); }

// Natural coastal beach suitability ∈ [0, 1].
float climateBeachW(vec2 p, float m) {
    float f = max(u_continentFrequency * 2.4, 0.9);
    float coastNoise = c_noise(p * f + vec2(84.1, -33.7))
                     + c_noise(p * f * 2.3 + vec2(-17.6, 91.2)) * 0.45;
    float aridBoost = smoothstep(0.16, -0.24, m);
    float coveBeach = smoothstep(-0.12, 0.32, coastNoise);
    return clamp(mix(coveBeach, 1.0, aridBoost * 0.90), 0.0, 1.0);
}

// smoothstep with derivative w.r.t. t
float c_smoothstepD(float a, float b, float t, out float dW) {
    float u = clamp((t - a) / (b - a), 0.0, 1.0);
    dW = 6.0 * u * (1.0 - u) / (b - a);
    return u * u * (3.0 - 2.0 * u);
}

// Continental elevation offset (value + derivatives in p-space).
vec3 climateContinentalOffset(vec3 cD, vec3 oD, float seaLevel, float humidW, float beachW) {
    float coast      = seaLevel - 0.5;
    float OCEAN      = coast - 0.16;
    float COAST_LOW  = coast + mix(0.018, 0.008, beachW);
    float FLAT_LAND  = coast + mix(0.016, 0.036, humidW);
    float MTN_HIGH   = coast + mix(0.110, 0.240, humidW);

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
    float inM  = c_smoothstepD(-0.04, 0.34, cD.x, wC);
    float oroM = c_smoothstepD(-0.18, 0.34, oD.x, wO);
    float lift = MTN_HIGH - FLAT_LAND;
    off += lift * (inM * oroM);
    d   += lift * (wC * oroM * cD.yz + inM * wO * oD.yz);

    return vec3(off, d);
}
