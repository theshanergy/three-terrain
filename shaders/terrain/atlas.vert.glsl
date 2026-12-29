// During a tier transition blend toward the same bilinear surface on both
// sides of a 512 m slot. Height, shoreline and shading share this weight.
attribute vec4 aParentRect; // coarse UV origin, span (0 for one sample), main camera Y
varying vec3 vParentAtlas;

float atlasHeight(vec2 uv, out vec3 parent) {
	float h = textureLod(uHeightmapAtlas, aAtlasRect.xy + uv * aAtlasRect.z, 0.0).r;
	parent = vec3(0.0);
	if (aParentRect.z > 0.0) {
		vec2 rel = aTileRect.xy + uv * aTileRect.z;
		float dy = max(uWaterLevel, h * uTerrainHeightScale) - aParentRect.w;
		float radius = sqrt(dot(rel, rel) + dy * dy);
		vec2 coarse = aParentRect.xy + uv * aParentRect.z;
		float weight = smoothstep(float(DETAIL_BLEND_START), float(DETAIL_BLEND_END), radius);
		parent = vec3(coarse, weight);
		if (weight > 0.0) h = mix(h, textureLod(uHeightmapAtlas, coarse, 0.0).r, weight);
	}
	return h;
}
