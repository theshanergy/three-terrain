// Shared helpers for ShaderMaterial uniform updates.

import { UniformsLib, UniformsUtils } from 'three'
import { hexToFloat3 } from './math'

// Write a hex color string into a vec3 uniform's float array in-place.
export function setColorHex(uniform, hex) {
	const rgb = hexToFloat3(hex)
	uniform.value[0] = rgb[0]
	uniform.value[1] = rgb[1]
	uniform.value[2] = rgb[2]
}

// Fog density shared between terrain and grass materials — must stay in sync.
export function computeFogDensity(viewRange, rootSize) {
	return 1.0 / (viewRange * rootSize)
}

// Merge Three.js light uniforms into a custom uniform object for CSM support.
export function assignLightUniforms(target) {
	for (const key in UniformsLib.lights) {
		if (!(key in target)) {
			target[key] = UniformsUtils.clone({ [key]: UniformsLib.lights[key] })[key]
		}
	}
	return target
}
