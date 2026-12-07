import { CLOUD_DETAIL_SLICE_OFFSET, CLOUD_NOISE_SIZE } from './cloudNoise'

/** Shared volumetric cumulus slab GLSL (exact port of offroadearth cloudMaterial.ts). */
export const CLOUD_UNIFORMS_GLSL = /* glsl */ `
uniform sampler2D uCloudNoise;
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

export const CLOUD_GLSL = /* glsl */ `
float hgPhase(float mu, float g) {
	return 0.0795775 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5);
}

float cloudDensity(vec3 p, float hf, float detailAmt, bool fineDetail) {
	vec2 uv = (p.xz * uCloudFrame.z + uCloudFrame.xy - uCloudWind * uCloudAloftTime) * uCloudScaleInv;
	vec2 uvR = mat2(0.795, -0.606, 0.606, 0.795) * uv;
	float shapeNoise = texture2D(uCloudNoise, uv).r * 0.65 + texture2D(uCloudNoise, uvR * 2.3).r * 0.35;
	float coverVar = texture2D(uCloudNoise, uv * 0.13).b;
	float cover = clamp(uCloudCoverage + (coverVar - 0.5) * 0.5, 0.0, 1.0);
	float shape = smoothstep(1.0 - cover, 1.0 - cover + 0.28, shapeNoise);

	float tallness = 0.25 + shape * 0.75;
	float prof = smoothstep(0.0, 0.08, hf) * (1.0 - smoothstep(tallness * 0.55, tallness, hf));

	float d = shape * prof;
	if (d <= 0.0) return 0.0;
	float detail = 0.567;
	if (fineDetail && detailAmt > 0.001) {
		float heightSlice = hf * 4.0;
		float sliceBlend = fract(heightSlice);
		sliceBlend = sliceBlend * sliceBlend * (3.0 - 2.0 * sliceBlend);
		vec2 sliceOffset = vec2(${CLOUD_DETAIL_SLICE_OFFSET.map((v) => v.toFixed(1)).join(', ')}) / ${CLOUD_NOISE_SIZE.toFixed(1)};
		vec2 slices = texture2D(uCloudNoise, uvR * 3.1 + vec2(0.37) + floor(heightSlice) * sliceOffset).ga;
		detail = mix(slices.x, slices.y, sliceBlend);
	}
	float erode = detail * detailAmt * 0.55 * (1.0 - d);
	return clamp((d - erode) / max(1.0 - erode, 1e-4), 0.0, 1.0);
}

float cloudLightTau(vec3 p, vec3 sunDir, float detailAmt) {
	float span = uCloudTop - uCloudBase;
	vec3 q1 = p + sunDir * 260.0;
	float h1 = clamp((length(q1) - ATM_RG - uCloudBase) / span, 0.0, 1.0);
	float acc = cloudDensity(q1, h1, detailAmt, false) * 320.0;
	vec3 q2 = p + sunDir * 640.0;
	float h2 = clamp((length(q2) - ATM_RG - uCloudBase) / span, 0.0, 1.0);
	acc += cloudDensity(q2, h2, detailAmt, false) * 480.0;
	return acc * uCloudSigma;
}

#if CLOUD_STEPS > 0

vec4 renderClouds(vec3 dir, vec3 sunDir, float jitter) {
	float horizonFade = smoothstep(0.0, 0.08, dir.y);
	if (horizonFade <= 0.001) return vec4(0.0);
	vec3 o = vec3(0.0, ATM_RG + max(uAtmCamAlt, 1.0), 0.0);
	float t0 = max(atmRaySphere(o, dir, ATM_RG + uCloudBase), 0.0);
	float t1 = atmRaySphere(o, dir, ATM_RG + uCloudTop);
	if (t1 <= t0) return vec4(0.0);
	float dt = min(t1 - t0, 22000.0) / float(CLOUD_STEPS);
	float mu = dot(dir, sunDir);
	float phase = mix(hgPhase(mu, -0.18), hgPhase(mu, 0.62), 0.72);

	vec3 acc = vec3(0.0);
	float trans = 1.0;
	for (int i = 0; i < CLOUD_STEPS; i++) {
		if (trans < 0.03) break;
		float t = t0 + (float(i) + jitter) * dt;
		vec3 p = o + dir * t;
		float hf = clamp((length(p) - ATM_RG - uCloudBase) / (uCloudTop - uCloudBase), 0.0, 1.0);
		float detailAmt = 1.0 - smoothstep(4000.0, 18000.0, t);
		float dens = cloudDensity(p, hf, detailAmt, true);
		if (dens <= 0.004) continue;
		float tau = cloudLightTau(p, sunDir, detailAmt);
		float lightT = max(exp(-tau), 0.3 * exp(-tau * 0.2));
		float powder = 1.0 - 0.75 * exp(-dens * 6.0);
		vec3 S = uCloudSunE * (lightT * phase * powder) + uCloudAmbient * mix(0.3, 1.0, hf);
		float aStep = 1.0 - exp(-dens * uCloudSigma * dt);
		acc += trans * S * aStep;
		trans *= 1.0 - aStep;
	}
	float alpha = (1.0 - trans) * horizonFade;
	float stormDeck = smoothstep(0.72, 1.0, uCloudCoverage);
	float distFade = exp(-t0 * mix(4.0e-5, 1.6e-5, stormDeck));
	return vec4(acc * distFade, alpha * distFade);
}

#else

vec4 renderClouds(vec3 dir, vec3 sunDir, float jitter) {
	float horizonFade = smoothstep(0.0, 0.08, dir.y);
	if (horizonFade <= 0.001) return vec4(0.0);
	vec3 o = vec3(0.0, ATM_RG + max(uAtmCamAlt, 1.0), 0.0);
	float t = atmRaySphere(o, dir, ATM_RG + mix(uCloudBase, uCloudTop, 0.35));
	if (t <= 0.0) return vec4(0.0);
	vec3 p = o + dir * t;
	float detailAmt = 1.0 - smoothstep(4000.0, 18000.0, t);
	float dens = cloudDensity(p, 0.3, detailAmt, true);
	if (dens <= 0.004) return vec4(0.0);
	float mu = dot(dir, sunDir);
	float phase = mix(hgPhase(mu, -0.18), hgPhase(mu, 0.62), 0.72);
	float tau = cloudLightTau(p, sunDir, detailAmt);
	float lightT = max(exp(-tau), 0.3 * exp(-tau * 0.2));
	float powder = 1.0 - 0.7 * exp(-dens * 9.0);
	vec3 S = uCloudSunE * (lightT * phase * powder) + uCloudAmbient * 0.75;
	float alpha = (1.0 - exp(-dens * uCloudSigma * 950.0)) * horizonFade;
	float distFade = exp(-t * 4.0e-5);
	return vec4(S * alpha * distFade, alpha * distFade);
}

#endif
`
