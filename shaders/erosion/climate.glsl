// Climate fields — seed-deterministic, low-frequency landform & biome layout.
// Continentalness drives ocean → coastline → inland; moisture drives arid
// open dunes/deserts vs steppe vs lush humid lands; an independent orogeny
// field separates broad flatlands (flatland forests & open dune seas) from
// soaring alpine mountain ranges and desert mesas.
//
// Self-contained on purpose: injected into both erosion compute and terrain
// fragment shaders, so it carries its own hash/noise (c_-prefixed) and uniform
// declarations to avoid clashing with host code.
//
// Coordinate convention: p = worldPos / terrainSize, already offset by
// climateSeedOffset() by the caller. All fields are pure functions of p.

uniform float u_seed;
uniform float u_continentFrequency;
uniform float u_moistureFrequency;

vec2 c_hash(in vec2 x) {
    const vec2 k = vec2(0.3183099, 0.3678794);
    x = x * k + k.yx;
    return -1.0 + 2.0 * fract(16.0 * k * fract(x.x * x.y * (x.x + x.y)));
}

// Gradient noise with analytical derivatives: vec3(value, d/dx, d/dy)
vec3 c_noised(in vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    vec2 ga = c_hash(i + vec2(0.0, 0.0));
    vec2 gb = c_hash(i + vec2(1.0, 0.0));
    vec2 gc = c_hash(i + vec2(0.0, 1.0));
    vec2 gd = c_hash(i + vec2(1.0, 1.0));
    float va = dot(ga, f - vec2(0.0, 0.0));
    float vb = dot(gb, f - vec2(1.0, 0.0));
    float vc = dot(gc, f - vec2(0.0, 1.0));
    float vd = dot(gd, f - vec2(1.0, 1.0));
    return vec3(
        va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd),
        ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd) +
        du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va)
    );
}

// 2-octave fbm with derivatives, normalized to roughly [-1, 1]
vec3 c_fbm(vec2 p) {
    vec3 n = c_noised(p);
    n += c_noised(p * 2.03 + 13.7) * 0.5 * vec3(1.0, 2.03, 2.03);
    return n / 0.70;
}

// Domain offset for the world seed. Kept small (mod 64) so high-octave
// erosion noise coordinates stay within float32 precision.
vec2 climateSeedOffset() {
    return vec2(mod(u_seed * 13.37, 64.0), mod(u_seed * 31.17, 64.0));
}

// Continentalness c ∈ ~[-1, 1]: -1 deep ocean, ~-0.2 coastline, +1 deep inland.
// Includes a medium-scale coastal octave for natural bays, coves, and headlands.
// Returns vec3(value, d/dx, d/dy) in p-space.
vec3 climateContinent(vec2 p) {
    float f = u_continentFrequency;
    vec2 q = p * f + vec2(31.4, 17.2);
    vec3 n = c_fbm(q);
    n += c_noised(q * 3.4 + vec2(-19.4, 52.8)) * 0.22 * vec3(1.0, 3.4, 3.4);
    return n * vec3(1.0, f, f);
}

// Moisture m ∈ ~[-1, 1]: -1 arid desert/dunes, 0 steppe transition, +1 lush humid.
// Operates at macro continental scale (f = u_moistureFrequency * 0.22 → ~30-35km
// wide biomes at default) so a single vantage can span pure sweeping desert or
// multiple mountain ranges and flatland forests before crossing into another climate.
vec3 climateMoisture(vec2 p) {
    float f = u_moistureFrequency * 0.22;
    vec2 seedShift = vec2(mod(u_seed * 5.73, 128.0), mod(u_seed * 11.29, 128.0));
    vec2 q = p * f + vec2(-71.3, 41.9) + seedShift;
    vec2 warp = vec2(
        c_noised(q * 0.85 + vec2(19.3, -47.1)).x,
        c_noised(q * 0.85 + vec2(-63.2, 28.4)).x
    ) * 0.45;
    vec2 qw = q + warp;
    // Soft secondary octave (0.32 weight) keeps biome interiors pure and expansive
    // while giving macro desert/forest boundaries organic regional curvature.
    vec3 n = c_noised(qw);
    n += c_noised(qw * 2.03 + 13.7) * 0.32 * vec3(1.0, 2.03, 2.03);
    return (n / 0.62) * vec3(1.0, f, f);
}

