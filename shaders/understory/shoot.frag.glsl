uniform sampler2D uPigment;
varying vec2 vAtlas;
varying float vThreshold;

#ifdef DEPTH_PASS
void main() {
	if (texture2D(uPigment, vAtlas).a < vThreshold) discard;
	gl_FragColor = vec4(1.0);
}
#else

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>
#define USE_NORMALMAP_TANGENTSPACE
#include <normalmap_pars_fragment>
%%AERIAL_PERSPECTIVE%%

uniform sampler2D uRelief;
uniform float uWetRoad;
uniform vec3 uBounceColor;
uniform float uHazeDensity;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec4 vPigment;
varying float vSun;

void directLeaf(
	const in IncidentLight light,
	const in vec3 position,
	const in vec3 normal,
	const in vec3 eye,
	const in vec3 clearcoat,
	const in LambertMaterial material,
	inout ReflectedLight reflected
) {
	float incidence = dot(normal, light.direction);
	float wrap = saturate((incidence + 0.36) / 1.36);
	float back = saturate(-dot(eye, light.direction));
	float transmission = 0.43 * saturate(-incidence) + 0.72 * pow4(back);
	vec3 diffuse = material.diffuseColor * (wrap + transmission * vec3(1.15, 1.12, 0.68));
	vec3 halfDir = normalize(light.direction + eye);
	float glint = pow(saturate(dot(normal, halfDir)), 29.0) * (0.045 + uWetRoad * 0.12);
	reflected.directDiffuse += light.color * (diffuse + glint) * RECIPROCAL_PI;
}
#undef RE_Direct
#define RE_Direct directLeaf

void main() {
	vec4 pigment = texture2D(uPigment, vAtlas, -0.45);
	if (pigment.a < vThreshold) discard;
	vec3 base = normalize(vNormal);
	mat3 frame = getTangentFrame(vWorld - cameraPosition, base, vAtlas);
	vec2 veins = texture2D(uRelief, vAtlas).xy * 2.0 - 1.0;
	vec3 normal = normalize(mat3(viewMatrix) * frame * vec3(veins * 1.06, 1.0));

	LambertMaterial material;
	material.diffuseColor = pigment.rgb * vPigment.rgb * (1.0 - 0.17 * uWetRoad);
	material.specularStrength = 0.0;
	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));
	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	float ao = vPigment.a;
	vec3 lit = reflectedLight.directDiffuse * vSun * mix(0.38, 1.0, ao)
		+ (reflectedLight.indirectDiffuse + material.diffuseColor * uBounceColor) * ao;
	vec3 inscatter;
	vec3 transmittance = aerialPerspective(vWorld, cameraPosition, uHazeDensity, inscatter);
	gl_FragColor = vec4(lit * transmittance + inscatter, 1.0);
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
#endif
