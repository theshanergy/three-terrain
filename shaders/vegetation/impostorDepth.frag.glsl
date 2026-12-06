// Lightweight 1-tap alpha-cutout shadow depth fragment shader for tree impostors.
// Packs gl_FragCoord.z to RGBA so it works with both PCFSoftShadowMap and hardware PCF.

#include <packing>

#define COLUMNS (%%COLUMNS%%)
#define ROWS (%%ROWS%%)

uniform sampler2D uTreeAlbedo;

varying vec2 vUv;
varying vec2 vAtlasCell;

void main() {
	vec2 uv = vec2((vAtlasCell.x + vUv.x) / COLUMNS, 1.0 - (vAtlasCell.y + 1.0 - vUv.y) / ROWS);
	if (textureLod(uTreeAlbedo, uv, 1.0).a < 0.24) discard;
	gl_FragColor = packDepthToRGBA(gl_FragCoord.z);
}
