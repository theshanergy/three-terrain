// Instanced grass blade fragment shader.
// Uses Three.js standard Lambert lighting with CSM cascade shadow maps.

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>

uniform sampler2D map;
uniform vec3 sunColor;
uniform vec3 fogColor;
uniform float fogDensity;
uniform float grassFogFar;

varying vec3 vGrassColor;
varying vec3 vWorldNormal;
varying vec2 vUv;

void main() {
	vec4 texColor = texture2D(map, vUv);

	float depth = gl_FragCoord.z / gl_FragCoord.w;

	// Distance-based alpha fade
	float alpha = 1.0 - smoothstep(grassFogFar * 0.55, grassFogFar * 0.80, depth);
	if (alpha < 0.01) discard;

	// Lambert lighting with CSM cascade shadows
	vec3 normal = normalize(mat3(viewMatrix) * vWorldNormal);

	LambertMaterial material;
	material.diffuseColor = vGrassColor * texColor.rgb;
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	vec3 finalColor = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + material.diffuseColor * sunColor * 0.45;

	// Exponential-squared fog matching scene FogExp2
	float fogFactor = 1.0 - exp(-fogDensity * fogDensity * depth * depth);
	finalColor = mix(finalColor, fogColor, clamp(fogFactor, 0.0, 1.0));

	gl_FragColor = vec4(finalColor, alpha);

	#include <tonemapping_fragment>
}
