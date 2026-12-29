// Close meshes and distant captures see the same moving clouds and 16 km
// terrain horizon. The macro map is already feathered to white at its border.
uniform sampler2D uMeadowNoise;
#ifdef USE_MACRO_SHADOW
uniform sampler2D uMacroShadow;
uniform vec3 uMacroShadowRect;
#endif

float treeVisibility(vec3 world, vec3 sun) {
	float vis = cloudShadow(world, sun, uMeadowNoise);
	#ifdef USE_MACRO_SHADOW
	vis *= texture2D(uMacroShadow, (world.xz - uMacroShadowRect.xy) / uMacroShadowRect.z).r;
	#endif
	return vis;
}
