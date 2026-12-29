// RGBA16F. The stereographic projection of an upward-facing normal fits in
// two signed channels. Cache the regional moisture and beach fields alongside
// it so geometry LOD, reflection and grass all see the same habitat.
// Clamps sample UVs inside the current atlas slot's texel bounds so apron texels
// never bleed across neighboring root slots.

CLIMATE_CODE

uniform sampler2D uHeightmap;
uniform vec2 uGridOrigin;
uniform float uTerrainSize;
uniform float uHeightScale;
uniform float uTexelWorldSize;
uniform float uAtlasSize;
uniform vec4 uSlotUvBounds; // (minU, minV, maxU, maxV) — texel centers of this slot

void main() {
	vec2 uv = gl_FragCoord.xy / uAtlasSize;
	float stepUV = 1.0 / uAtlasSize;

	vec2 uvL = vec2(max(uv.x - stepUV, uSlotUvBounds.x), uv.y);
	vec2 uvR = vec2(min(uv.x + stepUV, uSlotUvBounds.z), uv.y);
	vec2 uvD = vec2(uv.x, max(uv.y - stepUV, uSlotUvBounds.y));
	vec2 uvU = vec2(uv.x, min(uv.y + stepUV, uSlotUvBounds.w));

	float hL = texture2D(uHeightmap, uvL).r * uHeightScale;
	float hR = texture2D(uHeightmap, uvR).r * uHeightScale;
	float hD = texture2D(uHeightmap, uvD).r * uHeightScale;
	float hU = texture2D(uHeightmap, uvU).r * uHeightScale;

	float spanX = max((uvR.x - uvL.x) * uAtlasSize, 1.0) * uTexelWorldSize;
	float spanZ = max((uvU.y - uvD.y) * uAtlasSize, 1.0) * uTexelWorldSize;

	vec3 normal = normalize(vec3(
		-(hR - hL) / spanX,
		1.0,
		-(hU - hD) / spanZ
	));

	vec2 grid = uGridOrigin + (uv - uSlotUvBounds.xy) * uAtlasSize;
	vec2 p = grid * uTexelWorldSize / uTerrainSize + climateSeedOffset();
	float moisture = climateMoisture(p);
	gl_FragColor = vec4(normal.xz / (1.0 + normal.y), moisture, climateBeachW(p, moisture));
}
