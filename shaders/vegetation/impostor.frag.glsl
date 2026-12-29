// Filtered multi-view canopy impostors with cloud shadows and aerial perspective.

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
uniform vec3 uBounceColor;
uniform float uHazeDensity;
uniform vec3 uImpostorFade; // (fadeStart, fadeEnd, singleTapDist)

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vAtlasView;
varying vec2 vYaw;
varying float vCoverage;

%%AERIAL_PERSPECTIVE%%
%%CLOUD_SHADOW%%
%%ILLUMINATION%%

vec2 captureUv(vec2 view) {
	float column = mod(view.x, COLUMNS);
	float row = floor(vAtlasView.z + 0.5) * ELEVATIONS + min(view.y, ELEVATIONS - 1.0);
	return vec2((column + vUv.x) / COLUMNS, 1.0 - (row + 1.0 - vUv.y) / ROWS);
}

void sampleCapture(vec2 view, float mip, float weight, inout vec4 albedo, inout vec3 capturedN) {
	vec2 uv = captureUv(view);
	vec4 sampleColor = textureLod(uTreeAlbedo, uv, mip);
	float coverage = sampleColor.a * weight;
	// Transparent atlas texels decode to black. At coarse mips their RGB
	// has already diluted the silhouette, so avoid weighting it twice.
	float filtered = smoothstep(0.0, 2.0, mip);
	float fill = mix(1.0, max(sampleColor.a, 0.24), filtered);
	// The colour atlas has some edge padding, while the normals have none.
	albedo += vec4(sampleColor.rgb * (coverage * inversesqrt(fill)), coverage);
	vec3 encoded = textureLod(uTreeNormal, uv, mip).rgb;
	capturedN += (encoded * (2.0 / fill) - 1.0) * coverage;
}

void main() {
	float distanceToEye = length(vWorldPos - cameraPosition);
	float distFade = vCoverage;

	vec2 footprint = fwidth(vUv) * TILE_SIZE;
	float mip = clamp(log2(max(max(footprint.x, footprint.y), 1.0)), 0.0, MAX_MIP);

	vec4 albedo = vec4(0.0);
	vec3 capturedN = vec3(0.0);

	// Beyond singleTapDist, snap to nearest capture (2 taps instead of 4-8) for 2-4x faster distant forests
	if (distanceToEye > uImpostorFade.z) {
		sampleCapture(floor(vAtlasView.xy + 0.5), mip, 1.0, albedo, capturedN);
	} else {
		vec2 view = floor(vAtlasView.xy);
		vec2 blend = smoothstep(vec2(0.30, 0.02), vec2(0.70, 0.98), fract(vAtlasView.xy));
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
	}

	if (albedo.a * distFade < 0.24) discard;

	vec3 surfaceColor = albedo.rgb / max(albedo.a, 0.001);
	float nLen = length(capturedN);
	vec3 n = nLen > 1e-4 ? (capturedN / nLen) : vec3(0.0, 1.0, 0.0);
	n.xz = mat2(vYaw.y, -vYaw.x, vYaw.x, vYaw.y) * n.xz;
	n = normalize(vec3(n.x, max(n.y, 0.20), n.z));

	vec3 normal = normalize(mat3(viewMatrix) * n);

	LambertMaterial material;
	material.diffuseColor = surfaceColor;
	material.specularStrength = 0.0;

	ReflectedLight reflectedLight = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));

	#include <lights_fragment_begin>
	#include <lights_fragment_end>

	reflectedLight.directDiffuse *= treeVisibility(vWorldPos, uApSunDir);

	vec3 finalColor = reflectedLight.directDiffuse + (reflectedLight.indirectDiffuse + surfaceColor * uBounceColor) * 0.90;

	vec3 apInscatter;
	vec3 apT = aerialPerspective(vWorldPos, cameraPosition, uHazeDensity, apInscatter);
	finalColor = finalColor * apT + apInscatter;

	gl_FragColor = vec4(finalColor, 1.0);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
