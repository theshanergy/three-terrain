// Detail noise texture for terrain material breakup
// Multi-octave tiled gradient noise providing fine-scale surface variation

uniform vec3 iResolution;

#define BUFFER_SIZE iResolution.xy

CLIMATE_CODE

COMMON_CODE

void main() {
    vec2 fragCoord = gl_FragCoord.xy;
    if (fragCoord.x >= BUFFER_SIZE.x || fragCoord.y >= BUFFER_SIZE.y) {
        discard;
    }
    vec2 uv = fragCoord / BUFFER_SIZE;
    float val = 0.0;
    float swell = 0.0;
    float ridge = 0.0;
    float amp = 1.0;
    float a = 0.5;
    float f = 2.0;
    for (int i = 0; i < 8; i++) {
        float n = noise_tiled(uv * f, f);
        val += n * a;
        swell += n * amp;
        ridge += (0.17 - abs(n)) * a;
        amp *= 0.58;
        a *= 0.95;
        f *= 2.0;
    }
    gl_FragColor = vec4(val, swell, ridge, noise_tiled(uv * 11.0 + vec2(7.3, 1.9), 11.0));
}
