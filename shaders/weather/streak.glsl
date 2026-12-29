uniform vec3 uObserver;
uniform float uPixelAngle;
uniform float uRain;
uniform float uShelter;
uniform vec2 uCanopySlope;
uniform float uExposure;
varying vec2 vShape;
varying float vOpacity;

float canopyAt(vec3 local) {
	float cover = uShelter + dot(uCanopySlope, clamp(local.xz, -10.0, 10.0));
	return clamp(cover, 0.0, 1.0) * (1.0 - smoothstep(1.0, 16.0, local.y));
}

// Exposure follows the projected direction of motion. Subtracting the
// observer in 3D makes passing rain diverge from the vanishing point.
// Limit the angular shutter near the lens and during rapid flight.
void streak(vec3 local, vec3 velocity, float size, float transmission) {
	vec3 eye = mat3(viewMatrix) * local;
	float z = -eye.z;
	if (z < 0.65 || transmission < 0.015) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	vec3 motion = mat3(viewMatrix) * (velocity - uObserver);
	vec2 projected = motion.xy + eye.xy * (motion.z / z);
	float speed = max(length(projected), 0.001);
	vec2 across = vec2(-projected.y, projected.x) / speed;
	float shutter = mix(0.011, 0.022, size);
	float trail = min(speed * shutter, z * (0.013 + 0.021 * size));
	float pixel = z * uPixelAngle;
	float defocus = 1.0 - smoothstep(1.0, 4.5, z);
	float halfWidth = pixel * (1.12 + 1.0 * defocus) + mix(0.0005, 0.0017, size);
	float tail = 0.5 + 0.5 * position.y;
	eye.xy += position.x * across * halfWidth - (projected / speed) * trail * tail;
	// A filtered subpixel streak conserves coverage as its footprint
	// widens. Only larger nearby drops briefly catch the sky highlight.
	float coverage = (0.20 + 0.58 * size) * (1.0 - 0.66 * defocus)
		* (1.0 - 0.61 * smoothstep(5.0, 24.0, z));
	float radial = 1.0 - 0.72 * smoothstep(31.0, 160.0, speed);
	vOpacity = uExposure * transmission * coverage * radial * (0.44 + 0.56 * uRain)
		* smoothstep(0.65, 1.6, z) * smoothstep(0.0, 1.7 * pixel, trail);
	gl_Position = projectionMatrix * vec4(eye, 1.0);
}
