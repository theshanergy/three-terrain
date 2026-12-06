varying vec3 vDirection;

uniform float uTime;
uniform vec3 uSunDirection;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uSkyHorizonColor;

const float PI = 3.14159265359;

#include "./noise.glsl"
#include "./atmosphere.glsl"

// Henyey-Greenstein phase function for forward Mie scattering in clouds
float henyeyGreenstein(float cosTheta, float g) {
	float g2 = g * g;
	return (1.0 - g2) / (4.0 * PI * pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.001), 1.5));
}

// Intersect view ray with a curved atmospheric cloud shell (eliminates flat-plane horizon stretching)
vec2 projectToCloudShell(vec3 dir, float shellHeight) {
	const float earthR = 6371.0;
	float r = earthR + shellHeight;
	float b = earthR * max(dir.y, 0.005);
	float c = earthR * earthR - r * r;
	float t = -b + sqrt(max(b * b - c, 0.0));
	vec3 hit = dir * t;
	return hit.xz / (shellHeight * 11.5);
}

// Sculptural cumulus density tuned to noise.glsl fbm range (~[0.32, 0.68])
float cumulusDensity(vec2 uv, float t) {
	vec2 warp = vec2(
		fbm(vec3(uv * 0.45 + vec2(3.1, -1.7), t * 0.005)),
		fbm(vec3(uv * 0.45 + vec2(-5.4, 4.2), t * 0.005))
	) * 0.42;

	float base = fbm(vec3((uv + warp) * 0.85, t * 0.006)) * 0.5 + 0.5;
	float detail = fbm(vec3((uv + warp * 0.5) * 2.15 + vec2(11.3, 7.1), t * 0.010)) * 0.5 + 0.5;
	float wisp = fbm(vec3(uv * 4.2 - vec2(2.7, 8.4), t * 0.012)) * 0.5 + 0.5;
	float billow = base * 0.66 + detail * 0.24 + wisp * 0.10;
	return smoothstep(0.475, 0.645, billow);
}

// Mid-altitude sculptural cumulus banks with directional self-shadowing and golden silver linings
vec4 renderCumulusLayer(vec3 dir, vec3 sunDir) {
	if (dir.y < 0.012) return vec4(0.0);

	vec2 wind = vec2(uTime * 0.004, uTime * 0.0015);
	vec2 uv = projectToCloudShell(dir, 34.0) + wind;

	float d = cumulusDensity(uv, uTime);
	if (d < 0.004) return vec4(0.0);

	// 2-tap directional optical depth toward sun for unmistakable sunlit crests vs cool bellies
	vec2 sunStep = normalize(sunDir.xz + vec2(0.0001));
	float dSun1 = cumulusDensity(uv + sunStep * 0.10, uTime);
	float dSun2 = cumulusDensity(uv + sunStep * 0.26, uTime);
	float opticalDepth = dSun1 * 0.62 + dSun2 * 0.38;
	float litFactor = clamp(exp(-opticalDepth * 1.85) * 1.25, 0.0, 1.0);
	float powder = 1.0 - exp(-d * 3.8);

	float cosTheta = dot(dir, sunDir);
	float sunElev = clamp(sunDir.y, 0.0, 1.0);
	float goldenFactor = 1.0 - smoothstep(0.08, 0.55, sunElev);

	// Dual-lobe Mie scattering for warm glowing silver linings
	float mie = clamp(henyeyGreenstein(cosTheta, 0.72) * 1.25 + henyeyGreenstein(cosTheta, 0.28) * 0.45, 0.0, 2.4);

	// Cool alpine slate-periwinkle undersides vs luminous warm sunlit cream-gold tops
	vec3 shadowCol = mix(uSkyColor * 0.72, uSkyHorizonColor * 0.76, 0.48) * vec3(0.84, 0.90, 1.08);
	vec3 litCol = mix(vec3(1.04, 1.01, 0.97), uSunColor * vec3(1.24, 0.96, 0.74), 0.38 + 0.44 * goldenFactor);

	vec3 cloudCol = mix(shadowCol, litCol, smoothstep(0.18, 0.88, litFactor));
	cloudCol += uSunColor * mie * (0.28 + 0.44 * goldenFactor) * (1.0 - d * 0.45) * powder;

	// Smooth horizon dissolve (keep dramatic cloud silhouettes readable down to ~3° above horizon)
	float horizonFade = smoothstep(0.012, 0.095, dir.y);
	float alpha = d * horizonFade * 0.86;

	// Subtle aerial tint only right at the distant horizon
	vec3 farHaze = mix(uSkyHorizonColor, uSunColor * 0.98, pow(max(cosTheta, 0.0), 2.5) * 0.42);
	cloudCol = mix(farHaze, cloudCol, smoothstep(0.015, 0.13, dir.y));

	return vec4(cloudCol, alpha);
}

