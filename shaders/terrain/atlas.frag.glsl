varying vec3 vParentAtlas;

// Basin finding uses the fixed-resolution inner terrain ring only. Blend
// out before its nearest edge (3840 m at the default ring alignment).
float lakeRange(float distanceToEye) {
	return 1.0 - smoothstep(2780.0, 3640.0, distanceToEye);
}

vec4 readAtlas(sampler2D atlas) {
	vec4 data = texture2D(atlas, vAtlasUv);
	if (vParentAtlas.z > 0.0) {
		data = mix(data, texture2D(atlas, vParentAtlas.xy), vParentAtlas.z);
	}
	return data;
}
