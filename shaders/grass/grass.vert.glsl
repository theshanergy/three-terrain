// Instanced grass blade vertex shader.
// Adapted from terra (MIT, Mike Linkovich 2017) for Y-up coordinate system.
// Each blade is built from a vertex index; position, shape, and offset are
// per-instance attributes. The patch tiles infinitely around drawPos.
// Uses Three.js Lambert lighting with CSM cascade shadow maps.

#include <shadowmap_pars_vertex>

#define PATCH_SIZE (%%PATCH_SIZE%%)
#define BLADE_SEGS (%%BLADE_SEGS%%)

#define BLADE_DIVS (BLADE_SEGS + 1.0)
#define BLADE_VERTS (BLADE_DIVS * 2.0)

uniform vec2 drawPos;       // camera XZ position
uniform float time;
uniform sampler2D uHeightmap;
uniform sampler2D uNormalMap;
uniform sampler2D uDetailNoise;
uniform vec2 uCoverageOrigin; // heightmap coverage origin (world XZ)
uniform float uCoverageSize;  // heightmap coverage extent (world units)
uniform float uTerrainSize;
uniform float uTerrainHeightScale;
uniform vec3 grassColor;
uniform float windIntensity;

attribute float vindex;
attribute vec4 offset; // x, y = ground-plane position; z = unused; w = rotation
attribute vec4 shape;  // x = width, y = height, z = lean, w = curve

varying vec3 vGrassColor;
varying vec3 vWorldNormal;
varying vec3 vViewPosition;
varying vec2 vUv;

vec2 rotate(float x, float y, float r) {
	float c = cos(r);
	float s = sin(r);
	return vec2(x * c - y * s, x * s + y * c);
}

vec2 rotate(float x, float y, vec2 r) {
	return vec2(x * r.x - y * r.y, x * r.y + y * r.x);
}

