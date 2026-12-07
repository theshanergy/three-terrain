// GPU-driven instanced quadtree terrain vertex shader.
// Features:
// - Displaces a single shared unit-grid geometry from the unified Root Heightmap Atlas
// - Continuous CDLOD vertex geomorphing (zero silhouette popping across LOD boundaries)
// - Exact GPU edge stitching along coarser-LOD seams + downward skirts for cross-tier transitions
// - Camera-relative (RTE) float64→float32 positioning for jitter-free precision at 500+ km

#include <shadowmap_pars_vertex>

attribute vec4 aTileRect;   // (minX - camX, minZ - camZ, tileSize, morphStart)
attribute vec4 aAtlasRect;  // (atlasUvOriginX, atlasUvOriginY, atlasUvSpan, morphInvSpan)
attribute vec4 aEdgeStitch; // (northRatio, southRatio, eastRatio, westRatio)

uniform sampler2D uHeightmapAtlas;
uniform float uTerrainHeightScale;
uniform float uSegments;
uniform vec3 uCamPos;

varying vec3 vWorldPos;
varying vec3 vRelPos;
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
	bool stitched = false;

	// Exact GPU edge stitching on boundaries abutting coarser quadtree neighbors.
	// Only non-multiple vertices on stitched edges take the two-tap interpolation path.
	if (gridIdx.y > uSegments - 0.5 && aEdgeStitch.x > 1.5) {
		stitched = true;
		float r = aEdgeStitch.x;
		float rem = mod(gridIdx.x, r);
		if (rem > 0.5) {
			float i0 = gridIdx.x - rem;
			float i1 = min(i0 + r, uSegments);
			float t = rem / r;
			h = mix(sampleAtlasHeight(vec2(i0 / uSegments, 1.0)), sampleAtlasHeight(vec2(i1 / uSegments, 1.0)), t);
		}
	} else if (gridIdx.y < 0.5 && aEdgeStitch.y > 1.5) {
		stitched = true;
		float r = aEdgeStitch.y;
		float rem = mod(gridIdx.x, r);
		if (rem > 0.5) {
			float i0 = gridIdx.x - rem;
			float i1 = min(i0 + r, uSegments);
			float t = rem / r;
			h = mix(sampleAtlasHeight(vec2(i0 / uSegments, 0.0)), sampleAtlasHeight(vec2(i1 / uSegments, 0.0)), t);
		}
	} else if (gridIdx.x > uSegments - 0.5 && aEdgeStitch.z > 1.5) {
		stitched = true;
		float r = aEdgeStitch.z;
		float rem = mod(gridIdx.y, r);
		if (rem > 0.5) {
			float i0 = gridIdx.y - rem;
			float i1 = min(i0 + r, uSegments);
			float t = rem / r;
			h = mix(sampleAtlasHeight(vec2(1.0, i0 / uSegments)), sampleAtlasHeight(vec2(1.0, i1 / uSegments)), t);
		}
	} else if (gridIdx.x < 0.5 && aEdgeStitch.w > 1.5) {
		stitched = true;
		float r = aEdgeStitch.w;
		float rem = mod(gridIdx.y, r);
		if (rem > 0.5) {
			float i0 = gridIdx.y - rem;
			float i1 = min(i0 + r, uSegments);
			float t = rem / r;
			h = mix(sampleAtlasHeight(vec2(0.0, i0 / uSegments)), sampleAtlasHeight(vec2(0.0, i1 / uSegments)), t);
		}
	}

	// Continuous CDLOD vertical geomorphing:
	// Smoothly morphs odd vertices onto the exact parent-level triangulation
	// (matching grid diagonal (i, j+1)-(i+1, j)) before parent merge triggers.
	// Shared same-LOD edges evaluate identical world distances and identical neighbor
	// samples, keeping transitions 100% watertight with zero texture UV swimming.
	if (!stitched && aAtlasRect.w > 0.0) {
		vec2 parity = mod(gridIdx, 2.0);
		if (parity.x > 0.5 || parity.y > 0.5) {
			vec3 approxRel = vec3(
				aTileRect.x + uv.x * aTileRect.z,
				h * uTerrainHeightScale - uCamPos.y,
				aTileRect.y + uv.y * aTileRect.z
			);
			float morph = clamp((length(approxRel) - aTileRect.w) * aAtlasRect.w, 0.0, 1.0);
			if (morph > 0.001) {
				float invSeg = 1.0 / uSegments;
				float hCoarse;
				if (parity.x > 0.5 && parity.y > 0.5) {
					hCoarse = 0.5 * (
						sampleAtlasHeight(uv + vec2(-invSeg, invSeg)) +
						sampleAtlasHeight(uv + vec2(invSeg, -invSeg))
					);
				} else if (parity.x > 0.5) {
					hCoarse = 0.5 * (
						sampleAtlasHeight(uv + vec2(-invSeg, 0.0)) +
						sampleAtlasHeight(uv + vec2(invSeg, 0.0))
					);
				} else {
					hCoarse = 0.5 * (
						sampleAtlasHeight(uv + vec2(0.0, -invSeg)) +
						sampleAtlasHeight(uv + vec2(0.0, invSeg))
					);
				}
				h = mix(h, hCoarse, morph);
			}
		}
	}

	// Downward skirt vertices (position.y < -0.5) hide any sub-texel height mismatch
	// across multi-tier clipmap seams while preserving surface height shading via vNormalizedHeight.
	float skirtDrop = position.y < -0.5 ? clamp(aTileRect.z * 0.035, 2.0, 420.0) : 0.0;

	vec3 relPos = vec3(
		aTileRect.x + uv.x * aTileRect.z,
		h * uTerrainHeightScale - skirtDrop - uCamPos.y,
		aTileRect.y + uv.y * aTileRect.z
	);

	vRelPos = relPos;
	vWorldPos = relPos + uCamPos;
	vAtlasUv = aAtlasRect.xy + uv * aAtlasRect.z;
	vNormalizedHeight = h;

	// Zero-cancellation RTE view transform (TerrainSurface has identity modelMatrix)
	vec3 viewPos = mat3(viewMatrix) * relPos;
	vViewPosition = -viewPos;
	gl_Position = projectionMatrix * vec4(viewPos, 1.0);

	// Compute shadow coordinates for each CSM cascade
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	vec4 worldPosition = vec4(vWorldPos, 1.0);
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
}
