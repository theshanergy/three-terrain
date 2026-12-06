// Chunked dual-LOD instanced grass blade vertex shader.
// Samples the unified Root Heightmap & Normal Atlases directly so every blade
// sits flush on the terrain surface, driven live by the grass layer's blend uniforms.
// Uses single-sided geometry with DoubleSide + gl_FrontFacing (50% fewer vertices),
// plus CPU cell-level frustum and biome culling.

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

	// Circular distance falloff near patch edge for seamless horizon transition
	float patchDist = length(bladePos - drawPos);
	float edgeFade = 1.0 - smoothstep(PATCH_RADIUS * 0.72, PATCH_RADIUS * 0.98, patchDist);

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
		return;
	}

	float di = floor(vindex * 0.5);
	float hpct = di / BLADE_SEGS;
	float bedge = mod(vindex, 2.0);

	// Tapered single-sided blade vertex
	vec3 vpos = vec3(
		shape.x * (bedge - 0.5) * (1.0 - hpct * hpct * hpct),
		shape.y * hpct,
		0.0
	);

	// Local blade normal (points along +Z before yaw/bend; fragment flips for back faces)
	float yaw = offset.w + cellOrigin.w * 0.785398;
	vec2 yawCS = vec2(cos(yaw), sin(yaw));
	vec3 normal = vec3(0.0, 0.0, 1.0);

	// Natural blade curve + per-blade flutter sway
	float curve = shape.w * 2.0 + 0.125 * sin(time * 4.0 + yaw * 0.2 * shape.y + bladePos.x * 0.4 + bladePos.y * 0.4);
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

	// Rolling wind gusts driven by world-space tiling detail noise
	vec2 windUV = vec2(
		bladePos.x / 350.0 - time * 0.08,
		bladePos.y / 350.0 - time * 0.16
	);
	float wind = texture2D(uDetailNoise, fract(windUV)).r;
	wind = clamp((wind - 0.25) / 0.75, 0.0, 1.0);
	wind = -(wind * wind * windIntensity * hpct);
	vec2 windCS = vec2(cos(wind), sin(wind));
	bent = rotate2D(vpos.z, vpos.y, windCS);
	vpos.z = bent.x;
	vpos.y = bent.y;
	bentN = rotate2D(normal.z, normal.y, windCS);
	normal.z = bentN.x;
	normal.y = bentN.y;

	vpos *= degenerate;

	// Per-blade color variation + base AO darkening
	vec3 color = min(vec3(grassColor.r * 1.25, grassColor.g * 1.25, grassColor.b * 0.95), 1.0);
	float heightLight = 1.0 - hpct;
	float base = max(1.0 - heightLight * heightLight * 0.5, 0.0);

	vGrassColor = vec3(
		base * 0.75 + cos(bladePos.x * 1.7) * 0.08,
		base * 0.95 + sin(bladePos.y * 2.3) * 0.05,
		base * 0.95 + sin(bladePos.x * 1.9) * 0.05
	) * color;

	vWorldNormal = normalize(normal + surfNormal * 0.65);
	vUv = vec2(bedge, di * 2.0);

	vpos.x += bladePos.x;
	vpos.z += bladePos.y;
	vpos.y += altitude;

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
