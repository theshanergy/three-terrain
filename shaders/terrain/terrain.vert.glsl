// GPU-driven instanced quadtree terrain vertex shader.
// Displaces a single shared unit-grid geometry from the unified Root Heightmap Atlas
// with exact GPU edge stitching along coarser-LOD seams and CSM shadow coordinates.

#include <shadowmap_pars_vertex>

attribute vec4 aTileRect;   // (minX, minZ, tileSize, 0)
attribute vec4 aAtlasRect;  // (atlasUvOriginX, atlasUvOriginY, atlasUvSpan, 0)
attribute vec4 aEdgeStitch; // (northRatio, southRatio, eastRatio, westRatio)

uniform sampler2D uHeightmapAtlas;
uniform float uTerrainHeightScale;
uniform float uSegments;

varying vec3 vWorldPos;
varying vec3 vViewPosition;
varying vec2 vAtlasUv;
varying float vNormalizedHeight;

float sampleAtlasHeight(vec2 localUv) {
	return texture2D(uHeightmapAtlas, aAtlasRect.xy + localUv * aAtlasRect.z).r;
}

void main() {
	vec2 uv = position.xz;
	vec2 gridIdx = floor(uv * uSegments + 0.5);

	float h = sampleAtlasHeight(uv);

	// Exact GPU edge stitching on boundaries abutting coarser quadtree neighbors.
	// Only non-multiple vertices on stitched edges take the two-tap interpolation path.
	if (gridIdx.y > uSegments - 0.5 && aEdgeStitch.x > 1.5) {
		float r = aEdgeStitch.x;
		float rem = mod(gridIdx.x, r);
		if (rem > 0.5) {
			float i0 = gridIdx.x - rem;
			float i1 = min(i0 + r, uSegments);
			float t = rem / r;
			h = mix(sampleAtlasHeight(vec2(i0 / uSegments, 1.0)), sampleAtlasHeight(vec2(i1 / uSegments, 1.0)), t);
		}
	} else if (gridIdx.y < 0.5 && aEdgeStitch.y > 1.5) {
		float r = aEdgeStitch.y;
		float rem = mod(gridIdx.x, r);
		if (rem > 0.5) {
			float i0 = gridIdx.x - rem;
			float i1 = min(i0 + r, uSegments);
			float t = rem / r;
			h = mix(sampleAtlasHeight(vec2(i0 / uSegments, 0.0)), sampleAtlasHeight(vec2(i1 / uSegments, 0.0)), t);
		}
	} else if (gridIdx.x > uSegments - 0.5 && aEdgeStitch.z > 1.5) {
		float r = aEdgeStitch.z;
		float rem = mod(gridIdx.y, r);
		if (rem > 0.5) {
			float i0 = gridIdx.y - rem;
			float i1 = min(i0 + r, uSegments);
			float t = rem / r;
			h = mix(sampleAtlasHeight(vec2(1.0, i0 / uSegments)), sampleAtlasHeight(vec2(1.0, i1 / uSegments)), t);
		}
	} else if (gridIdx.x < 0.5 && aEdgeStitch.w > 1.5) {
		float r = aEdgeStitch.w;
		float rem = mod(gridIdx.y, r);
		if (rem > 0.5) {
			float i0 = gridIdx.y - rem;
			float i1 = min(i0 + r, uSegments);
			float t = rem / r;
			h = mix(sampleAtlasHeight(vec2(0.0, i0 / uSegments)), sampleAtlasHeight(vec2(0.0, i1 / uSegments)), t);
		}
	}

	// Downward skirt vertices (position.y < -0.5) hide any sub-texel height mismatch
	// across multi-tier clipmap seams while preserving surface height shading via vNormalizedHeight.
	float skirtDrop = position.y < -0.5 ? clamp(aTileRect.z * 0.035, 2.0, 420.0) : 0.0;

	vec3 displacedPos = vec3(
		aTileRect.x + uv.x * aTileRect.z,
		h * uTerrainHeightScale - skirtDrop,
		aTileRect.y + uv.y * aTileRect.z
	);

	vec4 worldPos = modelMatrix * vec4(displacedPos, 1.0);
	vWorldPos = worldPos.xyz;
	vAtlasUv = aAtlasRect.xy + uv * aAtlasRect.z;
	vNormalizedHeight = h;

	vec4 mvPosition = modelViewMatrix * vec4(displacedPos, 1.0);
	vViewPosition = -mvPosition.xyz;
	gl_Position = projectionMatrix * mvPosition;

	// Compute shadow coordinates for each CSM cascade
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	vec4 worldPosition = worldPos;
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
}