// High-altitude delicate wind-streaked cirrus filaments
vec4 renderCirrusLayer(vec3 dir, vec3 sunDir) {
	if (dir.y < 0.025) return vec4(0.0);

	vec2 wind = vec2(uTime * 0.006, uTime * 0.002);
	vec2 uv = projectToCloudShell(dir, 92.0) * 1.05 + wind;

	vec2 stretched = vec2(uv.x * 2.2 + uv.y * 0.45, uv.y * 0.46 - uv.x * 0.22);
	float n1 = fbm(vec3(stretched * 1.15, uTime * 0.004)) * 0.5 + 0.5;
	float n2 = fbm(vec3(stretched * 2.4 + vec2(4.2, -3.1), uTime * 0.007)) * 0.5 + 0.5;
	float wisps = smoothstep(0.49, 0.64, n1 * 0.65 + n2 * 0.35);
	wisps *= smoothstep(0.72, 0.54, n1);

	float fade = smoothstep(0.025, 0.14, dir.y) * smoothstep(0.96, 0.42, dir.y);
	float alpha = wisps * fade * 0.48;
	if (alpha < 0.003) return vec4(0.0);

	float cosTheta = max(dot(dir, sunDir), 0.0);
	float sunElev = clamp(sunDir.y, 0.0, 1.0);
	float goldenFactor = 1.0 - smoothstep(0.08, 0.55, sunElev);

	vec3 cirrusCol = mix(vec3(0.94, 0.96, 1.0), uSunColor * vec3(1.22, 0.95, 0.76), (0.32 + 0.52 * pow(cosTheta, 1.8)) * goldenFactor);
	cirrusCol += uSunColor * pow(cosTheta, 10.0) * 0.42;

	return vec4(cirrusCol, alpha);
}

void main() {
	vec3 dir = normalize(vDirection);
	vec3 sunDir = normalize(uSunDirection);

	// Physically-inspired linear HDR sky gradient + Mie aureole
	vec3 skyColor = GetSkyColour(dir, sunDir, uSkyColor, uSkyHorizonColor, uSunColor);

	// High-altitude cirrus behind mid-altitude cumulus
	vec4 cirrus = renderCirrusLayer(dir, sunDir);
	vec3 finalColor = mix(skyColor, cirrus.rgb, cirrus.a);

	// Crisp solar disk with soft atmospheric limb corona
	float sunDot = dot(dir, sunDir);
	float sunCorona = pow(max(sunDot, 0.0), 360.0) * 1.6;
	float sunDisk = smoothstep(0.99965, 0.99988, sunDot);
	vec3 solarLight = uSunColor * (sunCorona + sunDisk * 15.0);

	vec4 cumulus = renderCumulusLayer(dir, sunDir);
	finalColor += solarLight * (1.0 - cumulus.a * 0.85);
	finalColor = mix(finalColor, cumulus.rgb, cumulus.a);

	gl_FragColor = vec4(finalColor, 1.0);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
