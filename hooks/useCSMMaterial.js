// Hook to register one or more materials with the Cascaded Shadow Map system.
// Preserves any custom material.onBeforeCompile hooks (e.g. tree wind, cloud shadows)
// across CSM creation, disposal, and degraded-mode toggles without per-frame polling.

import { useEffect } from 'react'
import useTerrainStore from '../store/terrainStore'

const baseCompiles = new WeakMap()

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
			if (baseCompile) {
				const csmCompile = material.onBeforeCompile
				material.onBeforeCompile = function (shader, renderer) {
					csmCompile.call(this, shader, renderer)
					baseCompile.call(this, shader, renderer)
				}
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
