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
import { getLighting, weatherFrame } from '../store/environmentStore'
import { getMeadowNoiseTexture } from '../utils/grass/meadowNoiseTexture'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'

import waterVert from '../shaders/water/water.vert.glsl?raw'
import waterFragTemplate from '../shaders/water/water.frag.glsl?raw'

const WAVES = [
	{ direction: 0, steepness: 0.15, wavelength: 100 },
	{ direction: 30, steepness: 0.15, wavelength: 50 },
	{ direction: 60, steepness: 0.15, wavelength: 25 },
]
const waveUniform = (w) =>
	new Vector4(Math.sin((w.direction * Math.PI) / 180), Math.cos((w.direction * Math.PI) / 180), w.steepness, w.wavelength)

const useWaterMaterial = (heightAtlasTexture, { waterVisibleRef, waterMeshRef, cullTerrainForCameraRef }) => {
	const { gl, scene, camera } = useThree()

	const waterNormals = useLoader(TextureLoader, '/assets/images/ground/water_normal.jpg')
	useEffect(() => {
		if (waterNormals) {
			waterNormals.wrapS = waterNormals.wrapT = RepeatWrapping
		}
	}, [waterNormals])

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

	const waterMaterial = useMemo(() => {
		if (!heightAtlasTexture) return null
		const refs = reflectionRefs.current
		const state = useTerrainStore.getState()
		const initLighting = getLighting()

		const fragSrc = waterFragTemplate
			.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
			.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL)

		const mat = new ShaderMaterial({
			uniforms: {
				uHeightmapAtlas: { value: heightAtlasTexture },
				uMeadowNoise: { value: getMeadowNoiseTexture() },
				uTerrainHeightScale: { value: state.terrainHeightScale },
				uWaterLevel: { value: state.waterHeight * state.terrainHeightScale },
				normalSampler: { value: waterNormals },
				mirrorSampler: { value: refs.renderTarget.texture },
				textureMatrix: { value: refs.textureMatrix },
				time: { value: 0 },
				size: { value: 10.0 },
				distortionScale: { value: 8.0 },
				sunColor: { value: initLighting.lightColor.clone() },
				sunDirection: { value: initLighting.lightDirection.clone() },
				eye: { value: new Vector3() },
				uCamPos: { value: new Vector3() },
				waterColor: { value: new Color(state.waterColor) },
				skyColor: { value: new Color(initLighting.zenithRadiance.x, initLighting.zenithRadiance.y, initLighting.zenithRadiance.z) },
				skyHorizonColor: { value: initLighting.horizonRadiance.clone() },
				uNightSky: { value: initLighting.nightSky.clone() },
				uHazeDensity: hazeDensityUniform,
				waveA: { value: waveUniform(WAVES[0]) },
				waveB: { value: waveUniform(WAVES[1]) },
				waveC: { value: waveUniform(WAVES[2]) },
				shorelineDepthThreshold: { value: state.waterShorelineDepthThreshold },
				shallowDepthThreshold: { value: state.waterShallowDepthThreshold },
				maxVisibleDepth: { value: state.waterMaxVisibleDepth },
				edgeFadeDistance: { value: state.waterEdgeFadeDistance },
				uMirrorValid: { value: 0.0 },
				...AP_UNIFORMS,
			},
			vertexShader: waterVert,
			fragmentShader: fragSrc,
			side: FrontSide,
			transparent: true,
			depthWrite: false,
			polygonOffset: true,
			polygonOffsetFactor: -1,
			polygonOffsetUnits: -2,
		})
		Object.assign(mat.uniforms, AP_UNIFORMS, { uHazeDensity: hazeDensityUniform })
		return mat
	}, [waterNormals, heightAtlasTexture])

	useEffect(() => () => waterMaterial?.dispose(), [waterMaterial])
	useEffect(() => () => reflectionRefs.current?.renderTarget?.dispose(), [])

	useFrame((_, delta) => {
		if (!waterMaterial) return

		const refs = reflectionRefs.current
		const u = waterMaterial.uniforms
		const state = useTerrainStore.getState()
		const waterLevel = state.waterHeight * state.terrainHeightScale
		const lighting = getLighting()
		const weather = weatherFrame.atmosphere
		const sunScale = lighting.lightIntensity * weather.sunScale

		u.uTerrainHeightScale.value = state.terrainHeightScale
		u.uWaterLevel.value = waterLevel
		u.sunDirection.value.copy(lighting.lightDirection)
		u.sunColor.value.copy(lighting.lightColor).multiplyScalar(sunScale)
		u.waterColor.value.set(state.waterColor)
		const skyDim = 1 - weather.rain * 0.45
		u.skyColor.value.setRGB(
			lighting.zenithRadiance.x * skyDim,
			lighting.zenithRadiance.y * skyDim,
			lighting.zenithRadiance.z * skyDim,
		)
		u.skyHorizonColor.value.copy(lighting.horizonRadiance).multiplyScalar(skyDim)
		u.uNightSky.value.copy(lighting.nightSky)
		u.shorelineDepthThreshold.value = state.waterShorelineDepthThreshold
		u.shallowDepthThreshold.value = state.waterShallowDepthThreshold
		u.maxVisibleDepth.value = state.waterMaxVisibleDepth
		u.edgeFadeDistance.value = state.waterEdgeFadeDistance
		u.time.value += Math.min(delta, 0.1)

		const cameraWorldPosition = refs.cameraWorldPosition
		cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld)
		u.eye.value.copy(cameraWorldPosition)

		const degraded = state.performanceDegraded
		const distanceToWater = cameraWorldPosition.y - waterLevel
		if (!waterVisibleRef.current || distanceToWater <= 0.0 || distanceToWater > (degraded ? 900 : 1500)) {
			u.uMirrorValid.value = 0.0
			return
		}

		refs.frameCounter++
		const cameraMoved = !refs.prevCamMatrix.equals(camera.matrixWorld)
		const sunMoved = !refs.prevSunDir.equals(lighting.lightDirection)
		const interval = degraded
			? (cameraMoved || sunMoved ? 4 : 20)
			: (cameraMoved || sunMoved ? 2 : 12)
		if (refs.hasRenderedOnce && refs.frameCounter % interval !== 0) {
			return
		}

		const pixelRatio = gl.getPixelRatio()
		const rtScale = degraded ? 0.35 : 0.55
		const rawW = gl.domElement.clientWidth * pixelRatio * rtScale
		const rawH = gl.domElement.clientHeight * pixelRatio * rtScale
		const maxDim = degraded ? 512 : 1024
		const cap = Math.max(rawW, rawH) > maxDim ? maxDim / Math.max(rawW, rawH) : 1
		const targetWidth = Math.max(64, Math.floor(rawW * cap))
		const targetHeight = Math.max(64, Math.floor(rawH * cap))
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

		textureMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
		textureMatrix.multiply(mirrorCamera.projectionMatrix)
		textureMatrix.multiply(mirrorCamera.matrixWorldInverse)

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

		// Planar reflections fade out by 7.5km; cull distant horizon terrain from the mirror pass
		// while keeping mirrorCamera.far === camera.far so the Sky dome is never clipped.
		const mirrorMaxDist = degraded ? 12000 : 18000
		const cullTerrain = cullTerrainForCameraRef.current
		if (cullTerrain) cullTerrain(mirrorCamera, mirrorMaxDist)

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
		gl.setClearColor(lighting.clearColor, 1.0)
		gl.clear(true, true, false)

		gl.render(scene, mirrorCamera)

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
		refs.prevSunDir.copy(lighting.lightDirection)
	})

	return waterMaterial
}

export default useWaterMaterial
