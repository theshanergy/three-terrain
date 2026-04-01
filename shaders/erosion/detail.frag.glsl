// Detail noise texture for terrain material breakup
// Multi-octave gradient noise providing fine-scale surface variation

uniform vec3 iResolution;

#define BUFFER_SIZE iResolution.xy

COMMON_CODE

void main() {
    vec2 fragCoord = gl_FragCoord.xy;
    if (fragCoord.x >= BUFFER_SIZE.x || fragCoord.y >= BUFFER_SIZE.y) {
        discard;
    }
    vec2 uv = fragCoord / BUFFER_SIZE;
    vec3 color = vec3(0.0);
    float a = 0.5;
    float f = 2.0;
    for (int i = 0; i < 8; i++) {
        // f is always a power of 2 (2,4,8,...,256) — integer — so noised_tiled tiles exactly at period f
        color += noised_tiled(uv * f, f) * a;
        a *= 0.95;
        f *= 2.0;
    }
    gl_FragColor = vec4(color, 1.0);
}
