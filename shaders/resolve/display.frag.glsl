// Display transform once, after compositing translucent water and foliage in
// the same linear radiance space as opaque terrain and the sky.
uniform sampler2D uResolved;
uniform vec2 uPixel;
uniform sampler2D uCloudLayer;
uniform vec4 uCloudBounds;
uniform vec3 uCloudViewY;
varying vec2 vUv;

void main() {
	vec4 resolved = texture2D(uResolved, vUv);
	vec3 tone = resolved.rgb;
	// Offset the softening of repeated bilinear reprojection. Limit sharpening
	// in dark areas and across high-contrast silhouettes.
	vec3 neighbors = texture2D(uResolved, vUv + vec2(uPixel.x, 0.0)).rgb
		+ texture2D(uResolved, vUv - vec2(uPixel.x, 0.0)).rgb
		+ texture2D(uResolved, vUv + vec2(0.0, uPixel.y)).rgb
		+ texture2D(uResolved, vUv - vec2(0.0, uPixel.y)).rgb;
	vec3 limit = min(tone * 0.14, 0.026);
	tone += clamp((tone - neighbors * 0.25) * 0.36, -limit, limit);
	float luma = dot(tone, vec3(0.25, 0.50, 0.25));
	gl_FragColor = vec4(tone / max(0.002, 1.0 - luma), 1.0);

	// Only a camera inside or above the cloud deck needs to composite
	// the layer over terrain and water as well as sky. Reuse the depth
	// stored by the temporal pass to leave foreground silhouettes intact.
	if (uCloudBounds.x < 0.0) {
		float dy = dot(vec3(vUv * 2.0 - 1.0, 1.0), uCloudViewY);
		vec2 interval = uCloudBounds.xy / (dy < 0.0 ? min(dy, -0.00001) : max(dy, 0.00001));
		float start = max(0.0, min(interval.x, interval.y));
		float end = max(interval.x, interval.y);
		float depth = exp2(resolved.a) - 1.0;
		bool sky = resolved.a >= uCloudBounds.w;
		if (sky || (end > start && depth > start)) {
			float fade = sky ? 1.0 : smoothstep(start, start + min(460.0, (end - start) * 0.5), depth);
			vec4 layer = texture2D(uCloudLayer, (vUv - 0.5) * uCloudBounds.z + 0.5) * fade;
			gl_FragColor.rgb = gl_FragColor.rgb * (1.0 - layer.a) + layer.rgb;
		}
	}

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	// One quantization step of stable dither on the final image only.
	float dither = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
	gl_FragColor.rgb += (dither - 0.5) / 255.0;
}
