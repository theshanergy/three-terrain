// Chunked instanced grass blade fragment shader.
// Uses DoubleSide with gl_FrontFacing normal flip, Three.js Lambert/CSM lighting,
// golden-hour translucent subsurface backlighting, wind-wave sheen, and shared aerial perspective.

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>

uniform sampler2D map;
uniform vec3 sunColor;
uniform vec3 sunDirection;
uniform vec3 skyColor;
uniform vec3 fogColor;
uniform float fogDensity;
uniform float grassFogFar;
uniform float uWaterLevel;

varying vec3 vGrassColor;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec2 vUv;
varying float vHeightPct;
varying float vWindGust;

%%ATMOSPHERE%%

void main() {
	float depth = length(vViewPosition);

	// Distance-based alpha fade
	float alpha = 1.0 - smoothstep(grassFogFar * 0.58, grassFogFar * 0.96, depth);
	if (alpha < 0.01) discard;

	vec4 texColor = texture2D(map, vUv);

	// Softly blend normal for double-sided blades while keeping sky-facing smoothness
	vec3 worldNorm = gl_FrontFacing ? vWorldNormal : normalize(vec3(-vWorldNormal.x, max(vWorldNormal.y, 0.25), -vWorldNormal.z));
	vec3 normal = normalize(mat3(viewMatrix) * worldNorm);

	// Modulate blade albedo with subtle blade fiber texture
	vec3 bladeAlbedo = vGrassColor * mix(vec3(0.75), texColor.rgb * 1.15, 0.55);

	LambertMaterial material;
	material.diffuseColor = bladeAlbedo;
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	// Root ambient occlusion anchors blades softly into the meadow floor
	float rootAO = mix(0.48, 1.06, smoothstep(0.0, 0.72, vHeightPct));
	vec3 finalColor = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse * rootAO;

	// Golden-hour subsurface translucency when backlit by the low sun
	vec3 viewDir = normalize(vWorldPos - cameraPosition);
	vec3 sunDirN = normalize(sunDirection);
	float backLight = pow(max(dot(viewDir, sunDirN), 0.0), 4.5);
	// Mask translucency by direct illumination so deeply shadowed blades don't glow unnaturally
	float directLit = clamp(dot(reflectedLight.directDiffuse, vec3(0.3, 0.59, 0.11)) * 2.2, 0.08, 1.0);
	vec3 translucency = bladeAlbedo * vec3(1.45, 1.25, 0.65) * sunColor * backLight * smoothstep(0.18, 0.95, vHeightPct) * directLit * 0.85;
	finalColor += translucency;

	// Subtle sunlit shimmer along wind-bent blade tips
	float windSheen = vWindGust * smoothstep(0.45, 1.0, vHeightPct) * directLit * 0.12;
	finalColor += sunColor * bladeAlbedo * windSheen;

	// Shared height-aware aerial perspective matching terrain, water, and sky
	finalColor = ApplyAerialPerspective(
		finalColor,
		vWorldPos,
		cameraPosition,
		depth,
		uWaterLevel,
		fogDensity,
		skyColor,
		fogColor,
		sunDirN,
		sunColor
	);

	gl_FragColor = vec4(finalColor, alpha);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
