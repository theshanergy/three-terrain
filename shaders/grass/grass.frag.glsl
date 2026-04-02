// Instanced grass blade fragment shader.
// Adapted from terra (MIT, Mike Linkovich 2017).
// Applies blade texture, distance-based alpha fade, and exponential fog.

precision highp float;

uniform sampler2D map;
uniform vec3 fogColor;
uniform float fogDensity;
uniform float grassFogFar;

varying vec4 vColor;
varying vec2 vUv;

void main() {
	vec4 color = vColor * texture2D(map, vUv);

	// Discard cutout pixels so they don't write to the depth buffer
	if (color.a < 0.15) discard;

	float depth = gl_FragCoord.z / gl_FragCoord.w;

	// Multiply texture alpha by distance fade to preserve soft blade edges
	color.a *= 1.0 - smoothstep(grassFogFar * 0.45, grassFogFar * 0.65, depth);

	// Don't write depth for fully faded blades
	if (color.a < 0.01) discard;

	// Exponential-squared fog matching scene FogExp2
	float fogFactor = 1.0 - exp(-fogDensity * fogDensity * depth * depth);
	color.rgb = mix(color.rgb, fogColor, clamp(fogFactor, 0.0, 1.0));

	gl_FragColor = color;
}
