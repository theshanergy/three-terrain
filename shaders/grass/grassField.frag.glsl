// Camera-following GPU grass field bake shader.
// Outputs RGBA16F:
//   R = worldY - uFieldHeightOrigin (centimetre-accurate terrain height)
//   G = coherent visible grass mask in [0, 1] (matches terrain.frag.glsl layers;
//       strictly 0 on snow, water/wet shoreline, beaches, sand dunes, and steep cliffs)
//   B = surface normal X
//   A = surface normal Z

uniform sampler2D uHeightmapAtlas;
uniform sampler2D uNormalAtlas;
uniform sampler2D uTerrainDetailNoise;

uniform vec2 uFieldOrigin;
uniform float uFieldExtent;
uniform float uFieldSize;
uniform float uFieldHeightOrigin;

uniform float uTerrainSize;
uniform float uTerrainHeightScale;
uniform float uWaterLevel;

// Up to 4 overlapping root slots covering the camera-following field rect
uniform vec4 uRootRects[4];   // (originX, originZ, rootSize, valid)
uniform vec4 uRootAtlases[4]; // (atlasUvOriginX, atlasUvOriginY, atlasUvSpan, 0)

// Live-synced layer blend uniforms (mirror config/terrain.js & terrain.frag.glsl)
uniform vec3 uRockSlope;
uniform float uRockOpacity;

uniform vec3 uBeachHeight;
uniform vec3 uBeachSlope;
uniform float uBeachOpacity;

uniform vec3 uSandGrass;
uniform vec3 uSandHeight0;
uniform vec3 uSandHeight1;
uniform vec3 uSandSlope;
uniform float uSandOpacity;

uniform vec3 uGrassHeight;
uniform vec3 uGrassSlope;
uniform float uGrassOpacity;

uniform vec3 uSnowHeight;
uniform vec3 uSnowSlope;
uniform float uSnowOpacity;

%%CLIMATE%%

const mat2 MACRO_ROT = mat2(0.7986, -0.6018, 0.6018, 0.7986);

// Safe ascending or descending smoothstep across all WebGL2 drivers.
float smoothRange(float a, float b, float x) {
	float d = b - a;
	if (abs(d) < 1e-6) return step(a, x);
	float t = clamp((x - a) / d, 0.0, 1.0);
	return t * t * (3.0 - 2.0 * t);
}

// Exact match with terrain.frag.glsl heightBlend (ORE full luminance contrast).
float heightBlend(float hA, float hB, float blend, float contrast) {
	if (blend <= 0.001) return 0.0;
	if (blend >= 0.999) return 1.0;
	float ha = hA + (1.0 - blend);
	float hb = hB + blend;
	float ma = max(ha, hb) - contrast;
	float ba = max(ha - ma, 0.0);
	float bb = max(hb - ma, 0.0);
	return bb / max(ba + bb, 0.001);
}

