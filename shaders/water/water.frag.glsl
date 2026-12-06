// GPU-driven instanced water fragment shader.
// Computes per-pixel terrain depth from the unified Root Heightmap Atlas for
// razor-sharp coastlines, animated shoreline foam, Fresnel planar+sky reflections,
// sun specular sparkle, and sun-inscattered aerial perspective fog.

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

vec4 getNoise(vec2 uv) {
	vec2 uv0 = (uv / 103.0) + vec2(time / 17.0, time / 29.0);
	vec2 uv1 = uv / 107.0 - vec2(time / -19.0, time / 31.0);
	vec2 uv2 = uv / vec2(8907.0, 9803.0) + vec2(time / 101.0, time / 97.0);
	vec2 uv3 = uv / vec2(1091.0, 1027.0) - vec2(time / 109.0, time / -113.0);
	vec4 noise = texture2D(normalSampler, uv0)
		+ texture2D(normalSampler, uv1)
		+ texture2D(normalSampler, uv2)
		+ texture2D(normalSampler, uv3);
	return noise * 0.5 - 1.0;
}

void main() {
	// Per-pixel shoreline depth from heightmap atlas — eliminates coarse triangle coastlines
	float terrainH = texture2D(uHeightmapAtlas, vAtlasUv).r * uTerrainHeightScale;
	float pixelDepth = uWaterLevel - terrainH;
	if (pixelDepth <= 0.0) discard;

	vec4 noise = getNoise(vWorldXZ * size);
	// Dampen high-frequency normal chop at extreme distance to prevent horizon shimmering
	float normalDistFade = 1.0 - smoothstep(400.0, 4000.0, vCameraDistance) * 0.65;
	vec3 surfaceNormal = normalize(vec3(noise.x * 1.5 * normalDistFade, max(noise.z, 0.35), noise.y * 1.5 * normalDistFade));

	vec3 worldToEye = eye - vWaterWorldPosition;
	float distanceToEye = max(length(worldToEye), 0.001);
	vec3 eyeDirection = worldToEye / distanceToEye;
	vec3 sunDir = normalize(sunDirection);

	// Planar reflection lookup with wave distortion
	float mirrorW = max(vMirrorCoord.w, 0.001);
	vec2 baseReflectionUV = vMirrorCoord.xy / mirrorW;
	vec2 distortion = surfaceNormal.xz * (0.001 + 1.0 / distanceToEye) * distortionScale;
	vec2 reflectionUV = baseReflectionUV + distortion;
	bool validReflection = uMirrorValid > 0.5 &&
		reflectionUV.x > 0.0 && reflectionUV.x < 1.0 &&
		reflectionUV.y > 0.0 && reflectionUV.y < 1.0 &&
		vMirrorCoord.w > 0.1;

	vec3 reflectionDir = reflect(-eyeDirection, surfaceNormal);
	vec3 skyReflection = GetSkyColour(reflectionDir, sunDir, skyColor, skyHorizonColor, sunColor);

	vec3 finalReflection = skyReflection;
	if (validReflection) {
		vec3 reflectionSample = texture2D(mirrorSampler, reflectionUV).rgb;
		float edgeFeather = smoothstep(0.0, 0.04, reflectionUV.x)
			* smoothstep(1.0, 0.96, reflectionUV.x)
			* smoothstep(0.0, 0.04, reflectionUV.y)
			* smoothstep(1.0, 0.96, reflectionUV.y);
		float mirrorBlend = smoothstep(0.1, 0.5, vMirrorCoord.w) * edgeFeather;
		finalReflection = mix(skyReflection, reflectionSample, mirrorBlend);
	}

	// Fresnel reflectance
	float theta = max(dot(eyeDirection, surfaceNormal), 0.0);
	float rf0 = 0.22;
	float reflectance = rf0 + (1.0 - rf0) * pow(1.0 - theta, 5.0);

	// Beer-Lambert-inspired shallow-to-deep absorption and sun scatter
	float depthFactor = smoothstep(0.0, maxVisibleDepth, pixelDepth);
	vec3 shallowColor = waterColor * 2.8 + vec3(0.015, 0.045, 0.04);
	vec3 depthBlendedColor = mix(shallowColor, waterColor, depthFactor);
	float sunNdotL = max(dot(surfaceNormal, sunDir), 0.0);
	vec3 waterBody = depthBlendedColor * (0.55 + 0.65 * sunNdotL) * (0.4 + 0.6 * sunColor);

	// Crisp sun specular sparkle on wave crests
	vec3 halfVec = normalize(sunDir + eyeDirection);
	float spec = pow(max(dot(surfaceNormal, halfVec), 0.0), 220.0) * 2.4;
	float broadSpec = pow(max(dot(surfaceNormal, halfVec), 0.0), 24.0) * 0.12;
	vec3 specular = sunColor * (spec + broadSpec);

	// Subtle animated shoreline foam where water meets the beach
	float foamWave = sin(pixelDepth * 2.4 - time * 2.2 + noise.x * 3.5) * 0.5 + 0.5;
	float foamMask = (1.0 - smoothstep(0.1, 2.4, pixelDepth)) * smoothstep(0.45, 0.9, foamWave + noise.y * 0.35);
	foamMask *= 1.0 - smoothstep(150.0, 900.0, vCameraDistance);

	vec3 color = mix(waterBody, finalReflection, reflectance) + specular;
	color = mix(color, vec3(0.92, 0.96, 0.98) * (0.7 + 0.3 * sunColor), foamMask * 0.55);

	// Smooth shoreline edge alpha fade
	float edgeFade = smoothstep(0.0, max(edgeFadeDistance, 0.01), pixelDepth);
	float depthAlpha = mix(0.58, 1.0, depthFactor) * edgeFade;
	float distanceBasedSmoothing = smoothstep(100.0, 500.0, vCameraDistance);
	float smoothedEdgeFade = max(edgeFadeDistance, 0.01) * (1.0 + distanceBasedSmoothing * 6.0);
	depthAlpha *= smoothstep(0.0, smoothedEdgeFade, pixelDepth);
	depthAlpha = clamp(depthAlpha + foamMask * 0.35, 0.0, 1.0);

	// Sun-inscattered exponential-squared aerial perspective fog matching terrain & sky
	float depth = vCameraDistance;
	float fogFactor = 1.0 - exp(-fogDensity * fogDensity * depth * depth);
	vec3 viewDir = -eyeDirection;
	float sunScatter = pow(max(dot(viewDir, sunDir), 0.0), 6.0);
	vec3 aerialFogColor = skyHorizonColor + sunColor * sunScatter * 0.22;
	color = mix(color, aerialFogColor, clamp(fogFactor, 0.0, 1.0));

	gl_FragColor = vec4(color, depthAlpha);

	#include <tonemapping_fragment>
}
