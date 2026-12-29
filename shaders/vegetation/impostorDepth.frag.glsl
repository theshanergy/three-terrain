// Lightweight 1-tap alpha-cutout shadow depth fragment shader for tree impostors.
// The renderer samples the attached native depth texture.

#define COLUMNS (%%COLUMNS%%)
#define ROWS (%%ROWS%%)

uniform sampler2D uTreeAlbedo;

varying vec2 vUv;
varying vec3 vAtlasCell;

void main() {
	vec2 uv = vec2((vAtlasCell.x + vUv.x) / COLUMNS, 1.0 - (vAtlasCell.y + 1.0 - vUv.y) / ROWS);
	if (textureLod(uTreeAlbedo, uv, 1.0).a * vAtlasCell.z < 0.24) discard;
	gl_FragColor = vec4(1.0);
}
