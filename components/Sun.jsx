import { useRef, useEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Matrix4, Vector3 } from 'three'
import { CSM } from 'three/examples/jsm/csm/CSM.js'

import useTerrainStore from '../store/terrainStore'

// Sun lighting via Cascaded Shadow Maps (CSM).
// On-demand cascade updates: only recomputes frusta and re-renders shadow maps
// when the camera, sun direction/color, or shadow-casting geometry changes.
const Sun = () => {
	const scene = useThree((state) => state.scene)
	const camera = useThree((state) => state.camera)
	const gl = useThree((state) => state.gl)
	const performanceDegraded = useTerrainStore((state) => state.performanceDegraded)
	const setCSM = useTerrainStore((state) => state.setCSM)
	const csmRef = useRef(null)
	const lightDir = useRef(new Vector3())

	const prevCameraMatrix = useRef(new Matrix4())
	const prevSunDir = useRef(new Vector3())
	const prevSunColor = useRef(null)
	const prevShadowVersion = useRef(-1)

	useEffect(() => {
		const { sunDirection, sunColor } = useTerrainStore.getState()

		const cascades = performanceDegraded ? 2 : 3
		const shadowMapSize = performanceDegraded ? 1024 : 2048

		const csm = new CSM({
			camera,
			parent: scene,
			cascades,
			maxFar: performanceDegraded ? 1500 : 2200,
			mode: 'practical',
			shadowMapSize,
			lightDirection: sunDirection.clone().negate().normalize(),
			lightIntensity: 4.2,
			lightNear: 0.1,
			lightFar: 5500,
			shadowBias: 0.000001,
			lightMargin: 600,
		})

		// CSM constructor ignores data.fade and hardcodes false — enable explicitly
		// for smooth cascade transitions without visible resolution seams.
		csm.fade = true

		for (const light of csm.lights) {
			light.shadow.normalBias = 0.3
			light.color.set(sunColor)
		}

		csm.update()

		csmRef.current = csm
		setCSM(csm)

		gl.shadowMap.autoUpdate = false
		gl.shadowMap.needsUpdate = true
		prevShadowVersion.current = -1
		prevSunColor.current = sunColor

		return () => {
			gl.shadowMap.autoUpdate = true
			csm.remove()
			csm.dispose()
			csmRef.current = null
			setCSM(null)
		}
	}, [scene, camera, gl, performanceDegraded, setCSM])

	useFrame(() => {
		const csm = csmRef.current
		if (!csm) return

		const { sunDirection, sunColor, shadowVersion } = useTerrainStore.getState()
		lightDir.current.copy(sunDirection).negate().normalize()

		const camChanged = !prevCameraMatrix.current.equals(camera.matrixWorld)
		const sunDirChanged = !prevSunDir.current.equals(lightDir.current)
		const sunColorChanged = prevSunColor.current !== sunColor
		const castersChanged = prevShadowVersion.current !== shadowVersion

		if (!camChanged && !sunDirChanged && !sunColorChanged && !castersChanged) return

		if (sunColorChanged) {
			for (const light of csm.lights) {
				light.color.set(sunColor)
			}
			prevSunColor.current = sunColor
		}

		if (camChanged || sunDirChanged) {
			csm.lightDirection.copy(lightDir.current)
			csm.update()
			prevCameraMatrix.current.copy(camera.matrixWorld)
			prevSunDir.current.copy(lightDir.current)
		}

		prevShadowVersion.current = shadowVersion
		gl.shadowMap.needsUpdate = true
	})

	return null
}

export default Sun
