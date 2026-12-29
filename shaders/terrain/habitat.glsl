// Shared by the surface and the ground-cover field. Layer sliders and the
// snowline affect actual plants as well as the material beneath them.
const mat2 MACRO_ROT = mat2(0.79863551, 0.60181502, -0.60181502, 0.79863551);

float rangeMask(vec3 rule, float value, float noise) {
	float d = rule.y - rule.x;
	float v = value + noise * rule.z;
	if (abs(d) < 1e-6) return step(rule.x, v);
	return smoothstep(0.0, 1.0, (v - rule.x) / d);
}

// Two fracture systems in metres. Long vertical seams collect snow and
// runoff. Cross joints interrupt the gullies on ledges.
void fractures(sampler2D detail, vec2 xz, float y, vec4 region, vec4 meso, vec4 local,
	out vec4 cracks, out vec4 ledge) {
	float strike = dot(xz, vec2(0.74, -0.67)) + 0.095 * y;
	float crossStrike = dot(xz, vec2(0.66, 0.75));
	vec2 fissureUv = vec2(strike, y + 0.27 * crossStrike) * vec2(0.0047, 0.00089);
	fissureUv += 0.118 * region.ag + 0.041 * meso.ga + 0.014 * local.ag;
	cracks = texture2D(detail, fissureUv);
	vec2 ledgeUv = vec2(crossStrike - 0.18 * y, y - 0.32 * strike) * vec2(0.00168, 0.00391);
	ledgeUv += vec2(0.082, 0.021) * cracks.ga + vec2(0.035, 0.018) * meso.ag;
	ledge = texture2D(detail, ledgeUv);
}

// Effective elevation and slope for the snow layer and the plant mask.
vec2 snowSite(float h, vec3 N, float erosion, vec4 region, vec4 meso, vec4 local, vec4 cracks, vec4 ledge) {
	float lifted = h + 0.012 * (local.r + meso.b) - 0.018 * N.z - 0.010 * (erosion - 0.50) + 0.008 * region.g;
	float catchment = (0.5 - erosion) * 0.59 + 0.41 * cracks.r + 0.25 * ledge.b;
	return vec2(lifted + catchment * 0.029 + 0.022 * local.b, 1.0 - N.y - 0.19 * catchment - 0.061 * local.r);
}

float coverSnow(float moisture, float slope) {
	return mix(0.38, 1.0, smoothstep(-0.26, -0.05, moisture)) * (1.0 - 0.14 * smoothstep(0.056, 0.25, slope));
}

// Fans of loose rock below the walls run farther down eroded channels
// and thin into turf in the sheltered pockets.
float rockfall(float elevation, float slope, float erosion, float dry, float forest,
	vec4 region, vec4 meso, vec4 local, float runnel) {
	float toe = smoothstep(136.0, 436.0, elevation + 51.0 * region.r) * (1.0 - dry) * (1.0 - forest);
	return toe * smoothstep(0.009, 0.106, slope + 0.094 * meso.a
		+ 0.044 * local.r + 0.081 * (0.68 - runnel) + 0.10 * (0.5 - erosion));
}

float incisions(vec4 cracks, vec4 meso, vec4 ledge) {
	return smoothstep(-0.41, 0.31, cracks.r + 0.54 * meso.a + 0.46 * ledge.g);
}

float swardDryness(float moisture, float canopy, float swardPatch, vec4 local, vec4 meso) {
	float rainShadow = 1.0 - smoothstep(-0.20, 0.21, moisture + meso.g * 0.089);
	float exposure = 0.63 * meso.g + 0.42 * local.r + 0.41 * (swardPatch - 0.5);
	return clamp(0.19 + 0.70 * rainShadow + 0.66 * exposure - 0.20 * canopy, 0.0, 1.0);
}
