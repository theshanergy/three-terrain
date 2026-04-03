// Derive surface normal from the heightmap (central differences).
// Shared between grass.vert.glsl and terrain.frag.glsl.
// Depends on: HEIGHTMAP_SIZE (define), uHeightmap, uTerrainHeightScale, uCoverageSize
vec3 getTerrainNormal(vec2 hmUV) {
	float texelSize = 1.0 / HEIGHTMAP_SIZE;
	float worldStep = texelSize * uCoverageSize;
	float hL = texture2D(uHeightmap, hmUV + vec2(-texelSize, 0.0)).r * uTerrainHeightScale;
	float hR = texture2D(uHeightmap, hmUV + vec2( texelSize, 0.0)).r * uTerrainHeightScale;
	float hD = texture2D(uHeightmap, hmUV + vec2(0.0, -texelSize)).r * uTerrainHeightScale;
	float hU = texture2D(uHeightmap, hmUV + vec2(0.0,  texelSize)).r * uTerrainHeightScale;
	return normalize(vec3(
		-(hR - hL) / (2.0 * worldStep),
		1.0,
		-(hU - hD) / (2.0 * worldStep)
	));
}
