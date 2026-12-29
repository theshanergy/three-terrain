// Shade occupies either the lower (adult) or upper (recruit) half of
// each atlas row. Use the main observer in the mirror and CSM passes too.
uniform vec3 uForestEye;

float leanFactor() {
	return fract(aTreeShape.w * 2.0);
}

// Both signed rotations face the same way. A negative turn marks
// coastal flagging and mirrors the growth shear in syncMeshes.
float treeLean() {
	return (leanFactor() - 0.5) * (aTreeShape.z < 0.0 ? %%COAST_LEAN%% : %%LEAN%%);
}

float recruitCoverage() {
	if (fract(aTreeShape.w) < 0.5) return 1.0;
	float d = distance(aTreeOrigin, uForestEye);
	float phase = fract(aTreeShape.z * 5.32) * 45.0;
	float coverage = 1.0 - smoothstep(245.0, 355.0, d - phase);
	// Once even a fully opaque texel fails the near colour cutout, retire
	// the whole stem from both passes, including the softer depth cutout.
	return coverage <= 0.24 ? 0.0 : coverage;
}
