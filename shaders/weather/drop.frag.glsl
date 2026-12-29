uniform float uDaylight;
uniform float uWeatherFlash;
uniform float uShelter;
varying vec2 vShape;
varying float vOpacity;
#ifdef GROUND_RAIN
varying float vAge;
varying float vPool;
#endif

void main() {
	float shape;
	#ifdef GROUND_RAIN
	if (vAge >= 0.0) {
		float d = length(vShape);
		float aa = clamp(fwidth(d) * 0.67, 0.025, 0.30);
		float rim = 1.0 - smoothstep(0.042, 0.042 + aa, abs(d - 0.76));
		float inner = 1.0 - smoothstep(0.031, 0.031 + aa, abs(d - 0.42));
		float crest = rim + inner * 0.37;
		// On duff and gravel only a momentary impact is visible.
		shape = mix(0.71 * exp(-d * d * 5.0), crest, vPool);
	} else
	#endif
	{
		float tail = 0.5 + vShape.y * 0.5;
		float profile = smoothstep(0.0, 0.17, tail) * (1.0 - smoothstep(0.21, 1.0, tail));
		shape = exp(-vShape.x * vShape.x * 3.8) * profile;
	}
	float light = (0.053 + uDaylight * 0.68) * (1.0 - 0.33 * uShelter);
	vec3 flash = vec3(0.76, 0.86, 1.0) * (uWeatherFlash * 1.2);
	gl_FragColor = vec4(vec3(0.58, 0.65, 0.71) * light + flash, min(1.0, vOpacity * shape));
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
