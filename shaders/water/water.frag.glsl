// GPU-driven instanced water fragment shader.
// Features physically-inspired Beer-Lambert depth absorption, Schlick Fresnel (F0=0.02),
// artifact-free linear-decoded planar+sky reflections, wave-crest subsurface scattering,
// golden-hour sun glitter trail, organic multi-wave surf foam, and shared aerial perspective.

#include "../atmosphere.glsl"

uniform sampler2D uHeightmapAtlas;
uniform float uTerrainHeightScale;
uniform float uWaterLevel;

uniform sampler2D mirrorSampler;
uniform sampler2D normalSampler;
uniform float time;
uniform float size;
uniform float distortionScale;
uniform vec3 sunColor;
uniform vec3 sunDirection;
uniform vec3 eye;
uniform vec3 waterColor;
uniform vec3 skyColor;
uniform vec3 skyHorizonColor;
uniform float fogDensity;
uniform float maxVisibleDepth;
uniform float edgeFadeDistance;
uniform float uMirrorValid;

varying vec4 vMirrorCoord;
varying vec2 vWorldXZ;
varying vec2 vAtlasUv;
varying float vCameraDistance;
varying vec3 vWaterWorldPosition;
varying float vWaveCrest;

// Multi-octave animated wave normals (fine capillary ripples + rolling swell)
vec4 getWaterNormalNoise(vec2 uv) {
	vec2 uv0 = (uv / 88.0) + vec2(time * 0.042, time * 0.028);
	vec2 uv1 = (uv / 127.0) + vec2(-time * 0.035, time * 0.021);
	vec2 uv2 = (uv / vec2(430.0, 487.0)) + vec2(time * 0.011, -time * 0.009);
	vec2 uv3 = (uv / vec2(1480.0, 1340.0)) + vec2(-time * 0.005, time * 0.006);

	vec4 n0 = texture2D(normalSampler, uv0);
	vec4 n1 = texture2D(normalSampler, uv1);
	vec4 n2 = texture2D(normalSampler, uv2);
	vec4 n3 = texture2D(normalSampler, uv3);

	vec4 combined = n0 * 0.30 + n1 * 0.30 + n2 * 0.25 + n3 * 0.15;
	return combined * 2.0 - 1.0;
}

