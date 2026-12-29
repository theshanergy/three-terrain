import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import { useGLTF } from '@react-three/drei'
import {
	Color, DynamicDrawUsage, Frustum, InstancedBufferAttribute, InstancedMesh,
	Matrix4, Object3D, ShaderMaterial, Sphere, Vector3,
} from 'three'

import { NO_REFLECTION_LAYER } from '../config/renderer'
import { useTerrainContext } from '../context/TerrainContext'
import { getLighting, weatherFrame } from '../store/environmentStore'
import useTerrainStore from '../store/terrainStore'
import { smoothstep } from '../utils/math'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { WIND_ALOFT_DIR } from '../utils/environment/windField'
import { CAPACITY, RANGE, REACH, createTerritories, flightPose, soaringWeather } from '../utils/wildlife/flight'
import { hawkGeometry } from '../utils/wildlife/hawkGeometry'
import vertexShader from '../shaders/wildlife/hawk.vert.glsl?raw'
import fragment from '../shaders/wildlife/hawk.frag.glsl?raw'

const MODEL = '/assets/models/environment/hawk.glb'

function createHawks(scene, macroShadowTexture, macroShadowRect) {
	const { geometry, map, bodyIndices } = hawkGeometry(scene)
	const flight = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4)
	geometry.setAttribute('aFlight', flight.setUsage(DynamicDrawUsage))
	const bounce = new Color()
	const material = new ShaderMaterial({
		defines: { USE_MACRO_SHADOW: !!macroShadowTexture },
		uniforms: {
			...AP_UNIFORMS,
			uPlumage: { value: map },
			uHazeDensity: hazeDensityUniform,
			uBounceColor: { value: bounce },
			uMacroShadow: { value: macroShadowTexture },
			uMacroShadowRect: { value: macroShadowRect },
		},
		vertexShader,
		fragmentShader: fragment
			.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
			.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL),
		transparent: true,
	})

	const mesh = new InstancedMesh(geometry, material, CAPACITY)
	mesh.name = 'Red-tailed hawks'
	mesh.layers.set(NO_REFLECTION_LAYER)
	mesh.frustumCulled = false
	mesh.instanceMatrix.setUsage(DynamicDrawUsage)
	mesh.count = 0
	mesh.visible = false
	const territories = createTerritories()
	const bounds = new Sphere(new Vector3(), 1)
	const matrix = new Matrix4()
	const frustum = new Frustum()
	const bird = new Object3D()
	const tint = new Color()
	const pose = {}

	function update(camera, terrain) {
		const { time, atmosphere, windSpeed } = weatherFrame
		const { sunDirection, bounceColor } = getLighting()
		const activity = soaringWeather(sunDirection.y, atmosphere.rain, windSpeed)
		mesh.visible = false
		mesh.count = 0
		if (!terrain.coreReady || activity <= 0) return
		const { worldSeed, performanceDegraded } = useTerrainStore.getState()
		const eye = camera.position
		const routes = territories(eye, terrain, worldSeed)
		const range = performanceDegraded ? RANGE * 0.74 : RANGE
		const maxRangeSq = (range + REACH) ** 2
		const wind = Math.min(4, windSpeed * 0.68)
		frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
		let count = 0
		let close = false
		for (const r of routes) {
			if (Math.abs(r.floor - eye.y) > range + 50) continue
			if ((r.x - eye.x) ** 2 + (r.z - eye.z) ** 2 > maxRangeSq) continue
			flightPose(pose, r, time, WIND_ALOFT_DIR.x * wind, WIND_ALOFT_DIR.y * wind)
			bounds.center.set(pose.x, pose.y, pose.z)
			if (!frustum.intersectsSphere(bounds)) continue
			const distance = eye.distanceTo(bounds.center)
			if (distance >= range || distance <= 2) continue
			const fade = activity * smoothstep(2, 7, distance) * (1 - smoothstep(0.53 * range, range, distance))
			bird.position.copy(bounds.center)
			bird.rotation.set(pose.pitch, pose.yaw, pose.bank, 'YXZ')
			bird.scale.setScalar(r.span)
			bird.updateMatrix()
			mesh.setMatrixAt(count, bird.matrix)
			mesh.setColorAt(count, tint.setRGB(0.64 + 0.54 * r.tint, 0.66 + 0.32 * r.tint, 0.72 + 0.17 * r.tint))
			flight.setXYZW(count++, pose.shoulder, pose.wrist, pose.fan, fade)
			if (distance < 48) close = true
		}
		mesh.count = count
		if (!count) return
		bounce.copy(bounceColor).multiplyScalar(atmosphere.envScale)
		// The tucked feet are 62% of all source triangles, but subpixel
		// beyond a close pass. Both ranges use the original detailed body.
		geometry.setDrawRange(0, close ? geometry.index.count : bodyIndices)
		flight.needsUpdate = mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true
		mesh.visible = true
	}

	return {
		mesh, update,
		dispose() {
			mesh.dispose()
			material.dispose()
			geometry.dispose()
		},
	}
}

export default function Wildlife() {
	const terrain = useTerrainContext()
	const { macroShadowTexture, macroShadowRect } = terrain
	const { scene } = useGLTF(MODEL)
	const hawks = useMemo(() => createHawks(scene, macroShadowTexture, macroShadowRect),
		[scene, macroShadowTexture, macroShadowRect])
	useFrame(({ camera }) => hawks.update(camera, terrain))
	useEffect(() => () => hawks.dispose(), [hawks])
	return <primitive object={hawks.mesh} dispose={null} />
}

useGLTF.preload(MODEL)
