attribute vec4 aFlight; // shoulder, wrist, tail fan, visibility
varying vec2 vUv;
varying vec2 vWing;
varying vec3 vNormal;
varying vec3 vWorld;
varying vec4 vTint;

void hinge(inout vec3 p, inout vec3 n, vec2 pivot, float angle) {
	float c = cos(angle), s = sin(angle);
	mat2 turn = mat2(c, s, -s, c);
	p.xy = pivot + turn * (p.xy - pivot);
	n.xy = turn * n.xy;
}

void main() {
	vec3 p = position;
	vec3 n = normal;
	float span = abs(p.x);
	// Fold the hand wing first. Blend across joints so secondary feathers
	// follow the forearm without pulling the breast apart.
	float side = sign(p.x);
	// Positive tip flex while soaring. The hand straightens on recovery.
	p.y += 0.014 * smoothstep(0.35, 0.5, span) * (1.0 - smoothstep(0.14, 0.74, aFlight.x));
	hinge(p, n, vec2(side * 0.208, 0.020), side * aFlight.y * smoothstep(0.178, 0.271, span));
	hinge(p, n, vec2(side * 0.058, 0.015), side * aFlight.x * smoothstep(0.055, 0.104, span));
	float tail = 1.0 - smoothstep(-0.31, -0.17, position.z);
	p.x *= mix(1.0, aFlight.z, tail);
	p.y += 0.045 * tail * (aFlight.z - 1.0);

	vUv = uv;
	vWing = position.xz;
	vTint = vec4(instanceColor, aFlight.w);
	vNormal = mat3(instanceMatrix) * n;
	vWorld = (instanceMatrix * vec4(p, 1.0)).xyz;
	gl_Position = projectionMatrix * (viewMatrix * vec4(vWorld, 1.0));
}
