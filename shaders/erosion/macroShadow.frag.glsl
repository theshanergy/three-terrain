// Macro terrain self-shadow pass — soft horizon-cone raymarch across a continuous
// camera-centered heightfield (16 km × 16 km, 256×256) so mountain ranges and ridges
// cast soft, seamless shadows across valleys and foothills with zero root-slot seams.

uniform sampler2D uMacroHeight;
uniform vec3 uSunDirection;
uniform float uHeightScale;
uniform float uWaterHeight;
uniform float uExtent;
uniform float uMapSize;

void main() {
	vec2 uv = gl_FragCoord.xy / uMapSize;

	// Skip raymarch when sun/moon is essentially below the horizon
	if (uSunDirection.y <= 0.02) {
		gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
		return;
	}

	vec2 horizDir = uSunDirection.xz;
	float horizLen = length(horizDir);
	if (horizLen <= 1e-4) {
		gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
		return;
	}

	vec2 dirXZ = horizDir / horizLen;
	float tanElev = uSunDirection.y / horizLen;
	vec2 uvPerMeter = dirXZ / uExtent;

	// Cast from the water surface in flooded basins, even if the bed is deep.
	float h0 = max(uWaterHeight, texture2D(uMacroHeight, uv).r) * uHeightScale;

	// Exponentially growing march from 72m out to ~4.9 km (26 taps, L1-cached)
	float visibility = 1.0;
	float dist = 72.0;
	for (int i = 0; i < 26; i++) {
		vec2 sampleUv = uv + uvPerMeter * dist;
		if (sampleUv.x <= 0.005 || sampleUv.x >= 0.995 || sampleUv.y <= 0.005 || sampleUv.y >= 0.995) {
			break;
		}

		float hSample = texture2D(uMacroHeight, sampleUv).r * uHeightScale;
		// Bias scales gently with distance to prevent self-shadow acne on gentle slopes
		float rayH = h0 + dist * tanElev + (5.0 + dist * 0.005);
		float excess = hSample - rayH;
		if (excess > 0.0) {
			// Soft penumbra cone (~0.042 rad) for natural atmospheric mountain shadows
			float penumbra = clamp(1.0 - excess / (dist * 0.042 + 14.0), 0.0, 1.0);
			visibility = min(visibility, penumbra);
			if (visibility <= 0.01) break;
		}

		dist *= 1.18;
	}

	// Feather smoothly to 1.0 near the outer border so the 16 km footprint never shows an edge
	vec2 edgeDist = min(uv, 1.0 - uv);
	float borderFade = smoothstep(0.02, 0.14, min(edgeDist.x, edgeDist.y));
	float finalVis = mix(1.0, visibility, borderFade);

	gl_FragColor = vec4(finalVis, finalVis, finalVis, 1.0);
}
