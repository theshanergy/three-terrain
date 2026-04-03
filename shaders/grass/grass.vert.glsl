// Instanced grass blade vertex shader.
// Adapted from terra (MIT, Mike Linkovich 2017) for Y-up coordinate system.
// Each blade is built from a vertex index; position, shape, and offset are
// per-instance attributes. The patch tiles infinitely around drawPos.

precision highp float;

#define PI 3.141592654

#define PATCH_SIZE (%%PATCH_SIZE%%)
#define BLADE_SEGS (%%BLADE_SEGS%%)
#define BLADE_HEIGHT_TALL (%%BLADE_HEIGHT_TALL%%)
#define HEIGHTMAP_SIZE (%%HEIGHTMAP_SIZE%%)

#define BLADE_DIVS (BLADE_SEGS + 1.0)
#define BLADE_VERTS (BLADE_DIVS * 2.0)

const vec3 SPECULAR_COLOR = vec3(1.0, 1.0, 0.0);

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 sunColor;
uniform vec3 lightDir;
uniform vec3 camDir;
uniform vec2 drawPos;       // camera XZ position
uniform float time;
uniform sampler2D heightMap;
uniform sampler2D detailNoise;
uniform vec2 coverageOrigin; // heightmap coverage origin (world XZ)
uniform float coverageSize;  // heightmap coverage extent (world units)
uniform float terrainSize;
uniform float terrainHeightScale;
uniform float waterHeight;   // normalised height: lower grass bound
uniform vec3 grassColor;
uniform float windIntensity;

attribute float vindex;
attribute vec4 offset; // x, y = ground-plane position; z = unused; w = rotation
attribute vec4 shape;  // x = width, y = height, z = lean, w = curve

varying vec4 vColor;
varying vec2 vUv;

vec2 rotate(float x, float y, float r) {
	float c = cos(r);
	float s = sin(r);
	return vec2(x * c - y * s, x * s + y * c);
}

vec2 rotate(float x, float y, vec2 r) {
	return vec2(x * r.x - y * r.y, x * r.y + y * r.x);
}

// Central-difference normal — mirrors getTerrainNormal() in useTerrainMaterial.js.
vec3 getTerrainNormal(vec2 samplePos) {
	float texelSize = 1.0 / HEIGHTMAP_SIZE;
	float worldStep = texelSize * coverageSize;
	float hL = texture2D(heightMap, samplePos + vec2(-texelSize, 0.0)).r * terrainHeightScale;
	float hR = texture2D(heightMap, samplePos + vec2( texelSize, 0.0)).r * terrainHeightScale;
	float hD = texture2D(heightMap, samplePos + vec2(0.0, -texelSize)).r * terrainHeightScale;
	float hU = texture2D(heightMap, samplePos + vec2(0.0,  texelSize)).r * terrainHeightScale;
	return normalize(vec3(
		-(hR - hL) / (2.0 * worldStep),
		1.0,
		-(hU - hD) / (2.0 * worldStep)
	));
}

