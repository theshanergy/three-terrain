import { useMemo, useRef, useEffect } from 'react'
import { useLoader, useFrame, useThree } from '@react-three/fiber'
import {
	TextureLoader,
	RepeatWrapping,
	ClampToEdgeWrapping,
	LinearFilter,
	ShaderMaterial,
	Color,
	Vector3,
	Matrix4,
	Plane,
	Vector4,
	PerspectiveCamera,
	WebGLRenderTarget,
	FrontSide,
} from 'three'

import useTerrainStore from '../store/terrainStore'
import { computeFogDensity } from '../utils/uniforms'

import waterVert from '../shaders/water/water.vert.glsl?raw'
import waterFrag from '../shaders/water/water.frag.glsl' // vite-plugin-glsl resolves #include "../atmosphere.glsl"

// Gerstner wave parameters (pre-calculated for shader uniforms)
const WAVES = [
	{ direction: 0, steepness: 0.15, wavelength: 100 },
	{ direction: 30, steepness: 0.15, wavelength: 50 },
	{ direction: 60, steepness: 0.15, wavelength: 25 },
]
const waveUniform = (w) => new Vector4(Math.sin((w.direction * Math.PI) / 180), Math.cos((w.direction * Math.PI) / 180), w.steepness, w.wavelength)

/**
 * Creates ONE live-uniform ShaderMaterial for GPU-instanced water and manages
 * an on-demand planar reflection pass that automatically skips rendering whenever
 * no water tiles are visible in the camera frustum.
 *
 * @param {Texture|null} heightAtlasTexture
 * @param {Object} options
 * @param {React.MutableRefObject<boolean>} options.waterVisibleRef
 * @param {React.MutableRefObject<Mesh|null>} options.waterMeshRef
 * @param {React.MutableRefObject<Function|null>} options.cullTerrainForCameraRef
 */
