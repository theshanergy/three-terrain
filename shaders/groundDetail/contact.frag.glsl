varying vec2 vOffset;
varying float vOcclusion;
void main() {
	float softness = 1.0 - smoothstep(0.0, 1.0, dot(vOffset, vOffset));
	gl_FragColor = vec4(vec3(1.0 - vOcclusion * softness * softness), 1.0);
}
