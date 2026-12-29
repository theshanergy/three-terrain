uniform sampler2D uPlumage;
uniform float uHazeDensity;
uniform vec3 uBounceColor;
#ifdef USE_MACRO_SHADOW
uniform sampler2D uMacroShadow;
uniform vec3 uMacroShadowRect;
#endif

varying vec2 vUv;
varying vec2 vWing;
varying vec3 vNormal;
varying vec3 vWorld;
varying vec4 vTint;

%%AERIAL_PERSPECTIVE%%
%%CLOUD_SHADOW%%

void main() {
	vec4 plumage = texture2D(uPlumage, vUv);
	// The original wing texture is just 90 texels across. Open tapered,
	// splayed slots between its primaries on close passes. Fade out the
	// detail once a feather is smaller than a pixel.
	float span = abs(vWing.x);
	float ray = (vWing.y + 0.019) * 6.5 / max(0.1, span - 0.263) + 0.18;
	float footprint = max(fwidth(ray), 0.06);
	float gap = abs(fract(ray) - 0.5);
	float cut = smoothstep(0.397, 0.49, span + abs(vWing.y) * 0.25);
	float notch = 1.0 - smoothstep(0.23 * cut - 0.4 * footprint, 0.23 * cut + 0.4 * footprint, gap);
	plumage.a *= 1.0 - notch * smoothstep(0.0, 0.34, cut) * (1.0 - smoothstep(0.32, 1.0, footprint));
	if (plumage.a < 0.32) discard;
	vec3 n = normalize(vNormal);
	float vis = cloudShadow(vWorld, uApSunDir, uPlumage);
	#ifdef USE_MACRO_SHADOW
	// Higher than the forest, some birds can clear a shadowed slope.
	vis *= mix(0.16, 1.0, texture2D(uMacroShadow, (vWorld.xz - uMacroShadowRect.xy) / uMacroShadowRect.z).r);
	#endif
	float incidence = dot(n, uApSunDir);
	// A little transmitted light through barred flight feathers.
	vec3 direct = uApSunE * vis * (max(incidence, 0.0) * 0.155 + max(-incidence, 0.0) * 0.013);
	vec3 sky = uApSkyE * (0.78 + 0.38 * n.y) + uBounceColor * (0.58 - 0.38 * n.y);
	vec3 color = plumage.rgb * vTint.rgb * (sky + direct);
	vec3 inscatter;
	vec3 transmittance = aerialPerspective(vWorld, cameraPosition, uHazeDensity, inscatter);
	gl_FragColor = vec4(color * transmittance + inscatter, vTint.a * smoothstep(0.32, 0.70, plumage.a));
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
