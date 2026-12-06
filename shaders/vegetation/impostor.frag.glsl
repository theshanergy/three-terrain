// Multi-angle baked tree impostor fragment shader.
// Performs smooth 4-tap azimuth+elevation capture blending in premultiplied color
// and coverage-weighted baked normals, lit via Three.js Lambert/CSM pipeline with
// golden-hour crown translucency and shared height-aware aerial perspective.

#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <lights_lambert_pars_fragment>

#define COLUMNS (%%COLUMNS%%)
#define ELEVATIONS (%%ELEVATIONS%%)
#define ROWS (%%ROWS%%)
#define TILE_SIZE (%%TILE_SIZE%%)
#define MAX_MIP (%%MAX_MIP%%)

uniform sampler2D uTreeAlbedo;
uniform sampler2D uTreeNormal;
uniform vec3 sunColor;
uniform vec3 sunDirection;
uniform vec3 skyColor;
uniform vec3 fogColor;
uniform float fogDensity;
uniform float uWaterLevel;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec4 vAtlasView;
varying vec2 vYaw;

%%ATMOSPHERE%%

vec2 captureUv(vec2 view) {
	float column = mod(view.x, COLUMNS);
	float row = floor(vAtlasView.z + 0.5) * ELEVATIONS + min(view.y, ELEVATIONS - 1.0);
	return vec2((column + vUv.x) / COLUMNS, 1.0 - (row + 1.0 - vUv.y) / ROWS);
}

void sampleCapture(vec2 view, float mip, float weight, inout vec4 albedo, inout vec3 capturedN) {
	vec2 uv = captureUv(view);
	vec4 sampleColor = textureLod(uTreeAlbedo, uv, mip);
	float coverage = sampleColor.a * weight;
	albedo += vec4(sampleColor.rgb * coverage, coverage);
	capturedN += (textureLod(uTreeNormal, uv, mip).rgb * 2.0 - 1.0) * coverage;
}

void main() {
	vec2 footprint = fwidth(vUv) * TILE_SIZE;
	float mip = clamp(log2(max(max(footprint.x, footprint.y), 1.0)), 0.0, MAX_MIP);

	vec2 view = floor(vAtlasView.xy);
	vec2 blend = smoothstep(vec2(0.30, 0.02), vec2(0.70, 0.98), fract(vAtlasView.xy));

	vec4 albedo = vec4(0.0);
	vec3 capturedN = vec3(0.0);

	for (int y = 0; y < 2; y++) {
		float elevationWeight = y == 0 ? 1.0 - blend.y : blend.y;
		if (elevationWeight <= 0.0) continue;
		for (int x = 0; x < 2; x++) {
			float weight = elevationWeight * (x == 0 ? 1.0 - blend.x : blend.x);
			if (weight > 0.0) {
				sampleCapture(view + vec2(float(x), float(y)), mip, weight, albedo, capturedN);
			}
		}
	}

	if (albedo.a < 0.24) discard;

	vec3 surfaceColor = albedo.rgb / max(albedo.a, 0.001);
	vec3 n = normalize(capturedN);
	n.xz = mat2(vYaw.y, -vYaw.x, vYaw.x, vYaw.y) * n.xz;
	// Modest upward bias prevents black speckles from aggregate downward-facing needle cards
	n = normalize(vec3(n.x, max(n.y, 0.22), n.z));

	vec3 normal = normalize(mat3(viewMatrix) * n);

	LambertMaterial material;
	material.diffuseColor = surfaceColor;
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	vec3 viewDir = normalize(vWorldPos - cameraPosition);
	vec3 sunDirN = normalize(sunDirection);
	// Warm golden rim translucency when conifer needles are backlit by low sun
	float backLight = pow(max(dot(viewDir, sunDirN), 0.0), 4.0);
	vec3 crownScatter = surfaceColor * vec3(1.18, 1.08, 0.72) * sunColor * backLight * 0.42;

	vec3 finalColor = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + crownScatter;

	// Unified height-aware aerial perspective matching terrain, water, grass, and 3D trees
	float depth = length(vViewPosition);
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

	gl_FragColor = vec4(finalColor, 1.0);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
