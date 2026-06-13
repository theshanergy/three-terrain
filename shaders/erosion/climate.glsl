// Climate fields — seed-deterministic, low-frequency landform layout.
// Continentalness drives ocean → shoreline → inland elevation; moisture changes
// relief intensity (rolling dry lowlands vs taller humid ranges).
//
// Self-contained on purpose: it is injected into erosion compute shaders, so it
// carries its own hash/noise (c_-prefixed) and uniform declarations to avoid
// clashing with host code.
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
    return n / 0.75;
}

// Domain offset for the world seed. Kept small (mod 64) so high-octave
// erosion noise coordinates stay within float32 precision.
vec2 climateSeedOffset() {
    return vec2(mod(u_seed * 13.37, 64.0), mod(u_seed * 31.17, 64.0));
}

// Continentalness c ∈ ~[-1, 1]: -1 deep ocean, ~-0.2 coastline, +1 deep inland.
// Returns vec3(value, d/dx, d/dy) in p-space.
vec3 climateContinent(vec2 p) {
    float f = u_continentFrequency;
    return c_fbm(p * f + vec2(31.4, 17.2)) * vec3(1.0, f, f);
}

// Moisture m ∈ ~[-1, 1]: -1 dry, +1 humid.
vec3 climateMoisture(vec2 p) {
    float f = u_moistureFrequency;
    return c_fbm(p * f + vec2(-71.3, 41.9)) * vec3(1.0, f, f);
}

// Climate weights. The coastline sits at c = -0.2 (see continental spline).
float climateLandW(float c)   { return smoothstep(-0.20, -0.08, c); }  // 0 ocean → 1 land
float climateInlandW(float c) { return smoothstep(0.04, 0.46, c); }    // 0 coast → 1 deep inland
float climateHumidW(float m)  { return smoothstep(-0.25, 0.20, m); }   // 0 dry → 1 humid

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
// humidW lifts the highland target: humid inland builds tall ranges; dry inland
// stays lower and more rolling. Dry land sits close to sea level so sandy
// shorelines do not climb into abrupt plateaus.
vec3 climateContinentalOffset(vec3 cD, float seaLevel, float humidW) {
    float coast = seaLevel - 0.5;
    float OCEAN = coast - 0.16;                          // deep ocean floor
    float LOW   = coast + mix(0.024, 0.042, humidW);     // coastal plains / dry lowlands
    float HIGH  = coast + mix(0.042, 0.19, humidW);      // dry plateau → alpine base

    float w;
    float s = c_smoothstepD(-0.50, -0.20, cD.x, w);   // abyss → coastline
    float off = mix(OCEAN, coast, s);
    vec2 d = (coast - OCEAN) * w * cD.yz;

    s = c_smoothstepD(-0.20, 0.04, cD.x, w);           // coastline → lowland
    d = d * (1.0 - s) + (LOW - off) * w * cD.yz;
    off = mix(off, LOW, s);

    s = c_smoothstepD(0.14, 0.52, cD.x, w);            // lowland → highland base
    d = d * (1.0 - s) + (HIGH - off) * w * cD.yz;
    off = mix(off, HIGH, s);

    return vec3(off, d);
}
