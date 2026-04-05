// Hook to register one or more materials with the Cascaded Shadow Map system.
// Replaces the triplicated CSM registration pattern across Vegetation, Grass, and useTerrainMaterial.

import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'

import useTerrainStore from '../store/terrainStore'

/**
 * Registers materials with the CSM system when available.
 * Accepts either a single material or an iterable of materials.
 * Idempotent — already-registered materials are skipped.
 *
 * @param {Material|Iterable<Material>|null} materials
 */
const useCSMMaterial = (materials) => {
	const setupDone = useRef(new WeakSet())
	const allDone = useRef(false)
	const prevMaterials = useRef(materials)

	// Reset allDone flag when materials change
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
			csm.setupMaterial(material)
			material.needsUpdate = true
			setupDone.current.add(material)
			pending = true
		}
		if (!pending) allDone.current = true
	})
}

export default useCSMMaterial