void main() {
	// Per-pixel shoreline depth from unified heightmap atlas
	float terrainH = texture2D(uHeightmapAtlas, vAtlasUv).r * uTerrainHeightScale;
	float pixelDepth = uWaterLevel - terrainH;
	if (pixelDepth <= 0.0) discard;

	vec4 noise = getWaterNormalNoise(vWorldXZ * size);

	// Distance-attenuated surface normal prevents horizon aliasing while keeping crisp close ripples
	float nearDetail = 1.0 - smoothstep(220.0, 2200.0, vCameraDistance) * 0.52;
	float shoreCalm = mix(0.48, 1.0, smoothstep(0.0, 8.0, pixelDepth));
	float normalStrength = 0.64 * nearDetail * shoreCalm;
	vec3 surfaceNormal = normalize(vec3(noise.x * normalStrength, 1.0, noise.y * normalStrength));

	vec3 worldToEye = eye - vWaterWorldPosition;
	float distanceToEye = max(length(worldToEye), 0.001);
	vec3 eyeDirection = worldToEye / distanceToEye;
	vec3 sunDir = normalize(sunDirection);

	// Analytical linear HDR sky reflection (seamless fallback + edge blend target)
	vec3 reflectionDir = reflect(-eyeDirection, surfaceNormal);
	reflectionDir.y = max(reflectionDir.y, 0.01);
	vec3 skyReflection = GetSkyColour(reflectionDir, sunDir, skyColor, skyHorizonColor, sunColor);

	// Planar reflection lookup with bounded, edge-damped wave distortion (zero border streaks or dark box!)
	vec3 finalReflection = skyReflection;
	if (uMirrorValid > 0.5 && vMirrorCoord.w > 0.1) {
		vec2 baseUV = vMirrorCoord.xy / vMirrorCoord.w;
		float inBounds = step(0.0, baseUV.x) * step(baseUV.x, 1.0) * step(0.0, baseUV.y) * step(baseUV.y, 1.0);
		if (inBounds > 0.5) {
			float edgeProximity = min(min(baseUV.x, 1.0 - baseUV.x), min(baseUV.y, 1.0 - baseUV.y));
			float edgeDamp = smoothstep(0.0, 0.08, edgeProximity);
			float distDamp = clamp(24.0 / (distanceToEye + 24.0), 0.12, 1.0);
			vec2 rawDistort = surfaceNormal.xz * distortionScale * 0.016 * distDamp * edgeDamp;
			vec2 safeDistort = clamp(rawDistort, vec2(-0.028), vec2(0.028));
			vec2 refUV = clamp(baseUV + safeDistort, vec2(0.002), vec2(0.998));

			// Offscreen WebGLRenderTarget stores linear values (colorspace_fragment is a no-op on linear RTs);
			// gently invert ACES highlight compression so mirror sky matches analytical HDR skyReflection seamlessly.
			vec3 rawSample = texture2D(mirrorSampler, refUV).rgb;
			vec3 reflectionLinear = rawSample / max(vec3(1.0) - rawSample * 0.24, vec3(0.25));

			float edgeFeather = smoothstep(0.0, 0.035, baseUV.x)
				* smoothstep(1.0, 0.965, baseUV.x)
				* smoothstep(0.0, 0.035, baseUV.y)
				* smoothstep(1.0, 0.965, baseUV.y);
			// Fade planar mirror gently into clean sky reflection at extreme horizon distance
			float distMirrorFade = 1.0 - smoothstep(2600.0, 7500.0, distanceToEye);
			float mirrorBlend = smoothstep(0.1, 0.5, vMirrorCoord.w) * edgeFeather * distMirrorFade;
			finalReflection = mix(skyReflection, reflectionLinear, mirrorBlend);
		}
	}

	// Physically-accurate Schlick Fresnel for water (F0 = 0.02)
	float cosTheta = clamp(dot(eyeDirection, surfaceNormal), 0.0, 1.0);
	float f0 = 0.02;
	float fresnel = f0 + (1.0 - f0) * pow(1.0 - cosTheta, 5.0);

	// Beer-Lambert depth optical absorption: crystal turquoise-jade shallows → deep sapphire-emerald ocean
	float opticalDepth = pixelDepth / max(maxVisibleDepth, 1.0);
	vec3 transmittance = exp(-opticalDepth * vec3(4.8, 1.65, 1.15));
	vec3 shallowTint = vec3(0.055, 0.28, 0.25) + waterColor * 1.35;
	vec3 deepTint = waterColor * vec3(0.65, 0.92, 1.18);
	vec3 waterBody = mix(deepTint, shallowTint, clamp(transmittance, 0.0, 1.0));

	// Directional diffuse illumination + sky fill inside water volume
	float sunNdotL = max(dot(surfaceNormal, sunDir), 0.0);
	vec3 volumeLight = sunColor * (0.45 + 0.85 * sunNdotL) + skyColor * 0.22;
	waterBody *= volumeLight;

	// Subsurface scattering through backlit wave crests (luminous emerald-turquoise glow toward sun)
	float backScatter = pow(max(dot(-eyeDirection, sunDir + surfaceNormal * 0.45), 0.0), 4.0);
	float crestFactor = smoothstep(0.25, 1.0, vWaveCrest) * smoothstep(2.0, 28.0, pixelDepth);
	vec3 sssColor = vec3(0.04, 0.34, 0.30) * sunColor * backScatter * (0.28 + 0.55 * crestFactor);
	waterBody += sssColor;

	// Dual-lobe golden-hour sun glitter path across wave facets
	vec3 halfVec = normalize(sunDir + eyeDirection);
	float ndoth = max(dot(surfaceNormal, halfVec), 0.0);
	float sparkleSpec = pow(ndoth, 520.0) * 6.5;
	float trailSpec = pow(ndoth, 68.0) * 0.42;
	float sheenSpec = pow(ndoth, 16.0) * 0.06;
	vec3 specular = sunColor * (sparkleSpec + trailSpec + sheenSpec) * (0.35 + 0.65 * fresnel);

	// Organic animated shoreline surf lines & subtle lace foam where waves kiss wet sand
	float surfPhase = pixelDepth * 1.45 - time * 1.55 + noise.x * 2.4;
	float surfBand = pow(sin(surfPhase) * 0.5 + 0.5, 4.0);
	float innerFoam = 1.0 - smoothstep(0.05, 1.6, pixelDepth);
	float outerSurf = (1.0 - smoothstep(0.4, 5.2, pixelDepth)) * smoothstep(0.55, 0.92, surfBand + noise.y * 0.32);
	float foamDistFade = 1.0 - smoothstep(140.0, 950.0, vCameraDistance);
	float foamMask = clamp((innerFoam * (0.55 + 0.45 * smoothstep(-0.2, 0.5, noise.x)) + outerSurf * 0.65) * foamDistFade, 0.0, 1.0);

	// Combine refracted water volume, Fresnel reflection, golden sun glitter, and shoreline surf
	vec3 color = mix(waterBody, finalReflection, clamp(fresnel * 0.96, 0.02, 0.96)) + specular;
	vec3 foamColor = mix(skyHorizonColor * 0.72, vec3(0.95, 0.96, 0.98) * (0.45 + 0.65 * sunColor), 0.75);
	color = mix(color, foamColor, foamMask * 0.62);

	// Smooth physical transparency in shallows (reveals golden underwater sandbed!)
	float depthAlpha = 1.0 - exp(-pixelDepth * 0.16);
	depthAlpha = mix(depthAlpha, 1.0, fresnel * 0.85);
	float edgeFade = smoothstep(0.0, max(edgeFadeDistance, 0.01) * (1.0 + smoothstep(100.0, 600.0, vCameraDistance) * 5.0), pixelDepth);
	float alpha = clamp(depthAlpha * edgeFade + foamMask * 0.45, 0.0, 1.0);

	// Unified height-aware aerial perspective matching terrain, sky, and forests
	color = ApplyAerialPerspective(
		color,
		vWaterWorldPosition,
		eye,
		vCameraDistance,
		uWaterLevel,
		fogDensity,
		skyColor,
		skyHorizonColor,
		sunDir,
		sunColor
	);

	gl_FragColor = vec4(color, alpha);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
