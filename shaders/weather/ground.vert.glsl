attribute vec4 aLanding;
attribute vec4 aDropStyle;
attribute vec2 aGroundSlope;
uniform vec2 uOrigin;
uniform float uRadius;
uniform float uDropTime;
uniform float uWetRoad;
varying float vAge;
varying float vPool;
%%STREAK%%

void main() {
	float age = uDropTime - aLanding.w;
	float seed = aDropStyle.z;
	float pool = aDropStyle.w * smoothstep(0.05, 0.5, uWetRoad);
	float life = mix(0.092, 0.44, pool);
	vec3 local = aLanding.xyz - vec3(uOrigin.x, cameraPosition.y, uOrigin.y);
	float rangeFade = 1.0 - smoothstep(0.68 * uRadius, uRadius, length(local.xz));
	vAge = age;
	vShape = position.xy;
	vPool = pool;
	vOpacity = 0.0;
	if (age < -FALL_TIME || age > life || rangeFade <= 0.0) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	if (age < 0.0) {
		vec3 velocity = vec3(aDropStyle.x, -mix(4.8, 9.1, seed), aDropStyle.y);
		float birth = smoothstep(-FALL_TIME, -FALL_TIME + 0.11, age);
		streak(local + velocity * age, velocity, seed, birth * rangeFade * (0.80 - 0.17 * canopyAt(local)));
	} else {
		float phase = age / life;
		float radius = mix(0.014, mix(0.037, 0.123, pool), phase) * (0.76 + 0.34 * seed);
		vec2 offset = vShape * radius;
		local += vec3(offset.x, 0.014 + dot(offset, aGroundSlope), offset.y);
		vOpacity = uExposure * (1.0 - phase) * rangeFade * mix(0.12, 0.39, pool);
		gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * local, 1.0);
	}
}
