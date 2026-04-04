import { useRef, useEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Vector3 } from 'three'
import { CSM } from 'three/examples/jsm/csm/CSM.js'

import useTerrainStore from '../store/terrainStore'

// Module-level CSM reference for other components to access
let _csm = null
export const getCSM = () => _csm

// Sun lighting via Cascaded Shadow Maps (CSM).
// Replaces the single directional light with multiple cascaded shadow-casting
// lights for shadow coverage across the full view distance.
const Sun = () => {
	const scene = useThree((state) => state.scene)
	const camera = useThree((state) => state.camera)
	const performanceDegraded = useTerrainStore((state) => state.performanceDegraded)
	const csmRef = useRef(null)
	const lightDir = useRef(new Vector3())

	// Initialize / recreate CSM when performance tier changes
	useEffect(() => {
		const { sunDirection } = useTerrainStore.getState()

		const cascades = performanceDegraded ? 2 : 3
		const shadowMapSize = performanceDegraded ? 1024 : 2048

		const csm = new CSM({
			camera,
			parent: scene,
			cascades,
			maxFar: 1500,
			mode: 'practical',
			shadowMapSize,
			lightDirection: new Vector3(-sunDirection[0], -sunDirection[1], -sunDirection[2]).normalize(),
			lightIntensity: Math.PI,
			lightNear: 0.1,
			lightFar: 5000,
			shadowBias: 0.000001,
			lightMargin: 500,
			fade: true,
		})

		// Set shadow normal bias on each cascade light for cleaner contact shadows
		for (const light of csm.lights) {
			light.shadow.normalBias = 0.3
		}

		csmRef.current = csm
		_csm = csm

		return () => {
			csm.remove()
			csm.dispose()
			csmRef.current = null
			_csm = null
		}
	}, [scene, camera, performanceDegraded])

	// Update CSM light direction + color every frame
	useFrame(() => {
		const csm = csmRef.current
		if (!csm) return

		const { sunDirection, sunColor } = useTerrainStore.getState()

		// CSM lightDirection points from sun toward scene (negate the to-sun direction)
		lightDir.current.set(-sunDirection[0], -sunDirection[1], -sunDirection[2]).normalize()
		csm.lightDirection.copy(lightDir.current)

		// Sync cascade light colours with the store's sun colour
		for (const light of csm.lights) {
			light.color.set(sunColor)
		}

		csm.update()
	})

	return null
}

export default Sun
