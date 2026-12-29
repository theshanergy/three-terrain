// Shared helpers for ShaderMaterial uniform updates.

import { UniformsLib, UniformsUtils } from 'three'

// Merge Three.js light uniforms into a custom uniform object for CSM support.
export function assignLightUniforms(target) {
	for (const key in UniformsLib.lights) {
		if (!(key in target)) {
			target[key] = UniformsUtils.clone({ [key]: UniformsLib.lights[key] })[key]
		}
	}
	return target
}
