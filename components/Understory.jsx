import { Suspense, useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import { useTexture } from '@react-three/drei'
import { DoubleSide, Mesh, ShaderMaterial, SRGBColorSpace, Vector3 } from 'three'

import { NO_REFLECTION_LAYER } from '../config/renderer'
import { useTerrainContext } from '../context/TerrainContext'
import useCSMMaterial from '../hooks/useCSMMaterial'
import { getLighting, weatherFrame } from '../store/environmentStore'
import useTerrainStore from '../store/terrainStore'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { weatherUniforms } from '../utils/environment/weatherUniforms'
import { WIND_GLSL, windUniforms } from '../utils/environment/windField'
import { getMeadowNoiseTexture } from '../utils/grass/meadowNoiseTexture'
import { contactMaterial } from '../utils/groundDetail/contact'
import { contactGeometry } from '../utils/groundDetail/scans'
import { reedGeometry } from '../utils/understory/geometry'
import { createUnderstory } from '../utils/understory/stream'
import { assignLightUniforms } from '../utils/uniforms'

import shootVert from '../shaders/understory/shoot.vert.glsl?raw'
import shootFrag from '../shaders/understory/shoot.frag.glsl?raw'

const PARTS = ['/assets/understory/sprays.webp', '/assets/understory/relief.webp']

function makePlants(pigment, relief, macroShadow, macroRect) {
	if (pigment.colorSpace !== SRGBColorSpace) {
		pigment.colorSpace = SRGBColorSpace
		pigment.needsUpdate = true
	}
	const shared = {
		uEye: { value: new Vector3() },
		uPigment: { value: pigment },
		uMeadowNoise: { value: getMeadowNoiseTexture() },
		...windUniforms,
	}
	const shader = {
		vertexShader: shootVert.replace('%%WIND%%', WIND_GLSL).replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL),
		fragmentShader: shootFrag.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL),
		side: DoubleSide,
	}
	const leaf = new ShaderMaterial({
		...shader,
		lights: true,
		defines: macroShadow ? { USE_MACRO_SHADOW: 1 } : {},
		uniforms: assignLightUniforms({
			...shared,
			...AP_UNIFORMS,
			uWetRoad: weatherUniforms.uWetRoad,
			uRelief: { value: relief },
			uMacroShadow: { value: macroShadow },
			uMacroShadowRect: { value: macroRect },
			uHazeDensity: hazeDensityUniform,
			uBounceColor: { value: getLighting().bounceColor.clone() },
		}),
	})
	const depth = new ShaderMaterial({ ...shader, defines: { DEPTH_PASS: 1 }, uniforms: shared })
	const shadow = new Mesh(contactGeometry(900), contactMaterial())
	shadow.name = 'PlantContact'
	shadow.renderOrder = 1

	function batch(detail) {
		const mesh = new Mesh(reedGeometry(detail, detail ? 248 : 1664), leaf)
		mesh.name = 'Reeds' + (detail ? 'Near' : 'Far')
		mesh.receiveShadow = true
		if (detail) {
			mesh.castShadow = true
			mesh.customDepthMaterial = depth
			// Only the first cascade can resolve a leaf.
			let count = 0
			mesh.onBeforeShadow = (renderer, object, camera, light) => {
				count = mesh.geometry.instanceCount
				if (light.right - light.left > 300) mesh.geometry.instanceCount = 0
			}
			mesh.onAfterShadow = () => { mesh.geometry.instanceCount = count }
		}
		return mesh
	}

	const near = batch(true), far = batch(false)
	const meshes = [near, far, shadow]
	for (const mesh of meshes) {
		mesh.layers.set(NO_REFLECTION_LAYER)
		mesh.frustumCulled = false
		mesh.matrixAutoUpdate = false
	}
	const update = createUnderstory(near, far, shadow)
	return {
		meshes, leaf,
		draw(camera, terrain, state) {
			update(camera, terrain, state)
			shared.uEye.value.copy(camera.position)
			leaf.uniforms.uBounceColor.value.copy(getLighting().bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)
		},
		dispose() {
			for (const mesh of meshes) mesh.geometry.dispose()
			for (const material of [leaf, depth, shadow.material]) material.dispose()
		},
	}
}

function Plants() {
	const [pigment, relief] = useTexture(PARTS)
	const terrain = useTerrainContext()
	const { macroShadowTexture, macroShadowRect } = terrain
	const plants = useMemo(() => makePlants(pigment, relief, macroShadowTexture, macroShadowRect),
		[pigment, relief, macroShadowTexture, macroShadowRect])
	useCSMMaterial(plants.leaf)
	useEffect(() => () => {
		plants.dispose()
		useTerrainStore.getState().invalidateShadows()
	}, [plants])
	useFrame(({ camera }) => plants.draw(camera, terrain, useTerrainStore.getState()))
	return (
		<group name='Understory' dispose={null}>
			{plants.meshes.map(mesh => <primitive key={mesh.name} object={mesh} />)}
		</group>
	)
}

export default function Understory() {
	const enabled = useTerrainStore(s => s.vegetationEnabled)
	return enabled ? <Suspense fallback={null}><Plants /></Suspense> : null
}
