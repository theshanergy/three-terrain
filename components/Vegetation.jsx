import { useRef, useMemo, useEffect } from 'react'
import { useFrame, useLoader } from '@react-three/fiber'
import {
	ShaderMaterial, TextureLoader, SRGBColorSpace, LinearMipmapLinearFilter, Vector3, Vector4,
} from 'three'

import useVegetation from '../hooks/useVegetation'
import useCSMMaterial from '../hooks/useCSMMaterial'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { getLighting, weatherFrame } from '../store/environmentStore'
import { COAST_LEAN, LEAN, createForest } from '../utils/forest/stream'
import { CROWN_WIND } from '../utils/forest/crown'
import { assignLightUniforms } from '../utils/uniforms'
import { getMeadowNoiseTexture } from '../utils/grass/meadowNoiseTexture'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { windFrameUniform, windUniforms } from '../utils/environment/windField'

import atlas from '../config/treeImpostorAtlas.json'
import { DETAIL_BLEND_END } from '../config/renderer'
import impostorVert from '../shaders/vegetation/impostor.vert.glsl?raw'
import impostorFrag from '../shaders/vegetation/impostor.frag.glsl?raw'
import impostorDepthVert from '../shaders/vegetation/impostorDepth.vert.glsl?raw'
import impostorDepthFrag from '../shaders/vegetation/impostorDepth.frag.glsl?raw'
import illumination from '../shaders/vegetation/illumination.glsl?raw'
import cohort from '../shaders/vegetation/cohort.glsl?raw'

// Fade start, end, and distance where two atlas taps replace view interpolation.
const HIGH = [3200, 4600, 1600]
const DEGRADED = [2000, 3000, 750]

function resolve(src) {
	return src
		.replaceAll('%%IMPOSTOR_TYPES%%', String(atlas.types.length))
		.replaceAll('%%COLUMNS%%', atlas.azimuths.length.toFixed(1))
		.replaceAll('%%ELEVATIONS%%', atlas.elevations.length.toFixed(1))
		.replaceAll('%%ROWS%%', (atlas.types.length * atlas.elevations.length).toFixed(1))
		.replaceAll('%%ELEV_STEP%%', (atlas.elevations[1] * Math.PI / 180).toFixed(10))
		.replaceAll('%%ELEV_MAX%%', (atlas.elevations.length - 1).toFixed(1))
		.replaceAll('%%TILE_SIZE%%', atlas.tileSize.toFixed(1))
		.replaceAll('%%MAX_MIP%%', Math.floor(Math.log2(atlas.tileSize / (atlas.padding * 2))).toFixed(1))
		.replace('%%COHORT%%', cohort)
		.replaceAll('%%LEAN%%', LEAN.toFixed(3))
		.replaceAll('%%COAST_LEAN%%', COAST_LEAN.toFixed(3))
		.replace('%%WIND%%', CROWN_WIND)
		.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
		.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL)
		.replace('%%ILLUMINATION%%', illumination)
}

function useImpostors(lighting) {
	const [albedo, normal] = useLoader(TextureLoader, [atlas.albedo, atlas.normal])
	const materials = useMemo(() => {
		albedo.colorSpace = SRGBColorSpace
		for (const texture of [albedo, normal]) {
			texture.minFilter = LinearMipmapLinearFilter
			texture.anisotropy = 4
			texture.needsUpdate = true
		}
		const frames = atlas.types.map(t => new Vector4(...t.centre, t.frameSize))
		const shared = {
			uTreeAlbedo: { value: albedo }, uTreeFrames: { value: frames },
			uTreeHalfWidths: { value: atlas.types.map(t => t.halfWidth) },
			uForestEye: { value: new Vector3() },
		}
		const uniforms = {
			...shared,
			uTreeNormal: { value: normal },
			...lighting,
			uLightDirection: { value: getLighting().lightDirection.clone() },
			uBounceColor: { value: getLighting().bounceColor.clone() },
			uHazeDensity: hazeDensityUniform,
			uImpostorFade: { value: new Vector3(...HIGH) },
			uWindFrame: windFrameUniform,
			...AP_UNIFORMS,
			...windUniforms,
		}
		assignLightUniforms(uniforms)
		const color = new ShaderMaterial({
			uniforms,
			defines: { DETAIL_BLEND_END, USE_MACRO_SHADOW: !!lighting.uMacroShadow },
			vertexShader: resolve(impostorVert),
			fragmentShader: resolve(impostorFrag),
			lights: true,
		})
		const depth = new ShaderMaterial({
			uniforms: shared,
			vertexShader: resolve(impostorDepthVert),
			fragmentShader: resolve(impostorDepthFrag),
		})
		// Shadow cards are rotated toward the light, so the default reversed
		// winding of front-sided shadow casters would cull the entire forest.
		color.shadowSide = depth.side
		return { color, depth }
	}, [albedo, normal, lighting])
	useEffect(() => () => {
		materials.color.dispose()
		materials.depth.dispose()
	}, [materials])
	return materials
}

function Forest() {
	const terrain = useTerrainContext()
	const group = useRef(null)
	const forest = useRef(null)
	const { macroShadowTexture, macroShadowRect } = terrain
	const lighting = useMemo(() => {
		const uniforms = { uMeadowNoise: { value: getMeadowNoiseTexture() } }
		if (macroShadowTexture) {
			uniforms.uMacroShadow = { value: macroShadowTexture }
			uniforms.uMacroShadowRect = { value: macroShadowRect }
		}
		return uniforms
	}, [macroShadowTexture, macroShadowRect])
	const models = useVegetation(lighting)
	const materials = useImpostors(lighting)
	const lit = useMemo(() => {
		const result = [materials.color]
		for (const model of models) {
			if (!model) continue
			for (const parts of model.lods) for (const part of parts) result.push(part.material)
		}
		return result
	}, [models, materials])
	useCSMMaterial(lit)

	useEffect(() => {
		const instance = createForest(group.current, models, atlas, materials)
		forest.current = instance
		return () => {
			forest.current = null
			instance.dispose()
			useTerrainStore.getState().invalidateShadows()
		}
	}, [models, materials])

	useFrame(({ camera }) => {
		const settings = useTerrainStore.getState()
		const fade = settings.performanceDegraded ? DEGRADED : HIGH
		const uniforms = materials.color.uniforms
		uniforms.uForestEye.value.copy(camera.position)
		uniforms.uImpostorFade.value.fromArray(fade)
		const { bounceColor, lightDirection } = getLighting()
		uniforms.uLightDirection.value.copy(lightDirection)
		uniforms.uBounceColor.value.copy(bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)
		forest.current?.update(camera, terrain, settings, fade[1])
	})
	return <group ref={group} name="Vegetation" dispose={null} />
}

export default function Vegetation() {
	const enabled = useTerrainStore(state => state.vegetationEnabled)
	return enabled ? <Forest /> : null
}
