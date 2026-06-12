import { useRef, useEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Matrix4, Vector3 } from 'three'
import { CSM } from 'three/examples/jsm/csm/CSM.js'

import useTerrainStore from '../store/terrainStore'

// Sun lighting via Cascaded Shadow Maps (CSM).
// Replaces the single directional light with multiple cascaded shadow-casting
// lights for shadow coverage across the full view distance.
const Sun = () => {
	const scene = useThree((state) => state.scene)
	const camera = useThree((state) => state.camera)
	const gl = useThree((state) => state.gl)
	const performanceDegraded = useTerrainStore((state) => state.performanceDegraded)
	const setCSM = useTerrainStore((state) => state.setCSM)
	const csmRef = useRef(null)
	const lightDir = useRef(new Vector3())

	// On-demand shadow rendering state: cascades only re-render when the
	// camera, the sun, or shadow-casting content (shadowVersion) changes.
	const prevCameraMatrix = useRef(new Matrix4())
	const prevSunDir = useRef(new Vector3())
	const prevSunColor = useRef(null)
	const prevShadowVersion = useRef(-1)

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
			lightDirection: sunDirection.clone().negate().normalize(),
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
		setCSM(csm)

		// Shadow cascades re-render only when something that affects them
		// changes (see useFrame below). Force one render for the new CSM.
		gl.shadowMap.autoUpdate = false
		gl.shadowMap.needsUpdate = true
		prevShadowVersion.current = -1

		return () => {
			gl.shadowMap.autoUpdate = true
			csm.remove()
			csm.dispose()
			csmRef.current = null
			setCSM(null)
		}
	}, [scene, camera, gl, performanceDegraded, setCSM])

	// Update CSM light direction + color every frame
	useFrame(() => {
		const csm = csmRef.current
		if (!csm) return

		const { sunDirection, sunColor, shadowVersion } = useTerrainStore.getState()

		// CSM lightDirection points from sun toward scene (negate the to-sun direction)
		lightDir.current.copy(sunDirection).negate().normalize()
		csm.lightDirection.copy(lightDir.current)

		// Sync cascade light colours with the store's sun colour
		for (const light of csm.lights) {
			light.color.set(sunColor)
		}

		csm.update()

		// Cascade frusta follow the camera, so any camera or sun change moves
		// them; otherwise the existing maps stay valid until casters change.
		if (
			!prevCameraMatrix.current.equals(camera.matrixWorld) ||
			!prevSunDir.current.equals(lightDir.current) ||
			prevSunColor.current !== sunColor ||
			prevShadowVersion.current !== shadowVersion
		) {
			gl.shadowMap.needsUpdate = true
			prevCameraMatrix.current.copy(camera.matrixWorld)
			prevSunDir.current.copy(lightDir.current)
			prevSunColor.current = sunColor
			prevShadowVersion.current = shadowVersion
		}
	})

	return null
}

export default Sun
