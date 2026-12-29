// Continuous wind fetch and swell. Reuse the regional height and shadow
// bakes so an inlet in the lee of a ridge behaves differently to open water.
attribute vec4 aTileRect;
attribute vec4 aAtlasRect;
attribute vec4 aBasin;
uniform sampler2D uHeightmapAtlas;
uniform float uTerrainHeightScale;
uniform float uWaterLevel;
uniform mat4 textureMatrix;
uniform float time;
uniform vec4 waveA;
uniform vec4 waveB;
uniform vec4 waveC;
uniform float shorelineDepthThreshold;
uniform float shallowDepthThreshold;
uniform vec3 uCamPos;
uniform vec2 uWind;
uniform float uWindSpeed;
#ifdef LOCAL_FETCH
uniform sampler2D uMacroHeight;
uniform sampler2D uMacroShadow;
uniform vec3 uMacroRect;
#endif

varying vec4 vMirrorCoord;
varying vec2 vWorldXZ;
varying vec2 vAtlasUv;
varying vec3 vWaterWorldPosition;
varying vec4 vSwell; // surface gradient, wave height, open fetch
varying float vShadow;
flat varying vec2 vWater; // plane in metres, suspended sediment (zero for sea)
flat varying vec4 vBasin;

%%ATLAS%%

#ifdef LOCAL_FETCH
float reach(vec2 uv) {
	float clearance = aTileRect.w - textureLod(uMacroHeight, uv, 0.0).r * uTerrainHeightScale;
	return smoothstep(-2.0, 7.0, clearance);
}

float exposure(vec2 uv) {
	vec2 upwind = -uWind / uMacroRect.z;
	vec2 across = vec2(-upwind.y, upwind.x);
	float c = reach(uv + 205.0 * upwind);
	float m = reach(uv + 540.0 * upwind);
	float farReach = reach(uv + 1480.0 * upwind);
	float width = 0.5 * (reach(uv + 420.0 * across) + reach(uv - 420.0 * across));
	float offshore = reach(uv + 3070.0 * upwind);
	return clamp(c * (0.14 + m * (0.23 + farReach * (0.23 + 0.25 * offshore))) + 0.15 * width, 0.0, 1.0);
}
#endif

// Height and the analytic gradient of each deep-water gravity wave. Keep
// horizontal grid positions shared across every tile and LOD boundary.
vec3 swell(vec4 wave, vec2 xz) {
	float k = 6.283185307 / wave.w;
	float phase = k * dot(wave.xy, xz) - sqrt(9.81 * k) * time;
	return vec3(wave.xy * cos(phase), sin(phase) / k) * wave.z;
}

void main() {
	vec2 uv = position.xz;
	vec2 rel = aTileRect.xy + uv * aTileRect.z;
	vec2 xz = rel + uCamPos.xz;
	vec2 atlas = aAtlasRect.xy + uv * aAtlasRect.z;
	float level = aTileRect.w;
	vWater = vec2(level, aAtlasRect.w);
	vBasin = aBasin;
	vec3 view = vec3(rel.x, level - uCamPos.y, rel.y);
	float dist = length(view);
	float depth = max(0.0, level - atlasHeight(uv, vParentAtlas) * uTerrainHeightScale);
	float offshore = smoothstep(5.0, 44.0, depth);
	float openFetch = offshore;
	vShadow = 1.0;
#ifdef LOCAL_FETCH
	vec2 macro = (xz - uMacroRect.xy) / uMacroRect.z;
	if (dist < 6200.0) {
		float radial = 1.0 - smoothstep(3600.0, 6000.0, dist);
		float f = exposure(macro);
		openFetch = mix(offshore, f, radial);
		vShadow = mix(1.0, textureLod(uMacroShadow, macro, 0.0).r, radial);
	}
#endif
	// Air spilling over a cirque can texture the surface, but cannot
	// sustain long open-water swells across a few hundred metres.
	if (aAtlasRect.w > 0.0) openFetch = min(0.23, openFetch * 0.54);
	float deep = smoothstep(shorelineDepthThreshold, max(shorelineDepthThreshold + 0.1, shallowDepthThreshold), depth);
	float gust = 0.06 + 0.94 * smoothstep(0.0, 8.0, uWindSpeed);
	vec3 displacement = vec3(0.0);
	if (dist < 1250.0 && depth > 0.12) {
		float weight = gust * (0.095 + 0.905 * openFetch);
		float shoal = smoothstep(0.12, 4.0, depth);
		displacement = swell(waveA, xz) * mix(0.11 * shoal, 1.0, deep)
			+ swell(waveB, xz) * mix(0.18 * shoal, 1.0, deep)
			+ swell(waveC, xz) * mix(0.23 * shoal, 0.87, deep);
		displacement *= weight * (1.0 - smoothstep(320.0, 1250.0, dist));
		float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
		float pin = mix(1.0, smoothstep(0.0, 0.16, edge), smoothstep(32.0, 64.0, aTileRect.z));
		view.y += displacement.z * pin * (1.0 - smoothstep(145.0, 490.0, dist));
	}
	vec4 world = vec4(view + uCamPos, 1.0);
	vSwell = vec4(displacement, openFetch);
	vWorldXZ = xz;
	vAtlasUv = atlas;
	vWaterWorldPosition = world.xyz;
	vMirrorCoord = textureMatrix * world;
	gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * view, 1.0);
}
