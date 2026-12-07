// Chunked dual-LOD instanced grass blade vertex shader.
// Samples the unified Root Heightmap & Normal Atlases directly so every blade
// sits flush on the terrain surface, driven live by the grass layer's blend uniforms.
// Features natural meadow root-to-golden-tip variation, macro mottling, and rolling wind gusts.

#include <shadowmap_pars_vertex>

#define BLADE_SEGS (%%BLADE_SEGS%%)
#define MAX_CELLS %%MAX_CELLS%%
#define CELL_SIZE (%%CELL_SIZE%%)
#define PATCH_RADIUS (%%PATCH_RADIUS%%)

uniform vec2 drawPos; // camera XZ position
uniform float time;
uniform sampler2D uHeightmapAtlas;
uniform sampler2D uNormalAtlas;
uniform sampler2D uDetailNoise;
uniform float uTerrainSize;
uniform float uTerrainHeightScale;
uniform vec3 grassColor;
uniform float windIntensity;

// Live-synced grass layer placement thresholds (from terrainLayers 'grass')
uniform vec2 uGrassHeightRange; // (from, to)
uniform vec3 uGrassSlopeRange;  // (from, to, noise)

// Active visible cells packed each frame by CPU frustum + biome cull
uniform vec4 uCellOrigin[MAX_CELLS]; // (cellMinX, cellMinZ, cellSize, symmetryId 0..7)
uniform vec4 uCellAtlas[MAX_CELLS];  // (atlasUvOriginX, atlasUvOriginY, atlasUvSpan, 0)

attribute float vindex;
attribute vec4 offset; // x, y = local [0, CELL_SIZE] pos; z = cell slot index; w = yaw
attribute vec4 shape;  // x = width, y = height, z = lean, w = curve

varying vec3 vGrassColor;
varying vec3 vWorldNormal;
varying vec3 vViewPosition;
varying vec3 vWorldPos;
varying vec2 vUv;
varying float vHeightPct;
varying float vWindGust;

vec2 rotate2D(float x, float y, vec2 r) {
	return vec2(x * r.x - y * r.y, x * r.y + y * r.x);
}

// Apply one of 8 dihedral symmetries inside [0, CELL_SIZE] so adjacent world cells never look stamped.
vec2 permuteCellLocal(vec2 p, float sym) {
	vec2 q = p;
	if (sym >= 4.0) {
		q.x = CELL_SIZE - q.x;
		sym -= 4.0;
	}
	if (sym >= 2.0) {
		q = vec2(CELL_SIZE - q.x, CELL_SIZE - q.y);
		sym -= 2.0;
	}
	if (sym >= 1.0) {
		q = vec2(CELL_SIZE - q.y, q.x);
	}
	return q;
}