void main() {
	float vi = mod(vindex, BLADE_VERTS);
	float di = floor(vi / 2.0);
	float hpct = di / BLADE_SEGS;
	float bside = floor(vindex / BLADE_VERTS);
	float bedge = mod(vi, 2.0);

	// Local blade vertex (Y-up: x = width, y = height, z = flat)
	vec3 vpos = vec3(
		shape.x * (bedge - 0.5) * (1.0 - pow(hpct, 3.0)),
		shape.y * di / BLADE_SEGS,
		0.0
	);

	// Normal starts perpendicular to blade face, rotated by blade yaw
	vec3 normal = vec3(rotate(0.0, bside * 2.0 - 1.0, offset.w), 0.0);
	normal = vec3(normal.x, 0.0, normal.y);

	// Natural curve + animated sway
	float curve = shape.w;
	curve += shape.w + 0.125 * sin(time * 4.0 + offset.w * 0.2 * shape.y + offset.x + offset.y);
	float rot = shape.z + curve * hpct;
	vec2 rotv = vec2(cos(rot), sin(rot));
	vec2 bent = rotate(vpos.z, vpos.y, rotv);
	vpos.z = bent.x;
	vpos.y = bent.y;
	vec2 bentN = rotate(normal.z, normal.y, rotv);
	normal.z = bentN.x;
	normal.y = bentN.y;

	// Rotate blade around Y axis (yaw on ground plane)
	rotv = vec2(cos(offset.w), sin(offset.w));
	vpos.xz = rotate(vpos.x, vpos.z, rotv);
	normal.xz = rotate(normal.x, normal.z, rotv);

	// Grid tiling: decide which tile this blade belongs to
	vec2 gridOffset = vec2(
		floor((drawPos.x - offset.x) / PATCH_SIZE) * PATCH_SIZE + PATCH_SIZE / 2.0,
		floor((drawPos.y - offset.y) / PATCH_SIZE) * PATCH_SIZE + PATCH_SIZE / 2.0
	);
	vec2 bladePos = offset.xy + gridOffset;

	// Heightmap UV from coverage window
	vec2 samplePos = (bladePos - uCoverageOrigin) / uCoverageSize;

	// Circular distance falloff — shrink blades near the patch edge
	// so there's no visible hard boundary as the camera moves.
	float patchDist = length(bladePos - drawPos);
	float FADE_START = PATCH_SIZE * 0.42;
	float FADE_END   = PATCH_SIZE * 0.56;
	float edgeFade = 1.0 - smoothstep(FADE_START, FADE_END, patchDist);

	// Wind
	vec2 windUV = vec2(
		samplePos.x - time / 2500.0,
		samplePos.y - time / 200.0
	) * 6.0;
	float wind = texture2D(uDetailNoise, windUV).r;
	wind = (clamp(wind, 0.25, 1.0) - 0.25) * (1.0 / 0.75);
	wind = wind * wind * windIntensity;
	wind *= hpct;
	wind = -wind;
	rotv = vec2(cos(wind), sin(wind));
	bent = rotate(vpos.z, vpos.y, rotv);
	vpos.z = bent.x;
	vpos.y = bent.y;
	bentN = rotate(normal.z, normal.y, rotv);
	normal.z = bentN.x;
	normal.y = bentN.y;

	// ---------------------------------------------------------------
	// Grass placement – replicates terrain material's groundBlend
	// logic exactly so blades appear where the ground texture is green.
	// ---------------------------------------------------------------

	// Sample heightfield: R=height, G=erosionOcclusion, B=grassCoverage, A=trees
	vec4 hdata = texture2D(uHeightmap, samplePos);
	float normalizedHeight = hdata.r;
	float altitude = normalizedHeight * uTerrainHeightScale;

	// Detail noise breakup (tiling UV, same as terrain material)
	vec2 detailUV = fract(bladePos / uTerrainSize + vec2(0.5));
	float breakup = texture2D(uDetailNoise, detailUV).x;

	// Read baked normal (single texture read instead of 4 heightmap central-difference reads)
	vec3 surfNormal = texture2D(uNormalMap, samplePos).xyz * 2.0 - 1.0;
	float slopeAmount = 1.0 - surfNormal.y;

	// Match the configured grass terrain layer so blades only appear where the
	// ground material is actually green, not on beach/pure sand bands.
	float transitionNoise = breakup * 0.015 - 0.0075;
	float noisyHeight = normalizedHeight + transitionNoise;
		float grassAmount = smoothstep(0.375, 0.415, noisyHeight);
		grassAmount *= smoothstep(0.28, 0.035, slopeAmount + breakup * 0.1);

		// Green coverage from baked heightmap (B channel centralises moisture + elevation)
		float groundBlend = hdata.b;
		groundBlend *= smoothstep(0.28, 0.035, slopeAmount + breakup * 0.1);

	float degenerate = grassAmount * groundBlend;

	// Circular edge fade + coverage bounds
	float inBounds = step(0.0, samplePos.x) * step(samplePos.x, 1.0)
	              * step(0.0, samplePos.y) * step(samplePos.y, 1.0);
	degenerate *= inBounds * edgeFade;

	vpos *= degenerate;

	// Per-blade colour variation (lighting handled in fragment via Lambert pipeline)
	vec3 color = min(vec3(grassColor.r * 1.25, grassColor.g * 1.25, grassColor.b * 0.95), 1.0);

	float heightLight = 1.0 - hpct;
	heightLight = heightLight * heightLight;
	float base = max(1.0 - heightLight * 0.5, 0.0);

	vGrassColor = vec3(
		base * 0.75 + cos(offset.x * 80.0) * 0.1,
		base * 0.95 + sin(offset.y * 140.0) * 0.05,
		base * 0.95 + sin(offset.x * 99.0) * 0.05
	) * color;

	// Blend blade normal with terrain surface normal for smooth macro lighting
	vWorldNormal = normalize(normal + surfNormal * 0.5);

	// Blade texture UV
	vUv = vec2(bedge, di * 2.0);

	// World position (Y-up)
	vpos.x += bladePos.x;
	vpos.z += bladePos.y;
	vpos.y += altitude;

	vec4 worldPosition = modelMatrix * vec4(vpos, 1.0);
	vec4 mvPosition = modelViewMatrix * vec4(vpos, 1.0);
	vViewPosition = -mvPosition.xyz;
	gl_Position = projectionMatrix * mvPosition;

	// Compute shadow coordinates for each CSM cascade
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
}
