// Hook to register one or more materials with the Cascaded Shadow Map system.
// Preserves any custom material.onBeforeCompile hooks (e.g. tree wind, cloud shadows)
// across CSM creation, disposal, and degraded-mode toggles without per-frame polling.

import { useEffect } from 'react'
import { ShaderChunk } from 'three'
import useTerrainStore from '../store/terrainStore'

const baseCompiles = new WeakMap()

// Three rotates the PCF disc by a fixed screen-space noise pattern. Rotate
// it again on each temporal sample so that penumbrae converge along with
// silhouettes. Patch only our CSM receivers, leaving Three's chunks intact.
export const shadowRotation = { value: 0 }
const shadowChunk = 'uniform float uShadowRotation;\n' + ShaderChunk.shadowmap_pars_fragment.replaceAll(
	'interleavedGradientNoise( gl_FragCoord.xy )',
	'(interleavedGradientNoise( gl_FragCoord.xy ) + uShadowRotation)',
)

const useCSMMaterial = (materials) => {
	const csm = useTerrainStore((s) => s.csm)

	useEffect(() => {
		if (!csm || !materials) return
		const list = materials[Symbol.iterator] ? Array.from(materials).filter(Boolean) : [materials]

		for (const material of list) {
			if (!baseCompiles.has(material)) {
				baseCompiles.set(material, material.onBeforeCompile)
			}
			const baseCompile = baseCompiles.get(material)
			csm.setupMaterial(material)
			const csmCompile = material.onBeforeCompile
			material.onBeforeCompile = function (shader, renderer) {
				csmCompile.call(this, shader, renderer)
				baseCompile?.call(this, shader, renderer)
				shader.uniforms.uShadowRotation = shadowRotation
				shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmap_pars_fragment>', shadowChunk)
			}
			material.needsUpdate = true
		}

		return () => {
			for (const material of list) {
				csm.shaders?.delete(material)
				if (material.defines) {
					delete material.defines.USE_CSM
					delete material.defines.CSM_CASCADES
					delete material.defines.CSM_FADE
				}
				const baseCompile = baseCompiles.get(material)
				if (baseCompile) material.onBeforeCompile = baseCompile
				material.needsUpdate = true
			}
		}
	}, [csm, materials])
}

export default useCSMMaterial