void main() {
	int cellIdx = int(offset.z + 0.5);
	vec4 cellOrigin = uCellOrigin[cellIdx];
	vec4 cellAtlas = uCellAtlas[cellIdx];

	vec2 localXZ = permuteCellLocal(offset.xy, cellOrigin.w);
	vec2 bladePos = cellOrigin.xy + localXZ;
	vec2 cellLocalUv = localXZ / CELL_SIZE;
	vec2 atlasUv = cellAtlas.xy + cellLocalUv * cellAtlas.z;

	// Sample unified Root Heightmap & Normal Atlases (exact parity with terrain mesh)
	vec4 hdata = texture2D(uHeightmapAtlas, atlasUv);
	vec4 ndata = texture2D(uNormalAtlas, atlasUv);
	float normalizedHeight = hdata.r;
	float altitude = normalizedHeight * uTerrainHeightScale;
	vec3 surfNormal = normalize(ndata.xyz * 2.0 - 1.0);
	float slopeAmount = ndata.a;

	// Detail noise breakup (same world tiling UV as terrain fragment shader)
	vec2 detailUV = fract(bladePos / uTerrainSize + vec2(0.5));
	float breakup = texture2D(uDetailNoise, detailUV).x;
	vec2 macroUV = fract(bladePos / (uTerrainSize * 0.28) + vec2(0.37));
	float macroVar = texture2D(uDetailNoise, macroUV).x;

	// Circular distance falloff near patch edge for seamless horizon transition
	float patchDist = length(bladePos - drawPos);
	float edgeFade = 1.0 - smoothstep(PATCH_RADIUS * 0.68, PATCH_RADIUS * 0.98, patchDist);

	// Placement mirrors the configured grass terrain layer (live uniforms)
	float transitionNoise = breakup * 0.015 - 0.0075;
	float noisyHeight = normalizedHeight + transitionNoise;
	float grassAmount = smoothstep(uGrassHeightRange.x, uGrassHeightRange.y, noisyHeight);
	float slopeMask = smoothstep(uGrassSlopeRange.x, uGrassSlopeRange.y, slopeAmount + breakup * uGrassSlopeRange.z);
	float degenerate = grassAmount * hdata.b * slopeMask * edgeFade;

	// Early-collapse rejected blades to degenerate zero-area triangles
	if (degenerate <= 0.01) {
		gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
		vGrassColor = vec3(0.0);
		vWorldNormal = vec3(0.0, 1.0, 0.0);
		vViewPosition = vec3(0.0);
		vWorldPos = vec3(bladePos.x, altitude, bladePos.y);
		vUv = vec2(0.0);
		vHeightPct = 0.0;
		vWindGust = 0.0;
		return;
	}

	float di = floor(vindex * 0.5);
	float hpct = di / BLADE_SEGS;
	float bedge = mod(vindex, 2.0);

	// Graceful tapered single-sided blade vertex
	float taper = pow(1.0 - hpct, 0.68);
	vec3 vpos = vec3(
		shape.x * (bedge - 0.5) * taper,
		shape.y * hpct,
		0.0
	);

	// Local blade normal (points along +Z before yaw/bend; fragment flips for back faces)
	float yaw = offset.w + cellOrigin.w * 0.785398;
	vec2 yawCS = vec2(cos(yaw), sin(yaw));
	vec3 normal = vec3(0.0, 0.0, 1.0);

	// Natural blade curve + gentle per-blade flutter sway
	float curve = shape.w * 2.1 + 0.11 * sin(time * 3.4 + yaw * 0.35 + bladePos.x * 0.45 + bladePos.y * 0.38);
	float rot = shape.z + curve * hpct;
	vec2 bendCS = vec2(cos(rot), sin(rot));
	vec2 bent = rotate2D(vpos.z, vpos.y, bendCS);
	vpos.z = bent.x;
	vpos.y = bent.y;
	vec2 bentN = rotate2D(normal.z, normal.y, bendCS);
	normal.z = bentN.x;
	normal.y = bentN.y;

	// Yaw around Y axis
	vpos.xz = rotate2D(vpos.x, vpos.z, yawCS);
	normal.xz = rotate2D(normal.x, normal.z, yawCS);

	// Rolling golden-meadow wind waves driven by world-space tiling detail noise
	vec2 windUV = vec2(
		bladePos.x / 320.0 - time * 0.065,
		bladePos.y / 320.0 - time * 0.11
	);
	float windRaw = texture2D(uDetailNoise, fract(windUV)).r;
	float windGust = clamp((windRaw - 0.22) / 0.78, 0.0, 1.0);
	float windAngle = -(windGust * windGust * windIntensity * 0.72 * hpct);
	vec2 windCS = vec2(cos(windAngle), sin(windAngle));
	bent = rotate2D(vpos.z, vpos.y, windCS);
	vpos.z = bent.x;
	vpos.y = bent.y;
	bentN = rotate2D(normal.z, normal.y, windCS);
	normal.z = bentN.x;
	normal.y = bentN.y;

	// Scale blade smoothly at biome borders
	vpos *= smoothstep(0.01, 0.35, degenerate);

	// Natural alpine-meadow color harmony (linear space):
	// Deep mossy root AO → warm olive-sage mid-blade → sun-kissed golden-wheat tips
	float bladeHash = fract(sin(dot(floor(bladePos * 4.0), vec2(12.9898, 78.233))) * 43758.5453);
	vec3 rootCol = grassColor * vec3(0.36, 0.44, 0.32);
	vec3 midCol = grassColor * mix(vec3(0.84, 0.94, 0.76), vec3(1.12, 1.05, 0.74), macroVar * 0.65 + bladeHash * 0.35);
	vec3 tipCol = grassColor * mix(vec3(1.22, 1.18, 0.76), vec3(1.56, 1.32, 0.68), smoothstep(0.32, 0.88, macroVar * 0.6 + bladeHash * 0.4));

	vec3 bladeCol = mix(rootCol, midCol, smoothstep(0.0, 0.48, hpct));
	bladeCol = mix(bladeCol, tipCol, smoothstep(0.46, 1.0, hpct));

	// Warm golden-straw tint on sparse steppe/dune-edge grass fringes
	float dryFringe = smoothstep(0.68, 0.14, hdata.b);
	bladeCol = mix(bladeCol, bladeCol * vec3(1.22, 1.06, 0.68), dryFringe * 0.58);

	// Subtle cool mossy shadow grounding beneath pine stands (matches terrain forestFloor)
	float forestUnderstory = smoothstep(0.05, 0.72, hdata.a * 2.0 - 1.0);
	bladeCol = mix(bladeCol, bladeCol * vec3(0.74, 0.84, 0.72), forestUnderstory * 0.45);

	vGrassColor = bladeCol;
	// Blend strongly toward terrain normal at base so meadow reads as cohesive illuminated surface
	vWorldNormal = normalize(mix(surfNormal, normalize(normal + surfNormal * 0.85), 0.35 + 0.45 * hpct));
	vUv = vec2(bedge, di * 2.0);
	vHeightPct = hpct;
	vWindGust = windGust;

	vpos.x += bladePos.x;
	vpos.z += bladePos.y;
	vpos.y += altitude - 0.04;

	vec4 worldPosition = modelMatrix * vec4(vpos, 1.0);
	vec4 mvPosition = viewMatrix * worldPosition;
	vWorldPos = worldPosition.xyz;
	vViewPosition = -mvPosition.xyz;
	gl_Position = projectionMatrix * mvPosition;

	// Compute shadow coordinates for each CSM cascade
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * worldPosition;
	}
	#pragma unroll_loop_end
	#endif
}
