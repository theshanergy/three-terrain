// Multi-layer instanced alpine meadow vegetation fragment shader (exact offroadearth approach).
// Wrapped Lambert + golden-green backlit subsurface transmission + cloud shadows +
// bounce lighting + analytic 3-layer aerial perspective.

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>

%%DEFINES%%

#ifdef GRASS_TEXTURED
uniform sampler2D uFoliage;
#endif

uniform vec3 uBounceColor;
uniform float uHazeDensity;
%%AERIAL_PERSPECTIVE%%

varying vec3 vGrassColor;
varying vec3 vViewNormal;
varying vec3 vLeaf; // x = root AO, y = translucency, z = cloud shadow
varying vec2 vFoliageUv;
varying float vSpriteKind;
varying vec3 vWorldPos;
#ifdef GRASS_DITHER_FADE
varying float vFade;
#endif

void RE_Direct_Grass(
	const in IncidentLight directLight,
	const in vec3 geometryPosition,
	const in vec3 geometryNormal,
	const in vec3 geometryViewDir,
	const in vec3 geometryClearcoatNormal,
	const in LambertMaterial material,
	inout ReflectedLight reflectedLight
) {
	float ndl = dot(geometryNormal, directLight.direction);
	float diffuse = saturate((ndl + 0.32) / 1.32);
	float directOcc = mix(1.0, vLeaf.x, 0.5);
	reflectedLight.directDiffuse += directLight.color * (diffuse * directOcc) * BRDF_Lambert(material.diffuseColor);

	if (vLeaf.y > 0.01) {
		float toward = saturate(dot(geometryViewDir, -directLight.direction));
		float rim = smoothstep(0.3, 1.0, vLeaf.x);
		float lobe = 0.85 * toward * toward * toward + 0.16 * saturate(0.35 - ndl);
		float through = vLeaf.y * lobe * (0.3 + 0.7 * rim);
		vec3 transTint = material.diffuseColor * vec3(1.55, 1.75, 0.60);
		reflectedLight.directDiffuse += directLight.color * transTint * (through * 1.15) * RECIPROCAL_PI;
	}
}

void RE_IndirectDiffuse_Grass(
	const in vec3 irradiance,
	const in vec3 geometryPosition,
	const in vec3 geometryNormal,
	const in vec3 geometryViewDir,
	const in vec3 geometryClearcoatNormal,
	const in LambertMaterial material,
	inout ReflectedLight reflectedLight
) {
	reflectedLight.indirectDiffuse += irradiance * (0.18 + 0.82 * vLeaf.x) * BRDF_Lambert(material.diffuseColor);
}

#undef RE_Direct
#define RE_Direct RE_Direct_Grass
#undef RE_IndirectDiffuse
#define RE_IndirectDiffuse RE_IndirectDiffuse_Grass

float bladeShade(float u) {
	float across = u - 0.5;
	float rib = 1.0 - smoothstep(0.0, 0.2, abs(across));
	return 0.90 + 0.24 * rib + 0.14 * clamp(across * 6.0, -1.0, 1.0);
}

void main() {
	float alpha = 1.0;

	#ifdef GRASS_DITHER_FADE
	if (vFade < 0.999) {
		float rank = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
		#ifdef ALPHA_TO_COVERAGE
			if (vFade < 0.25) {
				if (rank >= vFade * 4.0) discard;
				alpha = 0.26;
			} else {
				alpha = clamp(vFade + (rank - 0.5) * 0.24, 0.0, 1.0);
			}
		#else
			if (rank >= vFade) discard;
		#endif
	}
	#endif

	vec3 normal = normalize(vViewNormal);

	LambertMaterial material;
	#ifdef GRASS_TEXTURED
	if (vSpriteKind > 0.5) {
		vec4 tex = texture2D(uFoliage, vFoliageUv);
		float fw = max(fwidth(tex.a), 0.0001);
		float cov = (tex.a - 0.42) / fw + 0.5;
		#ifdef ALPHA_TO_COVERAGE
			if (cov < 0.06) discard;
			alpha = min(cov, 1.0);
		#else
			if (cov < 0.5) discard;
		#endif
		material.diffuseColor = vGrassColor * tex.rgb;
	} else {
		material.diffuseColor = vGrassColor * bladeShade(vFoliageUv.x);
	}
	#else
	material.diffuseColor = vGrassColor * bladeShade(vFoliageUv.x);
	#endif
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	reflectedLight.directDiffuse *= vLeaf.z;

	float rootAo = 0.18 + 0.82 * vLeaf.x;
	vec3 outColor = reflectedLight.directDiffuse
		+ reflectedLight.indirectDiffuse + material.diffuseColor * uBounceColor * rootAo;

	vec3 apInscatter;
	vec3 apT = aerialPerspective(vWorldPos, cameraPosition, uHazeDensity, apInscatter);
	outColor = outColor * apT + apInscatter;

	gl_FragColor = vec4(outColor, alpha);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
