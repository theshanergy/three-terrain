attribute vec4 aOrigin;
attribute vec4 aFootprint;
attribute vec2 aSlope;
varying vec2 vOffset;
varying float vOcclusion;

void main() {
	vOffset = position.xz;
	vOcclusion = aOrigin.w;
	vec2 delta = (aFootprint.xy * position.x + aFootprint.zw * position.z) * 0.87;
	vec3 relative = aOrigin.xyz - cameraPosition + vec3(delta.x, dot(aSlope, delta) + 0.014, delta.y);
	gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * relative, 1.0);
}
