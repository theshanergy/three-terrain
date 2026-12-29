// GPU-driven instanced water fragment shader.
// Beer-Lambert depth absorption, Schlick Fresnel, planar+sky reflections, wave-crest SSS,
// sun/moon glitter trail, surf foam, cloud shadows, and ORE analytic 3-layer aerial perspective.

uniform sampler2D uHeightmapAtlas;
uniform sampler2D uMeadowNoise;
uniform float uTerrainHeightScale;
uniform float uMirrorLevel;

uniform sampler2D mirrorSampler;
uniform sampler2D normalSampler;
uniform float time;
uniform sampler2D uSurfaceAtlas;
uniform mat4 textureMatrix;
uniform vec2 uWind;
uniform float uWindSpeed;
uniform float uRain;
uniform vec3 sunColor;
uniform vec3 sunDirection;
uniform vec3 eye;
uniform vec3 waterColor;
uniform vec3 skyColor;
uniform vec3 skyHorizonColor;
uniform vec3 uNightSky;
uniform float uHazeDensity;
uniform float maxVisibleDepth;
uniform float edgeFadeDistance;
uniform float uMirrorValid;
uniform float uMirrorRange;

varying vec4 vMirrorCoord;
varying vec2 vWorldXZ;
varying vec2 vAtlasUv;
varying vec3 vWaterWorldPosition;
varying vec4 vSwell;
varying float vShadow;
flat varying vec2 vWater;
flat varying vec4 vBasin;

%%ATLAS%%
%%AERIAL_PERSPECTIVE%%
%%CLOUD_SHADOW%%

vec3 sampleSkyFallback(vec3 dir, vec3 sunDir) {
	float elev = clamp(dir.y, 0.0, 1.0);
	vec3 sky = mix(skyHorizonColor, skyColor, pow(elev, 0.45));
	sky += uNightSky * mix(1.45, 0.8, elev);
	float mu = max(dot(dir, sunDir), 0.0);
	sky += sunColor * (pow(mu, 8.0) * 0.25 + pow(mu, 64.0) * 0.55);
	return max(sky, vec3(0.0));
}

// Resolve short capillary waves across the wind and longer ripples along
// the wind. The normal map filters away detail below the pixel footprint.
vec2 ripple(vec2 xz, float distanceToEye, float roughness) {
	if (distanceToEye > 11000.0) return vec2(0.0);
	mat2 axes = mat2(uWind, vec2(-uWind.y, uWind.x));
	vec2 p = xz * axes;
	vec2 rolling = texture2D(normalSampler, p / vec2(198.0, 262.0) - time * vec2(0.010, 0.002)).rg - 0.5;
	vec2 n = 0.47 * rolling;
	if (distanceToEye < 2300.0) {
		vec2 crossWave = texture2D(normalSampler, p.yx / vec2(68.0, 43.0) + time * vec2(0.009, -0.023)).gr - 0.5;
		n += crossWave * 0.79 * (1.0 - smoothstep(620.0, 2300.0, distanceToEye));
		if (distanceToEye < 380.0) {
			vec2 capillary = texture2D(normalSampler, p / vec2(8.7, 13.2) - time * vec2(0.042, 0.026)).rg - 0.5;
			n += capillary * (0.63 + 0.8 * uRain) * (1.0 - smoothstep(98.0, 380.0, distanceToEye));
		}
	}
	float gust = texture2D(uMeadowNoise, p / vec2(406.0, 135.0) - vec2(0.003 * time, 0.0)).r;
	return axes * (vec2(1.0, 0.77) * n) * (0.22 + gust * 1.49) * roughness *
		(1.0 - smoothstep(2800.0, 11000.0, distanceToEye));
}

