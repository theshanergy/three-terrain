import { ShaderLib } from 'three'

/**
 * Install frame-global uniforms so they reach every built-in material by reference
 * via Float32Array values (exact port of offroadearth src/scene/globalUniforms.ts).
 */
export function installGlobalUniforms(uniforms, uniformsLibBucket, devHandle) {
	for (const shader of Object.values(ShaderLib)) {
		Object.assign(shader.uniforms, uniforms)
	}
	Object.assign(uniformsLibBucket, uniforms)

	if (import.meta.env.DEV && typeof window !== 'undefined') {
		window[devHandle] = uniforms
	}
}
