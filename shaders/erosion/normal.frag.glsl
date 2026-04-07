// Derives surface normals from the heightmap via central differences and packs into [0,1].

uniform sampler2D uHeightmap;
uniform float uHeightScale;
uniform float uCoverageSize;
uniform vec2 iResolution;

void main() {
	vec2 uv = gl_FragCoord.xy / iResolution;
	float texelSize = 1.0 / iResolution.x;
	float worldStep = texelSize * uCoverageSize;

	float hL = texture2D(uHeightmap, uv + vec2(-texelSize, 0.0)).r * uHeightScale;
	float hR = texture2D(uHeightmap, uv + vec2( texelSize, 0.0)).r * uHeightScale;
	float hD = texture2D(uHeightmap, uv + vec2(0.0, -texelSize)).r * uHeightScale;
	float hU = texture2D(uHeightmap, uv + vec2(0.0,  texelSize)).r * uHeightScale;

	vec3 normal = normalize(vec3(
		-(hR - hL) / (2.0 * worldStep),
		1.0,
		-(hU - hD) / (2.0 * worldStep)
	));

	// Pack into [0, 1] range for texture storage
	gl_FragColor = vec4(normal * 0.5 + 0.5, 1.0);
}
