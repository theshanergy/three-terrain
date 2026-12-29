#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>
#define USE_NORMALMAP_TANGENTSPACE
#include <normalmap_pars_fragment>

uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
uniform sampler2D uMinerals;
uniform sampler2D uMeadowNoise;
uniform float uWetRoad;
uniform vec3 uBounceColor;
uniform vec3 uSunColor;
uniform vec3 uSunDirection;
uniform float uHazeDensity;
#ifdef USE_MACRO_SHADOW
uniform sampler2D uMacroShadow;
uniform vec3 uMacroShadowRect;
#endif

varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vScanUv;
varying vec4 vSurface;

%%AERIAL_PERSPECTIVE%%
%%CLOUD_SHADOW%%

void main() {
	vec3 albedo = texture2D(uAlbedo, vScanUv).rgb;
	vec3 mapped = texture2D(uNormal, vScanUv).xyz * 2.0 - 1.0;
	mapped.xy *= 0.78;
	vec3 geometric = normalize(vNormal);
	mat3 tbn = getTangentFrame(vWorld - cameraPosition, geometric, vScanUv);
	vec3 surface = normalize(tbn * mapped);
	float dry = vSurface.x;
	float frost = max(vSurface.y, 0.0);
	float moss = max(-vSurface.y, 0.0);
	bool wood = vSurface.z < 0.0;
	float lum = dot(albedo, vec3(0.2126, 0.7152, 0.0722));

	// The same weathered cuts grade from slate and lichen to warm sandstone
	// with regional climate. Retain the small mineral and bark colour flecks.
	if (wood) {
		float bleached = smoothstep(1.25, 2.20, -vSurface.z);
		albedo = mix(albedo, vec3(lum), 0.19 + bleached * 0.43);
	} else {
		vec3 cool = mix(lum * vec3(0.98, 1.015, 1.11), albedo, 0.26);
		vec3 warm = mix(lum * vec3(1.46, 0.85, 0.52), albedo, 0.27);
		albedo = mix(cool, warm, dry);
		// Anchor granular relief in metres so repeated stones weather
		// differently, without stretching the grain on vertical faces.
		float grain = 1.0 - smoothstep(8.0, 28.0, length(vWorld - cameraPosition));
		if (grain > 0.0) {
			vec3 uvw = vWorld * 0.72;
			vec3 w = geometric * geometric;
			w = w * w;
			w /= w.x + w.y + w.z;
			vec3 x = texture2D(uMinerals, uvw.zy).rgb - 0.5;
			vec3 y = texture2D(uMinerals, uvw.xz).rgb - 0.5;
			vec3 z = texture2D(uMinerals, uvw.xy).rgb - 0.5;
			vec3 grit = vec3(0.0, x.g, x.r) * w.x
				+ vec3(y.r, 0.0, y.g) * w.y + vec3(z.r, z.g, 0.0) * w.z;
			surface = normalize(surface + grit * (2.15 * grain));
			albedo *= clamp(1.0 + dot(vec3(x.b, y.b, z.b), w) * (3.5 * grain), 0.58, 1.55);
		}
	}
	if (moss > 0.01) {
		float mossPatch = texture2D(uMeadowNoise, vWorld.xz * 0.38 + vWorld.y * 0.22).r;
		float carpet = smoothstep(0.42, 0.70, mossPatch + 0.14 * surface.y + albedo.g - albedo.r);
		albedo = mix(albedo, albedo * vec3(0.59, 0.87, 0.29) + vec3(0.015, 0.021, 0.008), carpet * moss);
	}
	albedo *= abs(vSurface.z);
	float bank = 1.0 - smoothstep(-0.04, 0.10, vSurface.w + (lum - 0.1) * 0.21);
	float snow = frost * max(bank * 0.72, smoothstep(0.44, 0.90, surface.y + (lum - 0.1) * 0.8));
	albedo = mix(albedo, vec3(0.69, 0.73, 0.78), snow);
	float shore = 1.0 - smoothstep(0.05, 1.55, vWorld.y - uApWaterLevel);
	float wet = max(shore, uWetRoad) * (1.0 - snow);
	albedo *= 1.0 - wet * (wood ? 0.23 : 0.36);
	float contact = wood ? 0.74 : smoothstep(-0.05, 0.36, vSurface.w);

	vec3 normal = normalize(mat3(viewMatrix) * surface);
	LambertMaterial material;
	material.diffuseColor = albedo;
	material.specularStrength = 0.0;
	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));
	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	float sun = cloudShadow(vWorld, uApSunDir, uMeadowNoise);
	#ifdef USE_MACRO_SHADOW
	sun *= texture2D(uMacroShadow, (vWorld.xz - uMacroShadowRect.xy) / uMacroShadowRect.z).r;
	#endif
	vec3 color = reflectedLight.directDiffuse * sun * mix(0.76, 1.0, contact)
		+ (reflectedLight.indirectDiffuse + albedo * uBounceColor) * mix(0.43, 1.0, contact);

	if (wet > 0.005) {
		vec3 viewDir = normalize(cameraPosition - vWorld);
		vec3 halfVec = normalize(uSunDirection + viewDir);
		float glint = pow(max(dot(surface, halfVec), 0.0), 74.0);
		float fresnel = pow(1.0 - max(dot(surface, viewDir), 0.0), 4.0);
		color += (uSunColor * sun * glint * max(dot(surface, uSunDirection), 0.0) * 0.36
			+ uApSkyE * fresnel * 0.2) * wet * contact;
	}

	vec3 inscatter;
	vec3 transmittance = aerialPerspective(vWorld, cameraPosition, uHazeDensity, inscatter);
	gl_FragColor = vec4(color * transmittance + inscatter, 1.0);
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