const useWaterMaterial = (heightAtlasTexture, { waterVisibleRef, waterMeshRef, cullTerrainForCameraRef }) => {
	const { gl, scene, camera } = useThree()

	const waterNormals = useLoader(TextureLoader, '/assets/images/ground/water_normal.jpg')
	useEffect(() => {
		if (waterNormals) {
			waterNormals.wrapS = waterNormals.wrapT = RepeatWrapping
		}
	}, [waterNormals])

	// Reflection render target + scratch math objects (zero per-frame allocations)
	const reflectionRefs = useRef(null)
	if (!reflectionRefs.current) {
		const renderTarget = new WebGLRenderTarget(512, 512, {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: ClampToEdgeWrapping,
			wrapT: ClampToEdgeWrapping,
		})
		reflectionRefs.current = {
			renderTarget,
			mirrorCamera: new PerspectiveCamera(),
			textureMatrix: new Matrix4(),
			mirrorWorldPosition: new Vector3(),
			cameraWorldPosition: new Vector3(),
			normal: new Vector3(0, 1, 0),
			view: new Vector3(),
			target: new Vector3(),
			lookAtPosition: new Vector3(),
			rotationMatrix: new Matrix4(),
			mirrorPlane: new Plane(),
			clipPlane: new Vector4(),
			q: new Vector4(),
			rtWidth: 0,
			rtHeight: 0,
			clearColor: new Color(),
			prevCamMatrix: new Matrix4(),
			prevSunDir: new Vector3(),
			hasRenderedOnce: false,
			frameCounter: 0,
		}
	}

	// Single permanent ShaderMaterial — all water/environment controls update uniforms live (0 recompiles)
	const waterMaterial = useMemo(() => {
		if (!heightAtlasTexture) return null
		const refs = reflectionRefs.current
		const state = useTerrainStore.getState()

		return new ShaderMaterial({
			uniforms: {
				uHeightmapAtlas: { value: heightAtlasTexture },
				uTerrainHeightScale: { value: state.terrainHeightScale },
				uWaterLevel: { value: state.waterHeight * state.terrainHeightScale },
				normalSampler: { value: waterNormals },
				mirrorSampler: { value: refs.renderTarget.texture },
				textureMatrix: { value: refs.textureMatrix },
				time: { value: 0 },
				size: { value: 10.0 },
				distortionScale: { value: 8.0 },
				sunColor: { value: new Color(state.sunColor) },
				sunDirection: { value: state.sunDirection.clone() },
				eye: { value: new Vector3() },
				waterColor: { value: new Color(state.waterColor) },
				skyColor: { value: new Color(state.skyColorZenith) },
				skyHorizonColor: { value: new Color(state.skyColorHorizon) },
				fogDensity: { value: computeFogDensity(state.viewRange, state.rootSize) },
				waveA: { value: waveUniform(WAVES[0]) },
				waveB: { value: waveUniform(WAVES[1]) },
				waveC: { value: waveUniform(WAVES[2]) },
				shorelineDepthThreshold: { value: state.waterShorelineDepthThreshold },
				shallowDepthThreshold: { value: state.waterShallowDepthThreshold },
				maxVisibleDepth: { value: state.waterMaxVisibleDepth },
				edgeFadeDistance: { value: state.waterEdgeFadeDistance },
				uMirrorValid: { value: 0.0 },
			},
			vertexShader: waterVert,
			fragmentShader: waterFrag,
			side: FrontSide,
			transparent: true,
			depthWrite: false,
		})
	}, [waterNormals, heightAtlasTexture])

	useEffect(() => {
		return () => {
			waterMaterial?.dispose()
		}
	}, [waterMaterial])

	useEffect(() => {
		return () => {
			reflectionRefs.current?.renderTarget?.dispose()
		}
	}, [])

	// Animate water, sync live uniforms, and render on-demand planar reflections
	useFrame((_, delta) => {
		if (!waterMaterial) return

		const refs = reflectionRefs.current
		const u = waterMaterial.uniforms
		const state = useTerrainStore.getState()
		const waterLevel = state.waterHeight * state.terrainHeightScale

		// Live-sync all water and environment uniforms (zero material recreation)
		u.uTerrainHeightScale.value = state.terrainHeightScale
		u.uWaterLevel.value = waterLevel
		u.sunDirection.value.copy(state.sunDirection)
		u.sunColor.value.set(state.sunColor)
		u.waterColor.value.set(state.waterColor)
		u.skyColor.value.set(state.skyColorZenith)
		u.skyHorizonColor.value.set(state.skyColorHorizon)
		u.fogDensity.value = computeFogDensity(state.viewRange, state.rootSize)
		u.shorelineDepthThreshold.value = state.waterShorelineDepthThreshold
		u.shallowDepthThreshold.value = state.waterShallowDepthThreshold
		u.maxVisibleDepth.value = state.waterMaxVisibleDepth
		u.edgeFadeDistance.value = state.waterEdgeFadeDistance
		u.time.value += Math.min(delta, 0.1)

		const cameraWorldPosition = refs.cameraWorldPosition
		cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld)
		u.eye.value.copy(cameraWorldPosition)

		// Skip reflection pass entirely when no water is visible in frustum,
		// camera is underwater, or camera is too high above water
		const distanceToWater = cameraWorldPosition.y - waterLevel
		if (!waterVisibleRef.current || distanceToWater <= 0.0 || distanceToWater > 1500) {
			u.uMirrorValid.value = 0.0
			return
		}

		// Adaptive refresh: every 2 frames during camera/sun motion, every 6 frames when stationary
		refs.frameCounter++
		const cameraMoved = !refs.prevCamMatrix.equals(camera.matrixWorld)
		const sunMoved = !refs.prevSunDir.equals(state.sunDirection)
		const interval = cameraMoved || sunMoved ? 2 : 6
		if (refs.hasRenderedOnce && refs.frameCounter % interval !== 0) {
			return
		}

		// Resize reflection target on viewport change (0.6x for crisp coastal silhouettes)
		const pixelRatio = gl.getPixelRatio()
		const targetWidth = Math.max(64, Math.floor(gl.domElement.clientWidth * pixelRatio * 0.6))
		const targetHeight = Math.max(64, Math.floor(gl.domElement.clientHeight * pixelRatio * 0.6))
		if (refs.rtWidth !== targetWidth || refs.rtHeight !== targetHeight) {
			refs.renderTarget.setSize(targetWidth, targetHeight)
			refs.rtWidth = targetWidth
			refs.rtHeight = targetHeight
		}

		const {
			renderTarget,
			mirrorCamera,
			textureMatrix,
			mirrorWorldPosition,
			normal,
			view,
			target,
			lookAtPosition,
			rotationMatrix,
			mirrorPlane,
			clipPlane,
			q,
		} = refs

		mirrorWorldPosition.set(cameraWorldPosition.x, waterLevel, cameraWorldPosition.z)
		normal.set(0, 1, 0)

		view.subVectors(mirrorWorldPosition, cameraWorldPosition)
		if (view.dot(normal) > 0) {
			u.uMirrorValid.value = 0.0
			return
		}

		// Reflect camera position and look target across the water plane
		view.reflect(normal).negate().add(mirrorWorldPosition)

		rotationMatrix.extractRotation(camera.matrixWorld)
		lookAtPosition.set(0, 0, -1).applyMatrix4(rotationMatrix).add(cameraWorldPosition)
		target.subVectors(mirrorWorldPosition, lookAtPosition).reflect(normal).negate().add(mirrorWorldPosition)

		mirrorCamera.position.copy(view)
		mirrorCamera.up.set(0, 1, 0).applyMatrix4(rotationMatrix).reflect(normal)
		mirrorCamera.lookAt(target)

		mirrorCamera.far = camera.far
		mirrorCamera.near = camera.near
		mirrorCamera.fov = camera.fov
		mirrorCamera.aspect = camera.aspect
		mirrorCamera.updateMatrixWorld()
		mirrorCamera.updateProjectionMatrix()

		// Projective texture matrix (uses unclipped projection)
		textureMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
		textureMatrix.multiply(mirrorCamera.projectionMatrix)
		textureMatrix.multiply(mirrorCamera.matrixWorldInverse)

		// Oblique near-plane clipping along water surface
		mirrorPlane.setFromNormalAndCoplanarPoint(normal, mirrorWorldPosition)
		mirrorPlane.applyMatrix4(mirrorCamera.matrixWorldInverse)
		clipPlane.set(mirrorPlane.normal.x, mirrorPlane.normal.y, mirrorPlane.normal.z, mirrorPlane.constant)

		const elements = mirrorCamera.projectionMatrix.elements
		q.x = (Math.sign(clipPlane.x) + elements[8]) / elements[0]
		q.y = (Math.sign(clipPlane.y) + elements[9]) / elements[5]
		q.z = -1
		q.w = (1 + elements[10]) / elements[14]
		clipPlane.multiplyScalar(2 / clipPlane.dot(q))
		elements[2] = clipPlane.x
		elements[6] = clipPlane.y
		elements[10] = clipPlane.z + 1
		elements[14] = clipPlane.w

		// Cull GPU-instanced terrain specifically for mirrorCamera so reflected peaks aren't clipped
		const cullTerrain = cullTerrainForCameraRef.current
		if (cullTerrain) cullTerrain(mirrorCamera)

		const currentRenderTarget = gl.getRenderTarget()
		const currentXrEnabled = gl.xr.enabled
		const currentShadowAutoUpdate = gl.shadowMap.autoUpdate
		gl.getClearColor(refs.clearColor)
		const currentClearAlpha = gl.getClearAlpha()

		const waterMesh = waterMeshRef.current
		const prevWaterVisible = waterMesh ? waterMesh.visible : false
		if (waterMesh) waterMesh.visible = false

		gl.xr.enabled = false
		gl.shadowMap.autoUpdate = false
		gl.setRenderTarget(renderTarget)
		gl.state.buffers.depth.setMask(true)
		gl.setClearColor(u.skyHorizonColor.value, 1.0)
		gl.clear(true, true, false)

		gl.render(scene, mirrorCamera)

		// Restore renderer state and re-cull terrain for main camera
		if (waterMesh) waterMesh.visible = prevWaterVisible
		gl.xr.enabled = currentXrEnabled
		gl.shadowMap.autoUpdate = currentShadowAutoUpdate
		gl.setClearColor(refs.clearColor, currentClearAlpha)
		gl.setRenderTarget(currentRenderTarget)

		if (cullTerrain) cullTerrain(camera)

		const viewport = camera.viewport
		if (viewport !== undefined) {
			gl.state.viewport(viewport)
		}

		u.uMirrorValid.value = 1.0
		refs.hasRenderedOnce = true
		refs.prevCamMatrix.copy(camera.matrixWorld)
		refs.prevSunDir.copy(state.sunDirection)
	})

	return waterMaterial
}

export default useWaterMaterial
