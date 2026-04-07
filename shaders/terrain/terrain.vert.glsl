// Terrain tile vertex shader.
// Standard Y-up MVP transform with world-position passing for fragment blending.
// Outputs vViewPosition for CSM depth and shadow coordinates for cascade shadows.

#include <shadowmap_pars_vertex>

varying vec3 vWorldPos;
varying vec3 vViewPosition;
varying vec2 vTerrainUv;

uniform vec2 uCoverageOrigin;
uniform float uCoverageSize;

void main() {
	vec4 worldPos = modelMatrix * vec4(position, 1.0);
	vWorldPos = worldPos.xyz;
	vTerrainUv = (worldPos.xz - uCoverageOrigin) / uCoverageSize;

	vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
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