void main() {
	float vi = mod(vindex, BLADE_VERTS);
	float di = floor(vi / 2.0);
	float hpct = di / BLADE_SEGS;
	float bside = floor(vindex / BLADE_VERTS);
	float bedge = mod(vi, 2.0);

	// Local blade vertex (Y-up: x = width, y = height, z = flat)
	vec3 vpos = vec3(
		shape.x * (bedge - 0.5) * (1.0 - pow(hpct, 3.0)),
		shape.y * di / BLADE_SEGS,
		0.0
	);

	// Normal starts perpendicular to blade face, rotated by blade yaw
	vec3 normal = vec3(rotate(0.0, bside * 2.0 - 1.0, offset.w), 0.0);
	normal = vec3(normal.x, 0.0, normal.y);

	// Natural curve + animated sway
	float curve = shape.w;
	curve += shape.w + 0.125 * sin(time * 4.0 + offset.w * 0.2 * shape.y + offset.x + offset.y);
	float rot = shape.z + curve * hpct;
	vec2 rotv = vec2(cos(rot), sin(rot));
	vec2 bent = rotate(vpos.z, vpos.y, rotv);
	vpos.z = bent.x;
	vpos.y = bent.y;
	vec2 bentN = rotate(normal.z, normal.y, rotv);
	normal.z = bentN.x;
	normal.y = bentN.y;

	// Rotate blade around Y axis (yaw on ground plane)
	rotv = vec2(cos(offset.w), sin(offset.w));
	vpos.xz = rotate(vpos.x, vpos.z, rotv);

	// Grid tiling: decide which tile this blade belongs to
	vec2 gridOffset = vec2(
		floor((drawPos.x - offset.x) / PATCH_SIZE) * PATCH_SIZE + PATCH_SIZE / 2.0,
		floor((drawPos.y - offset.y) / PATCH_SIZE) * PATCH_SIZE + PATCH_SIZE / 2.0
	);
	vec2 bladePos = offset.xy + gridOffset;

	// Heightmap UV from coverage window
	vec2 samplePos = (bladePos - coverageOrigin) / coverageSize;

	// Circular distance falloff — shrink blades near the patch edge
	// so there's no visible hard boundary as the camera moves.
	float patchDist = length(bladePos - drawPos);
	float FADE_START = PATCH_SIZE * 0.42;
	float FADE_END   = PATCH_SIZE * 0.56;
	float edgeFade = 1.0 - smoothstep(FADE_START, FADE_END, patchDist);

	// Wind
	vec2 windUV = vec2(
		samplePos.x - time / 2500.0,
		samplePos.y - time / 200.0
	) * 6.0;
	float wind = texture2D(detailNoise, windUV).r;
	wind = (clamp(wind, 0.25, 1.0) - 0.25) * (1.0 / 0.75);
	wind = wind * wind * windIntensity;
	wind *= hpct;
	wind = -wind;
	rotv = vec2(cos(wind), sin(wind));
	bent = rotate(vpos.z, vpos.y, rotv);
	vpos.z = bent.x;
	vpos.y = bent.y;
	bentN = rotate(normal.z, normal.y, rotv);
	normal.z = bentN.x;
	normal.y = bentN.y;

	// ---------------------------------------------------------------
	// Grass placement – replicates terrain material's groundBlend
	// logic exactly so blades appear where the ground texture is green.
	// ---------------------------------------------------------------

	// Sample heightfield: R=height, G=erosion occlusion, B=ridgemap, A=trees
	vec4 hdata = texture2D(heightMap, samplePos);
	float normalizedHeight = hdata.r;
	float altitude = normalizedHeight * terrainHeightScale;

	// Detail noise breakup (tiling UV, same as terrain material)
	vec2 detailUV = fract(bladePos / terrainSize + vec2(0.5));
	float breakup = texture2D(detailNoise, detailUV).x;

	// Slope via heightmap-derived normal (matches terrain material's getTerrainNormal)
	vec3 surfNormal = getTerrainNormal(samplePos);
	float slopeAmount = 1.0 - surfNormal.y;

	// grassAmount: sand→grass transition (waterHeight threshold)
	float transitionNoise = breakup * 0.015 - 0.0075;
	float noisyHeight = normalizedHeight + transitionNoise;
	float grassAmount = smoothstep(waterHeight, waterHeight + 0.06, noisyHeight);
	grassAmount *= smoothstep(0.2, 0.0, slopeAmount + breakup * 0.1);

	// Ground coverage from baked heightmap (B channel centralises grassHeight threshold)
	float groundBlend = hdata.b;
	groundBlend *= smoothstep(0.25, 0.0, slopeAmount + breakup * 0.1);

	float degenerate = grassAmount * groundBlend;

	// Circular edge fade + coverage bounds
	float inBounds = step(0.0, samplePos.x) * step(samplePos.x, 1.0)
	              * step(0.0, samplePos.y) * step(samplePos.y, 1.0);
	degenerate *= inBounds * edgeFade;

	vpos *= degenerate;

	// Lighting — per-channel boost matching terra's warm grass tint
	vec3 color = min(vec3(grassColor.r * 1.25, grassColor.g * 1.25, grassColor.b * 0.95), 1.0);

	float diffuse = abs(dot(normal, lightDir));
	float specMag = max(-dot(normal, lightDir), 0.0) * max(-dot(normal, camDir), 0.0);
	specMag = pow(specMag, 1.5);
	vec3 specular = specMag * SPECULAR_COLOR * 0.4;

	float light = 0.35 * diffuse + 0.65;
	float heightLight = 1.0 - hpct;
	heightLight = heightLight * heightLight;
	light = max(light - heightLight * 0.5, 0.0);

	vColor = vec4(
		light * 0.75 + cos(offset.x * 80.0) * 0.1,
		light * 0.95 + sin(offset.y * 140.0) * 0.05,
		light * 0.95 + sin(offset.x * 99.0) * 0.05,
		1.0
	);
	vColor.rgb = vColor.rgb * sunColor * color;
	vColor.rgb = min(vColor.rgb + specular, 1.0);

	// Terrain surface lighting — approximate baked lightmap by computing
	// NdotL from the heightmap-derived terrain normal and the sun direction.
	// This darkens grass in valleys facing away from the sun and brightens
	// sun-facing slopes, similar to terra's precomputed lightmap.
	float terrainLight = max(dot(surfNormal, lightDir), 0.0) * 0.5 + 0.5;
	vColor.rgb *= terrainLight;

	// Blade texture UV
	vUv = vec2(bedge, di * 2.0);

	// World position (Y-up)
	vpos.x += bladePos.x;
	vpos.z += bladePos.y;
	vpos.y += altitude;

	gl_Position = projectionMatrix * modelViewMatrix * vec4(vpos, 1.0);
}
