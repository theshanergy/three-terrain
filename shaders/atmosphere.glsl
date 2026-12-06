// Shared atmospheric sky and height-aware aerial perspective functions (linear HDR space).
// Used by sky, water, terrain, grass, and vegetation shaders for seamless horizon cohesion.

vec3 GetSkyColour(vec3 vRayDir, vec3 vSunDir, vec3 vSkyColor, vec3 vSkyHorizonColor, vec3 vSunColor) {
	float rawY = vRayDir.y;
	float elevation = clamp(rawY, 0.0, 1.0);
	float sunElev = clamp(vSunDir.y, 0.0, 1.0);
	float goldenFactor = 1.0 - smoothstep(0.08, 0.55, sunElev);

	// Crisp Rayleigh zenith-to-horizon gradient: brings rich alpine cerulean sky low into the frame
	float zenithBlend = pow(elevation, 0.36);
	vec3 sky = mix(vSkyHorizonColor, vSkyColor, zenithBlend);

	float sunDot = dot(vSunDir, vRayDir);
	float sunDotPos = max(0.0, sunDot);
	float antiSun = max(0.0, -sunDot);

	// Tight low-horizon golden Mie scattering apron concentrated toward the sun azimuth
	float lowHorizon = pow(1.0 - elevation, 5.2);
	float tightHorizon = pow(1.0 - elevation, 12.0);
	float sunAzimuthWarmth = pow(sunDotPos, 2.0);

	vec3 goldenHorizon = mix(vSkyHorizonColor, vSunColor * vec3(1.18, 0.86, 0.58), 0.62 * goldenFactor + 0.12);
	sky = mix(sky, goldenHorizon, lowHorizon * (0.14 + 0.68 * sunAzimuthWarmth));

	// Cool twilight periwinkle-cobalt deepening on the anti-solar horizon
	vec3 antiSolarBand = mix(vSkyHorizonColor, vSkyColor * vec3(0.84, 0.88, 1.12), 0.45);
	sky = mix(sky, antiSolarBand, lowHorizon * antiSun * 0.32 * goldenFactor);

	// Dual-lobe Mie solar aureole (luminous warm glow around sun without muddying entire sky)
	float broadGlow = pow(sunDotPos, 7.0) * (0.36 + 0.36 * goldenFactor);
	float tightGlow = pow(sunDotPos, 48.0) * (0.75 + 0.55 * goldenFactor);
	sky += vSunColor * (broadGlow * (1.0 - elevation * 0.55) + tightGlow);

	// Crisp atmospheric horizon scattering veil matching distant fog
	vec3 horizonVeil = mix(vSkyHorizonColor, goldenHorizon, 0.55 * sunAzimuthWarmth);
	sky = mix(sky, horizonVeil, tightHorizon * 0.48);

	// Smoothly darken below-horizon directions (for grazing water reflections)
	if (rawY < 0.0) {
		float below = clamp(-rawY * 4.0, 0.0, 1.0);
		sky = mix(sky, vSkyHorizonColor * 0.42, below);
	}

	return max(sky, vec3(0.0));
}

// Unified height-aware aerial perspective with crisp Rayleigh distance haze,
// delicate valley mist, and warm golden Mie forward-inscattering toward the sun.
vec3 ApplyAerialPerspective(
	vec3 color,
	vec3 worldPos,
	vec3 camPos,
	float dist,
	float waterLevel,
	float fogDensity,
	vec3 skyZenith,
	vec3 skyHorizon,
	vec3 sunDir,
	vec3 sunColor
) {
	vec3 viewDir = normalize(worldPos - camPos);
	float sunDot = max(dot(viewDir, sunDir), 0.0);
	float sunElev = clamp(sunDir.y, 0.0, 1.0);
	float goldenFactor = 1.0 - smoothstep(0.08, 0.55, sunElev);

	// Crisp midground clarity with painterly layered haze across distant mountain ranges
	float scaledDist = dist * fogDensity;
	float distFog = 1.0 - exp(-pow(scaledDist * 0.94, 1.80));

	// Delicate low-altitude coastal / valley mist pooling gently above waterLevel
	float hFrag = max(worldPos.y - waterLevel, 0.0);
	float hCam = max(camPos.y - waterLevel, 0.0);
	float hAvg = mix(hFrag, hCam, 0.28);
	float heightDecay = exp(-hAvg * 0.0052);
	float valleyMist = (1.0 - exp(-scaledDist * 1.45)) * heightDecay * (0.16 + 0.08 * goldenFactor);

	float totalFog = clamp(1.0 - (1.0 - distFog) * (1.0 - valleyMist), 0.0, 1.0);

	// Cool crystalline sky-blue Rayleigh haze away from sun, shifting to warm golden Mie glow toward sun
	vec3 coolHaze = mix(skyHorizon, skyZenith * 1.32, 0.24);
	vec3 baseHaze = mix(skyHorizon, coolHaze, smoothstep(0.0, 0.72, distFog));
	float mieBroad = pow(sunDot, 5.0) * (0.28 + 0.36 * goldenFactor);
	float mieTight = pow(sunDot, 24.0) * (0.22 + 0.24 * goldenFactor);
	vec3 scatterTint = mix(sunColor, sunColor * vec3(1.16, 0.88, 0.62), goldenFactor);
	vec3 aerialColor = baseHaze + scatterTint * (mieBroad + mieTight);

	// Subtle sunlit shimmer in coastal mist
	vec3 mistColor = mix(aerialColor, mix(skyHorizon, scatterTint, 0.26 * (0.25 + 0.75 * sunDot)), 0.30);
	vec3 finalFogColor = mix(aerialColor, mistColor, clamp(valleyMist * 1.5, 0.0, 1.0));

	return mix(color, finalFogColor, totalFog);
}
