// Common GLSL functions for GPU erosion terrain system
// Shared between heightmap compute and detail noise shaders

#define PI 3.14159265358979
#define TAU 6.28318530717959
#define clamp01(x) clamp(x, 0.0, 1.0)

// Scalar tiled gradient noise: periodic at integer `period` in noise-cell space.
float noise_tiled(in vec2 p, float period) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float va = dot(c_hash(mod(i, period)), f);
    float vb = dot(c_hash(mod(i + vec2(1.0, 0.0), period)), f - vec2(1.0, 0.0));
    float vc = dot(c_hash(mod(i + vec2(0.0, 1.0), period)), f - vec2(0.0, 1.0));
    float vd = dot(c_hash(mod(i + vec2(1.0, 1.0), period)), f - vec2(1.0, 1.0));
    return va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * (va - vb - vc + vd);
}