void main() {
	// Exact texel-center world coordinates: matches fieldUv = (root - uFieldOrigin) / uFieldExtent
	vec2 uv = gl_FragCoord.xy / uFieldSize;
	vec2 worldXZ = uFieldOrigin + uv * uFieldExtent;

	vec2 atlasUv = vec2(-1.0);
	for (int i = 0; i < 4; i++) {
		vec4 r = uRootRects[i];
		if (r.w > 0.5
			&& worldXZ.x >= r.x - 1e-3 && worldXZ.x <= r.x + r.z + 1e-3
			&& worldXZ.y >= r.y - 1e-3 && worldXZ.y <= r.y + r.z + 1e-3) {
			vec2 localUv = clamp((worldXZ - r.xy) / r.z, 0.0, 1.0);
			atlasUv = uRootAtlases[i].xy + localUv * uRootAtlases[i].z;
			break;
		}
	}

	if (atlasUv.x < 0.0) {
		gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0);
		return;
	}

	vec4 hmData = texture2D(uHeightmapAtlas, atlasUv);
	vec4 nmData = texture2D(uNormalAtlas, atlasUv);

	float normalizedHeight = hmData.r;
	float grassCoverage = hmData.b;
	float worldY = normalizedHeight * uTerrainHeightScale;
	vec3 surfNormal = normalize(nmData.xyz * 2.0 - 1.0);
	float slopeAmount = nmData.a;

	// Exact same detail breakup & macro noise as terrain.frag.glsl
	vec2 detailUv1 = fract(worldXZ / uTerrainSize + 0.5);
	vec2 detailUv2 = fract((MACRO_ROT * worldXZ) / (uTerrainSize * 0.24) + 0.37);
	float breakup = texture2D(uTerrainDetailNoise, detailUv1).x;
	float macroNoise = texture2D(uTerrainDetailNoise, detailUv2).x;

	// Exact same deterministic climate masks as terrain.frag.glsl
	vec2 climateP = worldXZ / uTerrainSize + climateSeedOffset();
	float climateM = climateMoisture(climateP).x;
	float climateBeach = climateBeachW(climateP, climateM);

	float underwaterW = 1.0 - smoothstep(uWaterLevel - 2.0, uWaterLevel + 4.5, worldY);
	float beachBiomeMask = clamp(max(underwaterW * 0.95, smoothstep(0.14, 0.52, climateBeach + breakup * 0.12)), 0.0, 1.0);
	float aridBiomeMask = smoothstep(0.28, -0.04, climateM + breakup * 0.22 + macroNoise * 0.12);
	float snowBiomeMask = mix(0.25, 1.0, smoothstep(-0.30, 0.06, climateM + breakup * 0.14));

	// Replay the terrain.frag.glsl layer stack heightBlend (linear-space luminances)
	// to find where grass is actually visible on the rendered terrain surface.
	float fh = 0.08; // forest_loam soil linear luminance

	// Rock
	float bRock = smoothRange(uRockSlope.x, uRockSlope.y, slopeAmount + breakup * uRockSlope.z) * uRockOpacity;
	if (bRock > 0.001) {
		float hbRock = heightBlend(fh, 0.06, bRock, 0.2);
		fh = mix(fh, 0.06, hbRock);
	}

	// Beach
	float bBeach = smoothRange(uBeachHeight.x, uBeachHeight.y, normalizedHeight + breakup * uBeachHeight.z)
		* smoothRange(uBeachSlope.x, uBeachSlope.y, slopeAmount + breakup * uBeachSlope.z)
		* uBeachOpacity * beachBiomeMask;
	if (bBeach > 0.001) {
		float hbBeach = heightBlend(fh, 0.53, bBeach, 0.2);
		fh = mix(fh, 0.53, hbBeach);
	}

	// Desert sand
	float bSand = smoothRange(uSandGrass.x, uSandGrass.y, grassCoverage)
		* smoothRange(uSandHeight0.x, uSandHeight0.y, normalizedHeight + breakup * uSandHeight0.z)
		* smoothRange(uSandHeight1.x, uSandHeight1.y, normalizedHeight + breakup * uSandHeight1.z)
		* smoothRange(uSandSlope.x, uSandSlope.y, slopeAmount + breakup * uSandSlope.z)
		* uSandOpacity * aridBiomeMask;
	if (bSand > 0.001) {
		float hbSand = heightBlend(fh, 0.53, bSand, 0.2);
		fh = mix(fh, 0.53, hbSand);
	}

	// Grass
	float bGrass = grassCoverage
		* smoothRange(uGrassHeight.x, uGrassHeight.y, normalizedHeight + breakup * uGrassHeight.z)
		* smoothRange(uGrassSlope.x, uGrassSlope.y, slopeAmount + breakup * uGrassSlope.z)
		* uGrassOpacity;
	float grassWeight = 0.0;
	if (bGrass > 0.001) {
		float hbGrass = heightBlend(fh, 0.085, bGrass, 0.2);
		grassWeight = hbGrass;
		fh = mix(fh, 0.085, hbGrass);
	}

	// Snow (composites ON TOP of grass — strictly suppress grass before snow turns white)
	float bSnow = smoothRange(uSnowHeight.x, uSnowHeight.y, normalizedHeight + breakup * uSnowHeight.z)
		* smoothRange(uSnowSlope.x, uSnowSlope.y, slopeAmount + breakup * uSnowSlope.z)
		* uSnowOpacity * snowBiomeMask;
	if (bSnow > 0.001) {
		float hbSnow = heightBlend(fh, 0.82, bSnow, 0.2);
		float snowSuppress = max(smoothstep(0.01, 0.22, hbSnow), smoothstep(0.14, 0.28, bSnow));
		grassWeight *= (1.0 - snowSuppress);
	}

	// Keep grass strictly above water and clear of the wet wave-washed shoreline
	float heightAboveWater = worldY - uWaterLevel;
	grassWeight *= smoothstep(0.55, 2.4, heightAboveWater);

	// Extra steep-cliff veto so blades never cling to vertical rock faces
	grassWeight *= smoothstep(0.24, 0.14, slopeAmount);

	gl_FragColor = vec4(
		worldY - uFieldHeightOrigin,
		clamp(grassWeight, 0.0, 1.0),
		surfNormal.x,
		surfNormal.z
	);
}
