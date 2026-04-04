// Terrain tile vertex shader.
// Standard Y-up MVP transform with world-position passing for fragment blending.

varying vec3 vWorldPos;
varying vec2 vUv;

void main() {
	vec4 worldPos = modelMatrix * vec4(position, 1.0);
	vWorldPos = worldPos.xyz;
	vUv = uv;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
