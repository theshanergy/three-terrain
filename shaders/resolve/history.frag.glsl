// Reproject in homogeneous coordinates. The two view matrices are combined
// in JS double precision before upload, even when flying far from the origin.
uniform sampler2D uScene;
uniform sampler2D uDepth;
uniform sampler2D uPrevious;
uniform mat4 uReproject;
uniform vec2 uPixel;
uniform vec2 uClip;
uniform vec2 uCone;
uniform float uWeight;
varying vec2 vUv;

const vec3 LUMA = vec3(0.25, 0.50, 0.25);

// Accumulate in a reversible luminance-compressed space so a single sun
// sparkle doesn't leave a long trail across foliage or water.
vec3 compress(vec3 rgb) {
	return rgb / (1.0 + dot(rgb, LUMA));
}

vec3 at(vec2 offset) {
	return compress(max(texture2D(uScene, vUv + uPixel * offset).rgb, vec3(0.0)));
}

// Separable Catmull-Rom with the four small corner taps omitted.
// A bilinear center combines the positive weights on each axis.
vec4 sampleHistory(vec2 uv, vec2 delta) {
	if (dot(delta, delta) < 0.0004) return texture2D(uPrevious, vUv);
	vec2 texel = uv / uPixel - 0.5;
	vec2 f = fract(texel);
	vec2 start = (floor(texel) + 0.5) * uPixel;
	vec2 left = -0.5 * f * (1.0 - f) * (1.0 - f);
	vec2 right = -0.5 * f * f * (1.0 - f);
	vec2 center = 1.0 - left - right;
	vec2 frac = f * (0.5 + f * (2.0 - 1.5 * f));
	vec2 mid = start + uPixel * (frac / center);
	vec4 m = texture2D(uPrevious, mid);
	vec3 value = m.rgb * center.x * center.y;
	value += texture2D(uPrevious, vec2(start.x - uPixel.x, mid.y)).rgb * left.x * center.y;
	value += texture2D(uPrevious, vec2(start.x + 2.0 * uPixel.x, mid.y)).rgb * right.x * center.y;
	value += texture2D(uPrevious, vec2(mid.x, start.y - uPixel.y)).rgb * center.x * left.y;
	value += texture2D(uPrevious, vec2(mid.x, start.y + 2.0 * uPixel.y)).rgb * center.x * right.y;
	return vec4(value / (center.x + center.y - center.x * center.y), m.a);
}

// Estimate the solid angle closed by a pair of horizons. In reciprocal
// depth, opposite samples on the same sloped plane cancel exactly. Foliage,
// the underside of a log and the seams between stones break that symmetry.
float horizon(vec2 delta, float z, float depth, float radius) {
	vec2 offset = round(delta);
	vec2 uv = offset * uPixel;
	vec2 taps = vec2(texture2D(uDepth, vUv + uv).x, texture2D(uDepth, vUv - uv).x);
	vec2 h = (z - taps) * (depth / uClip.x);
	float span2 = dot(offset, offset) * (uCone.x * uCone.x);
	vec2 sine = h * inversesqrt(h * h + span2);
	vec2 fade = max(1.0 - abs(h) * (depth / radius), 0.0);
	return max(0.0, dot(sine, fade) - 0.055);
}

float contactShade(float z, float depth) {
	if (uCone.x == 0.0 || depth > 62.0) return 0.0;
	float noise = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
	float angle = 3.14159265 * (noise + uCone.y);
	vec2 a = vec2(cos(angle), sin(angle));
	vec2 b = vec2(-a.y, a.x);
	vec2 c = 0.707107 * (a + b);
	float reach = clamp(0.18 / (depth * uCone.x), 3.5, 20.0);
	float radius = min(0.92, 0.21 + depth * 0.031);
	float occlusion = horizon(a * 2.0, z, depth, radius) + horizon(b * 3.5, z, depth, radius)
		+ horizon(c * reach, z, depth, radius) + horizon((a - b) * (reach * 0.39), z, depth, radius);
	return min(0.43, 0.078 * occlusion) * (1.0 - smoothstep(18.0, 62.0, depth));
}

void main() {
	float z = texture2D(uDepth, vUv).x;
	float depth = uClip.x / (1.0 - z + z * uClip.y);
	vec4 prev = uReproject * vec4(vec3(vUv, z) * 2.0 - 1.0, 1.0);
	vec2 oldUv = prev.xy * (0.5 / max(prev.w, 1e-5)) + 0.5;
	vec2 delta = (oldUv - vUv) / uPixel;
	vec4 history = sampleHistory(oldUv, delta);
	vec3 current = at(vec2(0.0));
	float closeShade = contactShade(z, depth);

	// A small neighborhood is enough to reject exposed background at a
	// silhouette or a wind-blown leaf without erasing its subpixel coverage.
	vec3 n = at(vec2(0.0, 1.0));
	vec3 e = at(vec2(1.0, 0.0));
	vec3 s = at(vec2(0.0, -1.0));
	vec3 w = at(vec2(-1.0, 0.0));
	vec3 low = min(current, min(min(n, e), min(s, w)));
	vec3 high = max(current, max(max(n, e), max(s, w)));
	current *= 1.0 - closeShade;
	low *= max(0.54, 1.0 - closeShade - (depth < 62.0 && uCone.x > 0.0 ? 0.04 : 0.0));
	vec3 margin = (high - low) * 0.04 + 0.0004;
	vec3 bounded = clamp(history.rgb, low - margin, high + margin);

	float motion = smoothstep(1.0, 16.0, length(delta));
	float dz = abs(history.a - log2(1.0 + max(prev.w, 0.0) * depth));
	float disoccluded = smoothstep(0.06, 0.78, dz);
	float valid = float(prev.w > 0.0 && all(lessThan(abs(oldUv - 0.5), vec2(0.5))));
	float feedback = uWeight * valid * (1.0 - motion * 0.38) *
		(1.0 - disoccluded * mix(0.33, 0.93, motion));

	gl_FragColor = vec4(max(vec3(0.0), mix(current, bounded, feedback)), log2(1.0 + depth));
}
