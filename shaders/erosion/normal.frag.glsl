// Derives surface normals + slope from a slot in the unified heightmap atlas
// via central differences and packs into RGBA: RGB = normal * 0.5 + 0.5, A = slopeAmount.
// Clamps sample UVs inside the current atlas slot's texel bounds so apron texels
// never bleed across neighboring root slots.

uniform sampler2D uHeightmap;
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

	// RGB = packed world normal in [0, 1], A = slopeAmount (1.0 - normal.y)
	gl_FragColor = vec4(normal * 0.5 + 0.5, 1.0 - normal.y);
}