vec3 reflection(vec3 ray, vec3 view, float distanceToEye, vec3 sunDir, float shoreDistance) {
	vec3 sky = sampleSkyFallback(ray, sunDir);
	if (uMirrorValid <= 0.0 || abs(vWater.x - uMirrorLevel) > 0.01 ||
		distanceToEye >= uMirrorRange || vMirrorCoord.w <= 0.1) return sky;

	// Offset in the mirror's projection, including its overscan. Use the
	// difference of ray directions to retain near-field parallax.
	vec2 uv = vMirrorCoord.xy / vMirrorCoord.w;
	vec3 flatRay = vec3(-view.x, view.y, -view.z);
	// A downward ray would look under the clip plane, where only the
	// cleared sky exists. Allow less deflection against a nearby bank.
	vec3 deviation = (ray - flatRay) * smoothstep(0.0, max(1.8, 0.056 * distanceToEye), shoreDistance);
	deviation.y = max(deviation.y, -view.y * (shoreDistance / (distanceToEye + shoreDistance)));
	vec4 bend = textureMatrix * vec4(deviation, 0.0);
	vec2 shift = (bend.xy - uv * bend.w) * mix(0.67, 0.38, smoothstep(60.0, 860.0, distanceToEye));
	vec2 sampleUV = clamp(uv + clamp(shift, vec2(-0.06), vec2(0.06)), vec2(0.001), vec2(0.999));
	vec3 mirror = texture2D(mirrorSampler, sampleUV).rgb;
	float fade = 1.0 - smoothstep(0.58 * uMirrorRange, uMirrorRange, distanceToEye);
	return mix(sky, mirror, uMirrorValid * fade);
}

// Dissolving spindrift collects in the hollows of a breaking wave. Distance
// to the shoreline depends on the bed slope, not a single depth contour.
float whitewater(vec2 xz, float depth, float grade, float wind, float distanceToEye) {
	float strength = smoothstep(0.20, 0.88, vSwell.w) * (0.42 + 0.58 * wind);
	if (strength < 0.02 || distanceToEye > 920.0 || depth > 3.2) return 0.0;
	float metres = depth / max(0.065, grade);
	float surge = texture2D(uMeadowNoise, xz / 33.0 - uWind * (0.023 * time)).r;
	float swash = sin(0.81 * dot(xz, uWind) + 4.9 * surge - 1.75 * time);
	float reach = (0.64 + 3.7 * strength) * (0.68 + surge + 0.42 * swash);
	float breaker = (1.0 - smoothstep(0.07, reach, metres)) * (1.0 - smoothstep(0.38, 3.2, depth));
	vec2 foamUv = xz - (time * 0.17 + surge * 0.29) * uWind;
	float froth = texture2D(uMeadowNoise, foamUv / 6.4).r;
	float lace = texture2D(uMeadowNoise, foamUv.yx / 1.17 - time * vec2(-0.04, 0.013)).r;
	float streak = smoothstep(0.69, 0.99, 0.91 * froth + 0.46 * lace + 0.32 * breaker);
	return strength * streak * sqrt(breaker) * (1.0 - smoothstep(200.0, 920.0, distanceToEye));
}

