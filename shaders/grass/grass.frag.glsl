// Chunked instanced grass blade fragment shader.
// Uses DoubleSide with gl_FrontFacing normal flip, Three.js Lambert/CSM lighting,
// and sun-inscattered aerial perspective fog matching terrain and sky.

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>

uniform sampler2D map;
uniform vec3 sunColor;
uniform vec3 sunDirection;
uniform vec3 fogColor;
uniform float fogDensity;
uniform float grassFogFar;

varying vec3 vGrassColor;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec2 vUv;

void main() {
	float depth = length(vViewPosition);

	// Distance-based alpha fade
	float alpha = 1.0 - smoothstep(grassFogFar * 0.62, grassFogFar * 0.96, depth);
	if (alpha < 0.01) discard;

	vec4 texColor = texture2D(map, vUv);

	// Flip normal for back-facing blades (eliminates doubled geometry)
	vec3 worldNorm = gl_FrontFacing ? vWorldNormal : -vWorldNormal;
	vec3 normal = normalize(mat3(viewMatrix) * normalize(worldNorm));

	LambertMaterial material;
	material.diffuseColor = vGrassColor * texColor.rgb;
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	vec3 finalColor = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + material.diffuseColor * sunColor * 0.45;

	// Sun-inscattered exponential-squared fog matching terrain & sky
	float fogFactor = 1.0 - exp(-fogDensity * fogDensity * depth * depth);
	vec3 viewDir = normalize(vWorldPos - cameraPosition);
	float sunScatter = pow(max(dot(viewDir, normalize(sunDirection)), 0.0), 6.0);
	vec3 aerialFogColor = fogColor + sunColor * sunScatter * 0.22;
	finalColor = mix(finalColor, aerialFogColor, clamp(fogFactor, 0.0, 1.0));

	gl_FragColor = vec4(finalColor, alpha);

	#include <tonemapping_fragment>
}
