import { useRef, useEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Matrix4, Vector3 } from 'three'
import { CSM } from 'three/examples/jsm/csm/CSM.js'

import { SKY } from '../config/environment'
import { getLighting, weatherFrame } from '../store/environmentStore'
import useTerrainStore from '../store/terrainStore'

// Allocate roughly 6 cm per near-cascade texel at 16:9. The default practical
// split spends that map on a 370 m frustum and loses individual branch shadows.
function shadowSplits(count, near, far, target) {
	target.push(60 / far, 330 / far, 1)
}

/**
 * Cascaded Shadow Maps (CSM) directional light driven by the physically-based
 * atmosphere lighting rig. When performanceDegraded is active (shadows disabled),
 * switches to a single lightweight DirectionalLight to eliminate shadow VRAM,
 * CSM frustum updates, and multi-light fragment loop overhead.
 */
const Sun = () => {
	const scene = useThree((state) => state.scene)
	const camera = useThree((state) => state.camera)
	const gl = useThree((state) => state.gl)
	const performanceDegraded = useTerrainStore((state) => state.performanceDegraded)
	const setCSM = useTerrainStore((state) => state.setCSM)

	const csmRef = useRef(null)
	const fallbackLightRef = useRef(null)
	const lightDir = useRef(new Vector3())
	const prevCameraMatrix = useRef(new Matrix4())
	const prevProjection = useRef(new Matrix4())
	const prevLightDir = useRef(new Vector3())
	const prevShadowVersion = useRef(-1)

	useEffect(() => {
		if (performanceDegraded) {
			setCSM(null)
			return undefined
		}

		const lighting = getLighting()
		const initialIntensity = SKY.sunIntensity * lighting.lightIntensity * weatherFrame.atmosphere.sunScale

		const csm = new CSM({
			camera,
			parent: scene,
			cascades: 3,
			maxFar: 2200,
			mode: 'custom',
			customSplitsCallback: shadowSplits,
			shadowMapSize: 2048,
			lightDirection: lighting.lightDirection.clone().negate().normalize(),
			lightIntensity: initialIntensity,
			lightNear: 0.1,
			lightFar: 5500,
			shadowBias: 0.000001,
			lightMargin: 600,
		})
		csm.fade = true
		csm.updateFrustums()
		prevProjection.current.copy(camera.projectionMatrix)

		for (const [index, light] of csm.lights.entries()) {
			light.shadow.normalBias = [0.045, 0.14, 0.34][index]
			light.shadow.radius = [1.45, 1.05, 0.72][index]
			light.color.copy(lighting.lightColor)
			light.intensity = initialIntensity
			light.visible = initialIntensity > 0.005
		}

		csm.update()
		csmRef.current = csm
		setCSM(csm)

		const reset = () => {
			gl.shadowMap.autoUpdate = false
			gl.shadowMap.needsUpdate = true
			prevShadowVersion.current = -1
		}
		reset()
		gl.domElement.addEventListener('webglcontextrestored', reset)
		return () => {
			gl.domElement.removeEventListener('webglcontextrestored', reset)
			gl.shadowMap.autoUpdate = true
			csm.remove()
			csm.dispose()
			for (const light of csm.lights) light.dispose()
			csmRef.current = null
			setCSM(null)
		}
	}, [scene, camera, gl, performanceDegraded, setCSM])

	useFrame(() => {
		const lighting = getLighting()
		const effectiveIntensity = SKY.sunIntensity * lighting.lightIntensity * weatherFrame.atmosphere.sunScale
		const visible = effectiveIntensity > 0.005

		const csm = csmRef.current
		if (!csm) {
			const light = fallbackLightRef.current
			if (!light) return
			light.color.copy(lighting.lightColor)
			light.intensity = effectiveIntensity
			light.visible = visible
			light.position.copy(lighting.lightDirection).multiplyScalar(1000)
			return
		}

		for (const light of csm.lights) {
			light.color.copy(lighting.lightColor)
			light.intensity = effectiveIntensity
			light.visible = visible
		}
		if (!visible) return

		camera.updateMatrixWorld()
		lightDir.current.copy(lighting.lightDirection).negate().normalize()
		const { shadowVersion } = useTerrainStore.getState()
		// This runs before the sub-pixel AA offset is applied and covers
		// changes to aspect ratio, zoom and the altitude-dependent near plane.
		const projectionChanged = !prevProjection.current.equals(camera.projectionMatrix)
		if (projectionChanged) {
			csm.updateFrustums()
			prevProjection.current.copy(camera.projectionMatrix)
		}
		const camChanged = projectionChanged || !prevCameraMatrix.current.equals(camera.matrixWorld)
		const lightDirChanged = !prevLightDir.current.equals(lightDir.current)
		const castersChanged = prevShadowVersion.current !== shadowVersion

		if (!camChanged && !lightDirChanged && !castersChanged) return

		if (camChanged || lightDirChanged) {
			csm.lightDirection.copy(lightDir.current)
			csm.update()
			prevCameraMatrix.current.copy(camera.matrixWorld)
			prevLightDir.current.copy(lightDir.current)
		}

		prevShadowVersion.current = shadowVersion
		gl.shadowMap.needsUpdate = true
	})

	if (!performanceDegraded) return null
	return <directionalLight ref={fallbackLightRef} castShadow={false} />
}

export default Sun
