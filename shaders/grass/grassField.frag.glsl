// World-locked relative ground height, grass coverage and normal XZ.
uniform sampler2D uHeightmapAtlas;
uniform sampler2D uNormalAtlas;
uniform sampler2D uTerrainDetailNoise;
uniform sampler2D uMeadowNoise;
uniform vec2 uFieldOrigin;
uniform float uFieldExtent;
uniform float uFieldSize;
uniform float uFieldHeightOrigin;
uniform float uTerrainSize;
uniform float uTerrainHeightScale;
uniform float uWaterLevel;
uniform int uLakeCount;
uniform vec4 uLakeRects[8];
uniform float uLakeLevels[8];
uniform float uGridStep;
uniform vec4 uRootRects[4];
uniform vec4 uRootAtlases[4];
uniform vec3 uGrassHeight;
uniform vec3 uGrassSlope;
uniform float uGrassOpacity;
uniform vec3 uSnowHeight;
uniform vec3 uSnowSlope;
uniform float uSnowOpacity;

%%HABITAT%%

// Terrain triangles use the diagonal from (+x,0) to (0,+z). Evaluate the
// actual triangle instead of a smoothed ground estimate under each stem.
float floorHeight(vec2 xz, vec4 root, vec4 slot) {
	vec2 grid = xz / uGridStep;
	vec2 f = fract(grid);
	vec2 vertex = floor(grid);
	float signStep = 1.0;
	if (f.x + f.y > 1.0) {
		vertex += 1.0;
		f = 1.0 - f;
		signStep = -1.0;
	}
	float texel = slot.z / root.z;
	vec2 uv = slot.xy + (vertex * uGridStep - root.xy) * texel;
	vec2 offset = vec2(signStep * uGridStep * texel, 0.0);
	float a = textureLod(uHeightmapAtlas, uv, 0.0).r;
	float b = textureLod(uHeightmapAtlas, uv + offset, 0.0).r;
	float c = textureLod(uHeightmapAtlas, uv + offset.yx, 0.0).r;
	return (a + dot(f, vec2(b - a, c - a))) * uTerrainHeightScale;
}

void main() {
	vec2 xz = uFieldOrigin + (gl_FragCoord.xy / uFieldSize) * uFieldExtent;
	int index = -1;
	for (int i = 0; i < 4; i++) {
		vec4 rect = uRootRects[i];
		vec2 rel = xz - rect.xy;
		if (rect.w > 0.5 && min(rel.x, rel.y) >= 0.0 && max(rel.x, rel.y) <= rect.z) {
			index = i;
			break;
		}
	}
	if (index < 0) {
		gl_FragColor = vec4(0.0);
		return;
	}

	vec4 root = uRootRects[index];
	vec4 slot = uRootAtlases[index];
	vec2 atlas = slot.xy + (xz - root.xy) * (slot.z / root.z);
	vec4 data = textureLod(uHeightmapAtlas, atlas, 0.0);
	vec4 nm = textureLod(uNormalAtlas, atlas, 0.0);
	float r2 = dot(nm.rg, nm.rg);
	vec3 normal = vec3(2.0 * nm.r, 1.0 - r2, 2.0 * nm.g) / (1.0 + r2);
	float slope = 1.0 - normal.y;
	float ground = floorHeight(xz, root, slot);
	float elevation = ground - uWaterLevel;
	float erosion = clamp(data.g * 2.0 - 0.5, 0.0, 1.0);
	vec4 region = texture2D(uTerrainDetailNoise, xz / uTerrainSize + 0.5);
	vec4 meso = texture2D(uTerrainDetailNoise, (MACRO_ROT * xz) / (uTerrainSize * 0.24) + 0.37);
	vec4 local = texture2D(uTerrainDetailNoise, xz / (uTerrainSize * 0.043) + vec2(0.19, 0.73));

	vec4 cracks, ledge;
	fractures(uTerrainDetailNoise, xz, elevation, region, meso, local, cracks, ledge);
	float height = ground / uTerrainHeightScale;
	vec2 drift = snowSite(height, normal, erosion, region, meso, local, cracks, ledge);
	float snow = coverSnow(nm.b, slope) * rangeMask(uSnowHeight, drift.x, region.r) *
		rangeMask(uSnowSlope, drift.y, region.r) * uSnowOpacity;
	float grass = data.b * rangeMask(uGrassHeight, height, region.r) *
		rangeMask(uGrassSlope, slope, region.r) * uGrassOpacity;
	grass *= (1.0 - smoothstep(0.035, 0.24, snow)) * (1.0 - smoothstep(0.13, 0.24, slope));
	float bank = elevation;
	for (int i = 0; i < uLakeCount; ++i) {
		vec4 box = uLakeRects[i];
		if (all(greaterThanEqual(xz, box.xy)) && all(lessThanEqual(xz, box.zw))) bank = ground - uLakeLevels[i];
	}
	grass *= smoothstep(1.3, 4.65, bank + 1.2 * local.r);

	float canopy = smoothstep(0.02, 0.72, data.a * 2.0 - 1.0);
	float dry = 1.0 - smoothstep(-0.24, 0.015, nm.b + 0.065 * region.g);
	float rubble = rockfall(elevation, slope, erosion, dry, canopy, region, meso, local, incisions(cracks, meso, ledge));
	grass *= 1.0 - smoothstep(0.19, 0.83, rubble);
	float swardPatch = texture2D(uMeadowNoise, xz / 57.0).r;
	float clump = texture2D(uMeadowNoise, xz / 18.8 + vec2(0.37, 0.71)).r;
	float drought = swardDryness(nm.b, canopy, swardPatch, local, meso);
	float growth = clamp(0.18 + swardPatch * 0.56 + (clump - 0.40) * 0.94 + 0.13 * local.g, 0.0, 1.0);
	// Open breaks in the duff under closed crowns and in dry tussock country.
	grass *= 1.0 - max(canopy * 0.68, 0.76 * drought) * (1.0 - smoothstep(0.21, 0.70, growth));
	gl_FragColor = vec4(ground - uFieldHeightOrigin, grass, normal.xz);
}
