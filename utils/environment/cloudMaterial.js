import { CLOUD_DETAIL_SLICE_OFFSET, CLOUD_NOISE_SIZE } from './cloudNoise'

export const CLOUD_UNIFORMS_GLSL = /* glsl */ `
uniform sampler2D uCloudNoise;
uniform highp sampler3D uCloudDetail;
uniform float uCloudCoverage;
uniform float uCloudBase;
uniform float uCloudTop;
uniform float uCloudScaleInv;
uniform float uCloudSigma;
uniform vec2 uCloudWind;
uniform float uCloudAloftTime;
uniform vec3 uCloudFrame;
uniform vec3 uCloudSunE;
uniform vec3 uCloudAmbient;
`

// Intersect the *near* slab in local metres. The world is planar and the
// extinction range is short. This avoids the far side of the planet on
// descending rays and cancellation when flying through the cloud base.
export const CLOUD_INTERVAL_GLSL = /* glsl */ `
vec2 cloudInterval(float dy) {
	float inv = 1.0 / (dy < 0.0 ? min(dy, -0.00001) : max(dy, 0.00001));
	vec2 t = (vec2(uCloudBase, uCloudTop) - uAtmCamAlt) * inv;
	return vec2(max(0.0, min(t.x, t.y)), min(46000.0, max(t.x, t.y)));
}
`

// The ray march and the light reaching the ground must sample the same
// banks. The shadow needs just the two coarse taps, without 3D erosion.
export const CLOUD_BANK_GLSL = /* glsl */ `
const mat2 CLOUD_ROT = mat2(0.795, -0.606, 0.606, 0.795);
const vec2 CLOUD_SHEAR = vec2(0.019, 0.006);
vec2 cloudBank(sampler2D cloudMap, vec2 advected, float h, float coverage) {
	vec4 bank = texture2D(cloudMap, advected * 0.49);
	vec4 cell = texture2D(cloudMap, CLOUD_ROT * advected * 1.25 + 0.47);
	float body = 0.45 * bank.r + 0.55 * cell.r + (bank.b - 0.5) * 0.21;
	float field = body - 0.688 + (coverage - 0.42) * 0.51;
	float base = h - 0.03 + (cell.b - 0.5) * 0.12;
	field -= h * h * (0.224 + 0.25 * (cell.b - 0.5));
	return vec2(field, base);
}
`

