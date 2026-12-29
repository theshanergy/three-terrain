import { Suspense, useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import { useGLTF, useTexture } from '@react-three/drei'
import { Mesh, RepeatWrapping, ShaderMaterial } from 'three'

import { NO_REFLECTION_LAYER } from '../config/renderer'
import { useTerrainContext } from '../context/TerrainContext'
import useCSMMaterial from '../hooks/useCSMMaterial'
import { getLighting, weatherFrame } from '../store/environmentStore'
import useTerrainStore from '../store/terrainStore'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { weatherUniforms } from '../utils/environment/weatherUniforms'
import { getMeadowNoiseTexture, sampleMeadowNoise } from '../utils/grass/meadowNoiseTexture'
import { contactMaterial } from '../utils/groundDetail/contact'
import { createField } from '../utils/groundDetail/field'
import { contactGeometry, packScans, scanGeometry } from '../utils/groundDetail/scans'
import { assignLightUniforms } from '../utils/uniforms'

import scanVert from '../shaders/groundDetail/scan.vert.glsl?raw'
import scanFrag from '../shaders/groundDetail/scan.frag.glsl?raw'

const ASSET = '/assets/ground-detail/field.glb'

function makeField(nodes, minerals, macroShadowTexture, macroShadowRect) {
	const { table, profiles } = packScans(nodes)
	const { map, normalMap } = nodes.near0.material
	minerals.wrapS = minerals.wrapT = RepeatWrapping
	map.anisotropy = normalMap.anisotropy = 4
	const initial = getLighting()
	const material = new ShaderMaterial({
		vertexShader: scanVert,
		fragmentShader: scanFrag
			.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
			.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL),
		lights: true,
		defines: macroShadowTexture ? { USE_MACRO_SHADOW: 1 } : {},
		uniforms: assignLightUniforms({
			uScans: { value: table },
			uAlbedo: { value: map },
			uNormal: { value: normalMap },
			uMinerals: { value: minerals },
			uMeadowNoise: { value: getMeadowNoiseTexture() },
			uWetRoad: weatherUniforms.uWetRoad,
			uBounceColor: { value: initial.bounceColor.clone() },
			uSunColor: { value: initial.lightColor.clone() },
			uSunDirection: { value: initial.lightDirection.clone() },
			uHazeDensity: hazeDensityUniform,
			uMacroShadow: { value: macroShadowTexture },
			uMacroShadowRect: { value: macroShadowRect },
			...AP_UNIFORMS,
		}),
	})
	const depth = new ShaderMaterial({
		vertexShader: scanVert,
		fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
		defines: { DEPTH_PASS: 1 },
		uniforms: { uScans: { value: table } },
	})
	const occlusion = contactMaterial()

	// Both batches cast shadows so pebbles stay attached in grazing light.
	// Only the near batch participates in the mirror pass.
	const near = new Mesh(scanGeometry(true, 48), material)
	const far = new Mesh(scanGeometry(false, 360), material)
	const contact = new Mesh(contactGeometry(320), occlusion)
	near.name = 'GroundNear'
	far.name = 'GroundFar'
	contact.name = 'GroundContact'
	near.frustumCulled = far.frustumCulled = contact.frustumCulled = false
	near.receiveShadow = far.receiveShadow = true
	near.castShadow = far.castShadow = true
	near.customDepthMaterial = far.customDepthMaterial = depth
	far.layers.set(NO_REFLECTION_LAYER)
	contact.layers.set(NO_REFLECTION_LAYER)
	contact.renderOrder = 1

	const update = createField(profiles, sampleMeadowNoise, near, far, contact)
	return {
		near, far, contact, material, update,
		dispose() {
			for (const mesh of [near, far, contact]) mesh.geometry.dispose()
			for (const resource of [material, depth, occlusion, table]) resource.dispose()
		},
	}
}

function Field() {
	const { nodes } = useGLTF(ASSET, false, false)
	const minerals = useTexture('/assets/ground-detail/minerals.webp')
	const terrain = useTerrainContext()
	const { macroShadowTexture, macroShadowRect } = terrain
	const field = useMemo(() => makeField(nodes, minerals, macroShadowTexture, macroShadowRect),
		[nodes, minerals, macroShadowTexture, macroShadowRect])
	useCSMMaterial(field.material)
	useEffect(() => () => field.dispose(), [field])

	useFrame(({ camera }) => {
		field.update(camera, terrain, useTerrainStore.getState())
		if (!field.near.visible && !field.far.visible) return
		const u = field.material.uniforms
		const light = getLighting()
		u.uSunColor.value.copy(light.lightColor).multiplyScalar(light.lightIntensity * weatherFrame.atmosphere.sunScale)
		u.uSunDirection.value.copy(light.lightDirection)
		u.uBounceColor.value.copy(light.bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)
	})

	return (
		<group name='GroundDetail'>
			<primitive object={field.near} />
			<primitive object={field.far} />
			<primitive object={field.contact} />
		</group>
	)
}

export default function GroundDetail() {
	return <Suspense fallback={null}><Field /></Suspense>
}