// Independent orogeny (mountain-building) field ∈ ~[-1, 1].
// Runs at higher frequency than macro moisture so a traveler crosses multiple
// mountain ranges and flatland valleys within a single climate region.
vec3 climateOrogeny(vec2 p) {
    float f = u_continentFrequency * 1.9;
    vec2 q = p * f + vec2(-23.8, -59.4);
    vec3 n = c_fbm(q);
    n += c_noised(q * 2.8 + vec2(44.1, 12.7)) * 0.24 * vec3(1.0, 2.8, 2.8);
    return n * vec3(1.0, f, f);
}

// Climate weights. The coastline sits at c = -0.2 (see continental spline).
float climateLandW(float c)    { return smoothstep(-0.20, -0.08, c); }  // 0 ocean → 1 land
float climateInlandW(float c)  { return smoothstep(-0.04, 0.34, c); }   // 0 coast → 1 inland
float climateHumidW(float m)   { return smoothstep(-0.22, 0.16, m); }   // 0 arid → 1 humid
float climateDryW(float m)     { return smoothstep(0.06, -0.24, m); }   // 0 humid → 1 open desert
float climateOrogenyW(float o) { return smoothstep(-0.18, 0.34, o); }   // 0 flatlands → 1 mountain range

// Natural coastal beach suitability ∈ [0, 1].
// Arid coasts form wide sandy beaches flowing into coastal dunes; humid coasts
// alternate organically between sandy coves/bays and rocky/forested headlands.
float climateBeachW(vec2 p, float m) {
    float f = max(u_continentFrequency * 2.4, 0.9);
    float coastNoise = c_noised(p * f + vec2(84.1, -33.7)).x
                     + c_noised(p * f * 2.3 + vec2(-17.6, 91.2)).x * 0.45;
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
// Expressed relative to sea level so the waterHeight slider keeps coastlines
// at the waterline: base terrain mean is 0.5, so an offset of
// (seaLevel - 0.5) puts the surface exactly at sea level.
// Decoupled flatlands vs mountains:
// - Beach coves grade gently above sea level for wide natural sandy shores.
// - Low-orogeny interiors stay broad flatlands (flatland forests or open dunes).
// - High-orogeny interiors lift into desert mesas (dry) or soaring alpine ranges (humid).
vec3 climateContinentalOffset(vec3 cD, vec3 oD, float seaLevel, float humidW, float beachW) {
    float coast      = seaLevel - 0.5;
    float OCEAN      = coast - 0.16;                          // deep ocean floor
    float COAST_LOW  = coast + mix(0.018, 0.008, beachW);     // gentle beach shelf vs coastal bluff
    float FLAT_LAND  = coast + mix(0.016, 0.036, humidW);     // open desert basin vs fertile flatland
    float MTN_HIGH   = coast + mix(0.110, 0.240, humidW);     // desert mesa/ridge vs soaring alpine base

    float w;
    float s = c_smoothstepD(-0.50, -0.20, cD.x, w);           // abyss → coastline
    float off = mix(OCEAN, coast, s);
    vec2 d = (coast - OCEAN) * w * cD.yz;

    s = c_smoothstepD(-0.20, 0.04, cD.x, w);                  // coastline → coastal plain
    d = d * (1.0 - s) + (COAST_LOW - off) * w * cD.yz;
    off = mix(off, COAST_LOW, s);

    s = c_smoothstepD(0.04, 0.34, cD.x, w);                   // coastal plain → inland flatland
    d = d * (1.0 - s) + (FLAT_LAND - off) * w * cD.yz;
    off = mix(off, FLAT_LAND, s);

    // Mountain uplift driven by inland distance × independent orogeny field
    float wC, wO;
    float inM  = c_smoothstepD(-0.04, 0.34, cD.x, wC);
    float oroM = c_smoothstepD(-0.18, 0.34, oD.x, wO);
    float lift = MTN_HIGH - FLAT_LAND;
    off += lift * (inM * oroM);
    d   += lift * (wC * oroM * cD.yz + inM * wO * oD.yz);

    return vec3(off, d);
}
