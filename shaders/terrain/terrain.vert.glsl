// GPU-driven instanced quadtree terrain vertex shader.
// Displaces a shared unit-grid geometry from the unified Root Heightmap Atlas with
// CDLOD geomorphing, GPU edge stitching, downward skirts and camera-relative coordinates.

#include <shadowmap_pars_vertex>

attribute vec4 aTileRect;   // (minX - camX, minZ - camZ, tileSize, morphStart)
attribute vec4 aAtlasRect;  // (atlasUvOriginX, atlasUvOriginY, atlasUvSpan, morphInvSpan)
attribute vec4 aEdgeStitch; // (northRatio, southRatio, eastRatio, westRatio)
attribute vec4 aBasin, aSecondBasin;
attribute vec2 aLevels;
flat varying vec4 vBasin, vSecondBasin;
flat varying vec2 vLevels;

uniform sampler2D uHeightmapAtlas;
uniform float uTerrainHeightScale;
uniform float uWaterLevel;
uniform float uSegments;
uniform vec3 uCamPos;
uniform int uStandSeed;

varying vec3 vWorldPos;
varying vec3 vRelPos;
varying vec3 vViewPosition;
varying vec2 vAtlasUv;
varying float vNormalizedHeight;
varying float vGrove;

// Same four-corner field that groups pines in populatePatch. Interpolate
// across the ground triangles, keeping the hash out of the pixel shader.
float grove(vec2 xz) {
	vec2 p = vec2(xz.x - 0.6 * xz.y, xz.y + 0.6 * xz.x) / vec2(103.0, 155.0);
	uvec2 cell = uvec2(ivec2(floor(p)));
	const uint x = 374761393u, z = 668265263u;
	uvec4 k = cell.x * x + cell.y * z + uint(uStandSeed) + uvec4(0u, x, z, x + z);
	k = (k ^ (k >> 16u)) * 0x7feb352du;
	k = (k ^ (k >> 15u)) * 0x846ca68bu;
	vec4 corners = vec4(k ^ (k >> 16u)) * (1.0 / 4294967296.0);
	vec2 t = smoothstep(vec2(0.0), vec2(1.0), fract(p));
	vec2 row = mix(corners.xz, corners.yw, t.x);
	return mix(row.x, row.y, t.y);
}


%%ATLAS%%

float sampleAtlasHeight(vec2 localUv) {
	vec3 unused;
	return atlasHeight(localUv, unused);
}

float stitchEdgeHeight(float alongIdx, float r, float fixedUv, bool alongX, float fallbackH) {
	float rem = mod(alongIdx, r);
	if (rem <= 0.5) return fallbackH;
	float u0 = (alongIdx - rem) / uSegments;
	float u1 = min(alongIdx - rem + r, uSegments) / uSegments;
	float h0 = sampleAtlasHeight(alongX ? vec2(u0, fixedUv) : vec2(fixedUv, u0));
	float h1 = sampleAtlasHeight(alongX ? vec2(u1, fixedUv) : vec2(fixedUv, u1));
	return mix(h0, h1, rem / r);
}

void main() {
	vec2 uv = position.xz;
	vec2 gridIdx = floor(uv * uSegments + 0.5);

	float h = atlasHeight(uv, vParentAtlas);
	bool stitched = false;

	if (gridIdx.y > uSegments - 0.5 && aEdgeStitch.x > 1.5) {
		stitched = true;
		h = stitchEdgeHeight(gridIdx.x, aEdgeStitch.x, 1.0, true, h);
	} else if (gridIdx.y < 0.5 && aEdgeStitch.y > 1.5) {
		stitched = true;
		h = stitchEdgeHeight(gridIdx.x, aEdgeStitch.y, 0.0, true, h);
	} else if (gridIdx.x > uSegments - 0.5 && aEdgeStitch.z > 1.5) {
		stitched = true;
		h = stitchEdgeHeight(gridIdx.y, aEdgeStitch.z, 1.0, false, h);
	} else if (gridIdx.x < 0.5 && aEdgeStitch.w > 1.5) {
		stitched = true;
		h = stitchEdgeHeight(gridIdx.y, aEdgeStitch.w, 0.0, false, h);
	}

	// Continuous CDLOD vertical geomorphing matching grid diagonal (i, j+1)-(i+1, j)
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
				vec2 stepOff = (parity.x > 0.5 && parity.y > 0.5)
					? vec2(-invSeg, invSeg)
					: (parity.x > 0.5 ? vec2(invSeg, 0.0) : vec2(0.0, invSeg));
				float hCoarse = 0.5 * (sampleAtlasHeight(uv - stepOff) + sampleAtlasHeight(uv + stepOff));
				h = mix(h, hCoarse, morph);
			}
		}
	}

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
	vBasin = aBasin;
	vSecondBasin = aSecondBasin;
	vLevels = aLevels;
	vGrove = aTileRect.z <= 2048.0 ? grove(vWorldPos.xz) : 0.5;

	// Zero-cancellation RTE view transform (TerrainSurface has identity modelMatrix)
	vec3 viewPos = mat3(viewMatrix) * relPos;
	vViewPosition = -viewPos;
	gl_Position = projectionMatrix * vec4(viewPos, 1.0);

	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	vec4 worldPosition = vec4(vWorldPos, 1.0);
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
}
