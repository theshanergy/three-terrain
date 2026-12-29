import { useMemo, useRef, useEffect } from 'react'
import { useLoader, useFrame, useThree } from '@react-three/fiber'
import {
	MathUtils,
	TextureLoader,
	RepeatWrapping,
	ClampToEdgeWrapping,
	LinearFilter,
	HalfFloatType,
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

import { DETAIL_BLEND_START, DETAIL_BLEND_END, MIRROR_RANGE } from '../config/renderer'
import { disposeWithContext } from '../utils/contextRecovery'
import useTerrainStore from '../store/terrainStore'
import { getLighting, weatherFrame } from '../store/environmentStore'
import { WIND_ALOFT_DIR } from '../utils/environment/windField'
import { getMeadowNoiseTexture } from '../utils/grass/meadowNoiseTexture'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'

import atlasVert from '../shaders/terrain/atlas.vert.glsl?raw'
import atlasFrag from '../shaders/terrain/atlas.frag.glsl?raw'
import waterVert from '../shaders/water/water.vert.glsl?raw'
import waterFragTemplate from '../shaders/water/water.frag.glsl?raw'

const WAVES = [
	{ direction: 9, steepness: 0.065, wavelength: 79 },
	{ direction: 34, steepness: 0.086, wavelength: 36 },
	{ direction: -27, steepness: 0.079, wavelength: 19 },
]
const waveUniform = (w) =>
	new Vector4(Math.sin((w.direction * Math.PI) / 180), Math.cos((w.direction * Math.PI) / 180), w.steepness, w.wavelength)

const useWaterMaterial = (heightAtlasTexture, {
	normalAtlasTexture, macroHeightTexture, macroShadowTexture, macroShadowRect,
	nearestWaterRef, waterMeshRef, cullTerrainForCameraRef,
}) => {
	const { gl, scene, camera } = useThree()

	const waterNormals = useLoader(TextureLoader, '/assets/images/ground/water_normal.jpg')
	useEffect(() => {
		if (waterNormals) {
			waterNormals.wrapS = waterNormals.wrapT = RepeatWrapping
			waterNormals.anisotropy = 4
			waterNormals.needsUpdate = true
		}
	}, [waterNormals])

	const reflectionRefs = useRef(null)
	if (!reflectionRefs.current) {
		const renderTarget = new WebGLRenderTarget(512, 512, {
			type: HalfFloatType,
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
			frameCounter: 0,
		}
	}

	const waterMaterial = useMemo(() => {
		if (!heightAtlasTexture) return null
		const refs = reflectionRefs.current
		const state = useTerrainStore.getState()
		const initLighting = getLighting()

		const fragSrc = waterFragTemplate
			.replace('%%ATLAS%%', atlasFrag)
			.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
			.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL)

		const mat = new ShaderMaterial({
			defines: { DETAIL_BLEND_START, DETAIL_BLEND_END, LOCAL_FETCH: !!macroHeightTexture },
			uniforms: {
				uMacroHeight: { value: macroHeightTexture },
				uMacroShadow: { value: macroShadowTexture },
				uMacroRect: { value: macroShadowRect },
				uSurfaceAtlas: { value: normalAtlasTexture },
				uWind: { value: WIND_ALOFT_DIR },
				uWindSpeed: { value: 0 },
				uRain: { value: 0 },
				uHeightmapAtlas: { value: heightAtlasTexture },
				uMeadowNoise: { value: getMeadowNoiseTexture() },
				uTerrainHeightScale: { value: state.terrainHeightScale },
				uWaterLevel: { value: state.waterHeight * state.terrainHeightScale },
				uMirrorLevel: { value: 0 },
				normalSampler: { value: waterNormals },
				mirrorSampler: { value: refs.renderTarget.texture },
				textureMatrix: { value: refs.textureMatrix },
				time: { value: 0 },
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
				uMirrorRange: { value: MIRROR_RANGE },
				...AP_UNIFORMS,
			},
			vertexShader: waterVert.replace('%%ATLAS%%', atlasVert),
			fragmentShader: fragSrc,
			side: FrontSide,
			transparent: true,
			// Write the visible surface for temporal reprojection and rain.
			depthWrite: true,
			polygonOffset: true,
			polygonOffsetFactor: -1,
			polygonOffsetUnits: -2,
		})
		Object.assign(mat.uniforms, AP_UNIFORMS, { uHazeDensity: hazeDensityUniform })
		return mat
	}, [waterNormals, heightAtlasTexture, normalAtlasTexture, macroHeightTexture, macroShadowTexture, macroShadowRect])

	useEffect(() => {
		if (!waterMaterial) return
		const reset = () => { waterMaterial.uniforms.uMirrorValid.value = 0 }
		gl.domElement.addEventListener('webglcontextrestored', reset)
		return () => {
			gl.domElement.removeEventListener('webglcontextrestored', reset)
			waterMaterial.dispose()
		}
	}, [gl, waterMaterial])
	useEffect(() => disposeWithContext(gl, reflectionRefs.current.renderTarget), [gl])

	useFrame((_, delta) => {
		if (!waterMaterial || gl.getContext().isContextLost()) return

		const refs = reflectionRefs.current
		const u = waterMaterial.uniforms
		const state = useTerrainStore.getState()
		const { level: waterLevel, distance: nearest } = nearestWaterRef.current
		const lighting = getLighting()
		const weather = weatherFrame.atmosphere
		const sunScale = lighting.lightIntensity * weather.sunScale

		u.uTerrainHeightScale.value = state.terrainHeightScale
		u.uWaterLevel.value = state.waterHeight * state.terrainHeightScale
		if (u.uMirrorLevel.value !== waterLevel) u.uMirrorValid.value = 0
		u.uMirrorLevel.value = waterLevel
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
		u.uWindSpeed.value = weatherFrame.windSpeed
		u.uRain.value = weather.rain
		u.time.value += Math.min(delta, 0.1)

		const cameraWorldPosition = refs.cameraWorldPosition
		cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld)
		u.eye.value.copy(cameraWorldPosition)

		const degraded = state.performanceDegraded
		const distanceToWater = cameraWorldPosition.y - waterLevel
		const ceiling = degraded ? 900 : 1500
		if (nearest >= MIRROR_RANGE || distanceToWater <= 0.0 || distanceToWater >= ceiling) {
			u.uMirrorValid.value = 0.0
			return
		}

		const mirrorFade = 1 - MathUtils.smoothstep(distanceToWater, 0.65 * ceiling, ceiling)
		refs.frameCounter++
		const cameraMoved = !refs.prevCamMatrix.equals(camera.matrixWorld)
		const now = camera.matrixWorld.elements
		const old = refs.prevCamMatrix.elements
		// Reproject the last reflected scene between updates. A distant
		// sliver of water has much less parallax than a nearby pool.
		const far = nearest > 365
		const distant = nearest > 950
		const jumped = Math.abs(now[12] - old[12]) + Math.abs(now[13] - old[13]) + Math.abs(now[14] - old[14]) > Math.max(15, nearest * 0.055) ||
			now[8] * old[8] + now[9] * old[9] + now[10] * old[10] < 0.998
		const sunMoved = !refs.prevSunDir.equals(lighting.lightDirection)
		const movingInterval = distant ? 12 : far ? 6 : 2
		const interval = (cameraMoved ? movingInterval : 12) * (degraded ? 2 : 1)
		if (u.uMirrorValid.value > 0 && !jumped && !sunMoved && refs.frameCounter % interval !== 0) {
			u.uMirrorValid.value = mirrorFade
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
		// Overscan for ripples and camera movement between updates. A screen-space
		// fade here would brighten the reflected shoreline at both frame edges.
		mirrorCamera.fov = 360 / Math.PI * Math.atan(1.16 * Math.tan(camera.fov * Math.PI / 360))
		mirrorCamera.aspect = camera.aspect
		mirrorCamera.updateMatrixWorld()
		mirrorCamera.updateProjectionMatrix()

		textureMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
		textureMatrix.multiply(mirrorCamera.projectionMatrix)
		textureMatrix.multiply(mirrorCamera.matrixWorldInverse)

		// Cover the last filtered texel at the waterline. Clipping exactly
		// at the datum exposes the sky between the bank and its reflection.
		mirrorWorldPosition.y -= Math.min(1.8, distanceToWater * 0.21)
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
		mirrorCamera.projectionMatrixInverse.copy(mirrorCamera.projectionMatrix).invert()

		// Even nearby water reflects the distant mountain skyline. Leave the
		// camera far plane intact for the sky, but limit terrain submissions.
		const mirrorMaxDist = degraded ? 12000 : 18000
		const cullTerrain = cullTerrainForCameraRef.current

		const currentRenderTarget = gl.getRenderTarget()
		const currentXrEnabled = gl.xr.enabled
		const currentShadowAutoUpdate = gl.shadowMap.autoUpdate
		gl.getClearColor(refs.clearColor)
		const currentClearAlpha = gl.getClearAlpha()

		const waterMesh = waterMeshRef.current
		const prevWaterVisible = waterMesh ? waterMesh.visible : false
		try {
			cullTerrain?.(mirrorCamera, mirrorMaxDist)
			if (waterMesh) waterMesh.visible = false
			gl.xr.enabled = false
			gl.shadowMap.autoUpdate = false
			gl.setRenderTarget(renderTarget)
			gl.state.buffers.depth.setMask(true)
			gl.setClearColor(lighting.clearColor, 1.0)
			gl.clear(true, true, false)
			gl.render(scene, mirrorCamera)
		} finally {
			if (waterMesh) waterMesh.visible = prevWaterVisible
			gl.xr.enabled = currentXrEnabled
			gl.shadowMap.autoUpdate = currentShadowAutoUpdate
			gl.setClearColor(refs.clearColor, currentClearAlpha)
			gl.setRenderTarget(currentRenderTarget)
			cullTerrain?.(camera)
			if (camera.viewport !== undefined) gl.state.viewport(camera.viewport)
		}

		u.uMirrorValid.value = mirrorFade
		refs.prevCamMatrix.copy(camera.matrixWorld)
		refs.prevSunDir.copy(lighting.lightDirection)
	})

	return waterMaterial
}

export default useWaterMaterial