export const CLOUD_GLSL = /* glsl */ `
${CLOUD_INTERVAL_GLSL}
${CLOUD_BANK_GLSL}
float hgPhase(float mu, float g) {
	return 0.0795775 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5);
}

const vec2 SLICE_OFFSET = vec2(${CLOUD_DETAIL_SLICE_OFFSET.map(v => v.toFixed(1)).join(', ')}) / ${CLOUD_NOISE_SIZE.toFixed(1)};

// The adjacent vertical slices occupy G and A of the same texel.
float cloudEddies(vec2 uv, float height) {
	vec2 pair = texture2D(uCloudNoise, uv + floor(height) * SLICE_OFFSET).ga;
	return mix(pair.x, pair.y, smoothstep(0.0, 1.0, fract(height))) - 0.567;
}

// Broad bands of convection with individual wind-sheared turrets. A common
// lifting condensation level flattens the base while the crowns vary in
// height. Keep the expensive erosion out of the empty air and light probes.
float cloudDensity(vec2 uv, float h, float detail) {
	if (h <= 0.0 || h >= 1.0) return 0.0;
	vec2 advected = uv - CLOUD_SHEAR * h;
	vec2 profile = cloudBank(uCloudNoise, advected, h, uCloudCoverage);
	float field = profile.x;
	float base = profile.y;
	if (field < -0.102) return 0.0;
	if (detail > 0.0) {
		vec2 folded = CLOUD_ROT * advected;
		float billow = texture(uCloudDetail, vec3(advected * 2.8, h * 0.65)).r - 0.475;
		float edge = texture(uCloudDetail, vec3(folded * 8.2 + 0.37, h * 1.56)).r - 0.475;
		float grain = cloudEddies(advected * 18.1 + 0.71, h * 29.0);
		field += (billow * 0.18 + edge * 0.108 + grain * 0.072) * detail;
		base += (0.095 * billow + 0.048 * edge) * detail;
	}
	return smoothstep(0.0, 0.036, base) * (1.0 - smoothstep(0.81, 1.0, h)) * smoothstep(0.0, 0.029, field);
}

float cloudLight(vec2 uv, float h, vec3 sunDir, float density) {
	vec2 dx = sunDir.xz * uCloudScaleInv;
	float dy = sunDir.y / (uCloudTop - uCloudBase);
	float tau = density * 23.0;
	tau += cloudDensity(uv + dx * 115.0, h + dy * 115.0, 0.0) * 210.0;
	tau += cloudDensity(uv + dx * 430.0, h + dy * 430.0, 0.0) * 410.0;
	tau *= uCloudSigma;
	return exp(-tau) * 0.82 + exp(-tau * 0.21) * 0.30;
}

// A thin ice layer, stretched and folded along the upper wind. Evaluate
// once per ray. It travels independently of the lower convective layer.
vec4 cirrus(vec3 dir, float mu) {
	float dh = 8600.0 - uAtmCamAlt;
	float t = dh / (abs(dir.y) < 0.0001 ? 0.0001 : dir.y);
	if (t <= 0.0 || t >= 74000.0) return vec4(0.0);
	vec2 uv = (uCloudFrame.xy + dir.xz * t - uCloudWind * uCloudAloftTime * 1.46) * uCloudScaleInv;
	vec2 wind = normalize(uCloudWind);
	vec2 q = vec2(dot(wind, uv), dot(vec2(-wind.y, wind.x), uv));
	vec4 fold = texture2D(uCloudNoise, q * 0.34);
	q.y += 0.85 * fold.b + 0.24 * fold.r + 0.037 * fold.g;
	vec4 plume = texture2D(uCloudNoise, q * vec2(0.45, 1.27));
	vec4 filament = texture2D(uCloudNoise, q * vec2(1.6, 8.7) + 0.35 * plume.ga);
	float streak = smoothstep(0.60, 0.79, 0.58 * plume.r + 0.42 * filament.r + 0.10 * (plume.b - 0.5));
	float alpha = streak * smoothstep(0.46, 0.67, fold.b) * 0.16;
	alpha *= smoothstep(320.0, 1800.0, abs(dh)) * (1.0 - smoothstep(27000.0, 74000.0, t));
	alpha *= smoothstep(0.0, 0.36, uCloudCoverage);
	vec3 radiance = uCloudSunE * (0.07 + hgPhase(mu, 0.62) * 0.47) + uCloudAmbient * 0.82;
	return vec4(radiance * alpha, alpha);
}

vec4 cumulus(vec3 dir, vec3 sunDir, float mu, float jitter) {
	vec2 limits = cloudInterval(dir.y);
	if (limits.y <= limits.x) return vec4(0.0);
	float span = uCloudTop - uCloudBase;
	vec2 origin = (uCloudFrame.xy - uCloudWind * uCloudAloftTime) * uCloudScaleInv;
	vec2 ray = dir.xz * (uCloudScaleInv * uCloudFrame.z);
	float phase = mix(hgPhase(mu, -0.22), hgPhase(mu, 0.61), 0.65);
	vec3 acc = vec3(0.0);
	float trans = 1.0;
	float distanceSum = 0.0;
	// An arithmetic progression keeps the first step short even on a
	// grazing ray inside a cloud. Changing its length with the view angle
	// would draw a horizontal band across the near field.
	float range = min(limits.y - limits.x, 19100.0);
	float steps = max(1.0, float(CLOUD_STEPS));
	float avg = range / steps;
	float first = mix(min(54.0, avg), avg, smoothstep(0.0, 3100.0, limits.x));
	float slope = 2.0 * (avg - first) / max(1.0, steps - 1.0);
	for (int i = 0; i < CLOUD_STEPS; i++) {
		if (trans < 0.02) break;
		float s = float(i);
		float dt = first + slope * s;
		float t = limits.x + s * (first + slope * (s - 1.0) * 0.5) + jitter * dt;
		vec2 uv = origin + ray * t;
		float h = (uAtmCamAlt - uCloudBase + dir.y * t) / span;
		float detail = 1.0 - smoothstep(8500.0, 23000.0, t);
		float dens = cloudDensity(uv, h, detail);
		if (dens <= 0.003) continue;
		float sun = cloudLight(uv, h, sunDir, dens);
		float powder = 1.0 - 0.64 * exp(-dens * 8.0);
		vec3 indirect = uCloudAmbient * mix(0.31, 1.32, h);
		float rim = 0.056 * smoothstep(0.1, 0.7, h);
		vec3 source = uCloudSunE * (sun * (phase + rim) * powder) + indirect;
		float weight = trans * (1.0 - exp(-dens * uCloudSigma * dt));
		acc += source * weight;
		distanceSum += t * weight;
		trans -= weight;
	}
	float distance = distanceSum / max(1.0 - trans, 0.001);
	float stormDeck = smoothstep(0.72, 1.0, uCloudCoverage);
	if (stormDeck > 0.0) {
		// Vary the skylight transmitted through a solid sheet with the
		// thickness of its parent bank, independent of the camera position.
		vec4 bank = texture2D(uCloudNoise, (origin + ray * distance) * 0.49);
		acc *= 1.0 - stormDeck * (0.82 * (bank.b - 0.5) + 0.33 * (bank.r - 0.65));
	}
	float fade = exp(-distance * mix(2.5e-5, 1.4e-5, stormDeck)) * (1.0 - smoothstep(24500.0, 46000.0, distance));
	return vec4(acc, 1.0 - trans) * fade;
}

// Offscreen mirror rays have no corresponding pixel in the previous
// camera frustum. Sample the same advected bank without a second march.
vec4 mirrorClouds(vec3 dir, float observerOffset, float mu) {
	if (dir.y <= 0.0 || uCloudCoverage <= 0.0) return vec4(0.0);
	float t = (mix(uCloudBase, uCloudTop, 0.24) + observerOffset - uAtmCamAlt) / dir.y;
	if (t <= 0.0 || t >= 46000.0) return vec4(0.0);
	vec2 uv = (uCloudFrame.xy + dir.xz * t - uCloudWind * uCloudAloftTime) * uCloudScaleInv;
	float density = cloudDensity(uv, 0.24, 0.0);
	float opacity = (1.0 - smoothstep(22500.0, 46000.0, t)) * exp(-t * 3.4e-5) * density;
	vec3 radiance = uCloudAmbient * 0.48 + uCloudSunE * (0.015 + 0.077 * hgPhase(mu, 0.61));
	return vec4(radiance * opacity, opacity);
}

vec4 renderClouds(vec3 dir, vec3 sunDir, float jitter) {
	if (uCloudCoverage <= 0.0) return vec4(0.0);
	float mu = dot(dir, sunDir);
	vec4 low = cumulus(dir, sunDir, mu, jitter);
	// An unbroken cloud sea continues beyond the march budget. From
	// altitude it obscures the dim, rain-soaked terrain at the horizon.
	float deck = smoothstep(0.68, 0.95, uCloudCoverage) * smoothstep(uCloudTop - 260.0, uCloudTop + 260.0, uAtmCamAlt);
	if (deck > 0.0) {
		// The visible shelf narrows as we descend. At the limb a longer
		// column of dry air cools the sunlit tops and scatters toward the sun.
		float reach = max(0.06, (uAtmCamAlt - uCloudTop) / 14000.0);
		float grazing = smoothstep(-reach, 0.055, dir.y);
		vec3 haze = vec3(0.62, 0.85, 1.19) * uCloudAmbient + uCloudSunE * (0.023 + 0.028 * hgPhase(mu, 0.72));
		vec3 tops = uCloudAmbient + uCloudSunE * 0.068;
		deck *= (1.0 - low.a) * (1.0 - smoothstep(-0.015, 0.11, dir.y));
		low += vec4(mix(tops, haze, grazing), 1.0) * deck;
	}
	vec4 high = cirrus(dir, mu);
	return uAtmCamAlt > 8600.0 ? high + (1.0 - high.a) * low : low + (1.0 - low.a) * high;
}
`