void main() {
	float mineralLoad = vWater.y;
	float extent = 1.0;
	if (mineralLoad > 0.0) {
		vec2 bank = min(vWorldXZ - vBasin.xy, vBasin.zw - vWorldXZ);
		extent = smoothstep(0.0, 2.0, min(bank.x, bank.y));
		if (extent == 0.0) discard;
	}
	float terrainH = readAtlas(uHeightmapAtlas).r * uTerrainHeightScale;
	float depth = max(0.0, vWater.x - terrainH);
	if (depth <= 0.0) discard;
	vec4 bed = readAtlas(uSurfaceAtlas);
	float r2 = dot(bed.rg, bed.rg);
	float grade = 2.0 * sqrt(r2) / max(1.0 - r2, 0.05);

	vec3 toEye = eye - vWaterWorldPosition;
	float dist = max(length(toEye), 0.001);
	if (mineralLoad > 0.0) extent *= lakeRange(dist);
	vec3 view = toEye / dist;
	float wind = smoothstep(0.0, 9.0, uWindSpeed);
	float roughness = (0.17 + wind * 0.69 + uRain * 0.28) * (0.64 + 0.79 * vSwell.w);
	vec2 slope = ripple(vWorldXZ, dist, roughness) * mix(0.45, 1.0, smoothstep(0.0, 1.5, depth)) - vSwell.xy;
	vec3 N = normalize(vec3(slope.x, 1.0, slope.y));
	vec3 L = normalize(sunDirection);
	float shade = dist < 18000.0 ? cloudShadow(vWaterWorldPosition, uApSunDir, uMeadowNoise) * vShadow : 1.0;
	vec3 ray = reflect(-view, N);
	vec3 reflected = reflection(ray, view, dist, L, depth / max(0.052, grade));
	float NoV = clamp(dot(view, N), 0.0, 1.0);
	float fresnel = 0.0204 + (0.96 - 0.21 * roughness) * pow(1.0 - NoV, 5.0);

	// Estimate the path through the water after refraction. Fine suspended
	// sediment scatters green in the lee and pale blue over rock and sand.
	float path = depth * inversesqrt(0.44 + 0.56 * NoV * NoV);
	float optical = path / max(maxVisibleDepth, 1.0);
	if (mineralLoad > 0.0) optical *= mix(0.65, 2.9, mineralLoad);
	vec3 transmittance = exp(-optical * vec3(6.2, 2.1, 1.6));
	float mineral = clamp(0.12 + 0.50 * vSwell.w + 0.45 * bed.a + 0.22 * smoothstep(0.16, 0.64, grade), 0.0, 1.0);
	vec3 suspended = mix(vec3(0.050, 0.121, 0.097), vec3(0.038, 0.181, 0.187), mineral);
	vec3 deep = waterColor * vec3(0.77, 1.11, 1.07);
	if (mineralLoad > 0.0) {
		suspended = mix(vec3(0.045, 0.117, 0.074), vec3(0.098, 0.285, 0.263), mineralLoad);
		deep = mix(vec3(0.007, 0.041, 0.042), vec3(0.021, 0.128, 0.157), mineralLoad);
	}
	vec3 scatter = mix(deep, suspended, transmittance);
	vec3 direct = sunColor * shade;
	vec3 ambient = skyColor * 0.35 + skyHorizonColor * 0.085 + uNightSky * 0.85;
	vec3 radiance = ambient + direct * (0.105 + 0.92 * max(0.0, dot(N, L)));
	float backlit = pow(max(0.0, dot(-view, L)), 4.0);
	scatter += vec3(0.021, 0.17, 0.15) * backlit * smoothstep(0.02, 0.59, vSwell.z);
	vec3 body = scatter * radiance;

	vec3 H = normalize(view + L);
	float NoH = clamp(dot(N, H), 0.0, 1.0);
	float sparkle = pow(NoH, mix(3800.0, 450.0, min(1.0, roughness))) * 12.5;
	float glitter = pow(NoH, 136.0) * (0.055 + 0.52 * roughness);
	vec3 glint = direct * (sparkle + glitter) * (0.24 + 0.76 * fresnel);
	float foam = mineralLoad > 0.0 ? 0.0 : whitewater(vWorldXZ, depth, grade, wind, dist);
	vec3 color = mix(body, reflected, fresnel) + glint;
	color = mix(color, (ambient + direct * max(0.0, L.y)) * vec3(0.72, 0.76, 0.77), foam);

	float edge = smoothstep(0.0, max(0.01, edgeFadeDistance), depth);
	// Near grazing angles the ray through the un-refracted bottom
	// diverges from the sample below these waves. Suppress the double
	// image, preserving a clear view down into sheltered shallows.
	float grazing = 1.0 - smoothstep(0.19, 0.50, view.y);
	float opacity = mix(1.0 - exp(-(10.0 + 24.0 * grazing) * optical), 1.0, fresnel);
	float glintCover = clamp(dot(glint, vec3(0.25, 0.68, 0.07)), 0.0, 1.0);
	float alpha = clamp(opacity + foam + glintCover, 0.0, 1.0) * edge;
	vec3 inscatter;
	vec3 transmission = aerialPerspective(vWaterWorldPosition, eye, uHazeDensity, inscatter);
	gl_FragColor = vec4(color * transmission + inscatter, alpha * extent);
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
