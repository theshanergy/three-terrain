// Hook to register one or more materials with the Cascaded Shadow Map system.
// Chains any existing material.onBeforeCompile hook so custom shader patches
// (such as foliage specular taming) are preserved alongside CSM injection.

import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'

import useTerrainStore from '../store/terrainStore'

const useCSMMaterial = (materials) => {
	const setupDone = useRef(new WeakSet())
	const allDone = useRef(false)
	const prevMaterials = useRef(materials)

	if (prevMaterials.current !== materials) {
		allDone.current = false
		prevMaterials.current = materials
	}

	useFrame(() => {
		if (allDone.current) return
		const csm = useTerrainStore.getState().csm
		if (!csm || !materials) return

		let pending = false
		const iter = materials[Symbol.iterator] ? materials : [materials]
		for (const material of iter) {
			if (!material) continue
			if (setupDone.current.has(material)) continue
			const prevCompile = material.onBeforeCompile
			csm.setupMaterial(material)
			if (prevCompile) {
				const csmCompile = material.onBeforeCompile
				material.onBeforeCompile = function (shader, renderer) {
					csmCompile.call(this, shader, renderer)
					prevCompile.call(this, shader, renderer)
				}
			}
			material.needsUpdate = true
			setupDone.current.add(material)
			pending = true
		}
		if (!pending) allDone.current = true
	})
}

export default useCSMMaterial
