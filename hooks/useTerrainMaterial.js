import { useMemo, useEffect, useLayoutEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import { ShaderMaterial, Vector3 } from 'three'
import { useShallow } from 'zustand/react/shallow'

import { DETAIL_BLEND_START, DETAIL_BLEND_END } from '../config/renderer'
import useTerrainStore from '../store/terrainStore'
import { getLighting, weatherFrame } from '../store/environmentStore'
import useSurfaceArrays from './useSurfaceArrays'
import surfaceIds from '../config/surfaces.json'
import useCSMMaterial from './useCSMMaterial'
import { assignLightUniforms } from '../utils/uniforms'
import { hexToFloat3 } from '../utils/math'
import { getGroveSeed } from '../utils/terrain/vegetationGeneration'
import { getMeadowNoiseTexture } from '../utils/grass/meadowNoiseTexture'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { WET_SURFACE_GLSL, weatherUniforms } from '../utils/environment/weatherUniforms'

import atlasVert from '../shaders/terrain/atlas.vert.glsl?raw'
import atlasFrag from '../shaders/terrain/atlas.frag.glsl?raw'
import terrainVert from '../shaders/terrain/terrain.vert.glsl?raw'
import habitat from '../shaders/terrain/habitat.glsl?raw'
import surfaces from '../shaders/terrain/surfaces.glsl?raw'
import terrainFrag from '../shaders/terrain/terrain.frag.glsl?raw'

const INPUT_VARS = {
	height: 'normalizedHeight',
	slope: 'slopeAmount',
	erosion: 'erosion',
	grassCoverage: 'grassCoverage',
	trees: 'trees',
	cameraDistance: 'cameraDist',
}

const REGIONS = {
	talus: 'talus',
	sandstone: 'sandstone',
	jointed: 'jointed',
	beds: 'bedsMask',
	lichen: 'lichen',
	scree: 'scree',
	shingle: 'shingle',
	beach: 'sandBeach',
	sand: 'dunes',
	dryMeadow: 'dryMeadow',
	grass: 'turf',
	grassDirt: 'underGrass',
	heath: 'heath',
	forestFloor: 'duff',
	woodlandMoss: 'woodlandMoss',
	leafLitter: 'leafLitter',
	snow: 'snow',
}
const PALETTES = {
	soil: 'soilTint',
	grass: 'grassTint',
	heath: 'heathTint',
	rock: 'cliffTint',
	sandstone: 'mesaTint',
	scree: 'screeTint',
	sand: 'sandTint',
	snow: 'vec3(1.91, 1.97, 2.04)',
	dryMeadow: 'vec3(0.79, 0.84, 0.78)',
	forestFloor: 'forestTint',
}

const DEPOSITION = {
	rock: { slope: 'rockExposure' },
	snow: { slope: 'snowSlope', height: 'snowHeight' },
}

function getLayerStructureKey(layers) {
	return layers.map(layer => [
		layer.name, layer.surface, layer.tint !== undefined,
		...(layer.blend ?? []).map(c => c.input + Boolean(c.range)),
	].join('/')).join(';')
}

// Accumulate contributions from the top down. This eliminates all texture
// work for layers buried under snow, beach deposits or dense vegetation.
// The generated code only selects weights. Every layer shares one BRDF.
function generateShader(layers) {
	const surfaces = Object.keys(surfaceIds)
	const uniforms = [`uniform vec4 uPalette[${2 * layers.length}];`]
	const choices = []
	const tints = []
	layers.forEach((layer, index) => {
		if (!layer.surface) return
		const slot = surfaces.indexOf(layer.surface)
		if (slot < 0) throw new Error('Missing surface ' + layer.surface)
		const name = layer.name
		const u = 'uL' + index
		const terms = [`uPalette[${index * 2}].w`]
		if (REGIONS[name]) terms.push(REGIONS[name])
		for (const [i, c] of (layer.blend ?? []).entries()) {
			const input = INPUT_VARS[c.input]
			if (!input) throw new Error('Missing condition ' + c.input)
			if (!c.range) {
				terms.push(input)
				continue
			}
			const rule = u + 'C' + i
			uniforms.push(`uniform vec3 ${rule};`)
			const value = DEPOSITION[name]?.[c.input] ?? input
			terms.push(`rangeMask(${rule}, ${value}, breakup)`)
		}
		if (PALETTES[name]) tints.push({ index, palette: PALETTES[name] })
		const weight = terms.join(' * ')
		const mask = name === 'snow' ? 'snowMask' : weight
		choices.unshift(`deposit(choices, ${index}.0, ${mask});`)
		if (name === 'snow') choices.unshift(`snowMask = clamp(${weight}, 0.0, 1.0);`)
	})
	choices.push('Layers layers;')
	for (const [lane, axis] of [['a', 'x'], ['b', 'y'], ['c', 'z']]) {
		const id = 'choices.index.' + axis
		choices.push(`layers.${lane} = lookupLayer(${id}, choices.weights.${axis});`)
		for (const { index, palette } of tints) {
			choices.push(`if (${id} == ${index}.0) layers.${lane}.tint *= ${palette};`)
		}
	}
	const ids = surfaces.map((name, i) => `#define SCAN_${name.toUpperCase()} ${i}.0`)
	return { uniformDecls: [...ids, ...uniforms].join('\n'), body: choices.join('\n\t') }
}

// Two vec4s per material. Grouping the controls also keeps layer edits
// to one WebGL upload regardless of how many palette entries change.
function fillPalette(data, layers) {
	const surfaces = Object.keys(surfaceIds)
	layers.forEach((layer, index) => {
		if (!layer.surface) return
		const uv = layer.uvScale ?? 0.02
		data.set([surfaces.indexOf(layer.surface), uv, layer.coarseUvScale ?? uv * 0.193, layer.opacity ?? 1], index * 8)
		data.set(layer.tint !== undefined ? hexToFloat3(layer.tint) : [1, 1, 1], index * 8 + 4)
	})
	return data
}

const selectParams = (state) => ({
	terrainLayers: state.terrainLayers,
	terrainSize: state.terrainSize,
	terrainHeightScale: state.terrainHeightScale,
	waterHeight: state.waterHeight,
	waterMaxVisibleDepth: state.waterMaxVisibleDepth,
	worldSeed: state.worldSeed,
	tileResolution: state.tileResolution,
})

const useTerrainMaterial = (
	heightAtlasTexture,
	normalAtlasTexture,
	detailTexture,
	macroShadowTexture,
	macroShadowRect
) => {
	const [albedo, detail] = useSurfaceArrays()
	const params = useTerrainStore(useShallow(selectParams))
	const structureKey = useMemo(() => getLayerStructureKey(params.terrainLayers), [params.terrainLayers])
	const canUseMacroShadow = Boolean(macroShadowTexture)

	const material = useMemo(() => {
		if (!heightAtlasTexture || !normalAtlasTexture || !detailTexture) return null

		const state = useTerrainStore.getState()
		const layers = state.terrainLayers
		const { uniformDecls, body } = generateShader(layers)
		const vertSrc = terrainVert.replace('%%ATLAS%%', atlasVert)
		const fragPrefix = canUseMacroShadow ? '#define USE_MACRO_SHADOW\n' : ''
		const fragSrc =
			fragPrefix +
			terrainFrag
				.replace('%%ATLAS%%', atlasFrag)
				.replace('%%LAYER_UNIFORMS%%', uniformDecls)
				.replace('%%SURFACES%%', habitat + surfaces)
				.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
				.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL)
				.replace('%%WET_SURFACE%%', WET_SURFACE_GLSL)
				.replace('%%LAYER_BODY%%', body)

		const initLighting = getLighting()
		const uniforms = {
			uSunColor: { value: initLighting.lightColor.clone() },
			uSunDirection: { value: initLighting.lightDirection.clone() },
			uBounceColor: { value: initLighting.bounceColor.clone() },
			uHazeDensity: hazeDensityUniform,
			uWaterLevel: { value: state.waterHeight * state.terrainHeightScale },
			uWaterClarity: { value: state.waterMaxVisibleDepth },
			uStandSeed: { value: getGroveSeed(state.worldSeed) },
			uHeightmapAtlas: { value: heightAtlasTexture },
			uNormalAtlas: { value: normalAtlasTexture },
			uDetailNoise: { value: detailTexture },
			uMeadowNoise: { value: getMeadowNoiseTexture() },
			uAlbedo: { value: albedo },
			uRelief: { value: detail },
			uPalette: { value: fillPalette(new Float32Array(8 * layers.length), layers) },
			uTerrainSize: { value: state.terrainSize },
			uTerrainHeightScale: { value: state.terrainHeightScale },
			uSegments: { value: state.tileResolution },
			uCamPos: { value: new Vector3() },
			...(canUseMacroShadow
				? { uMacroShadow: { value: macroShadowTexture }, uMacroShadowRect: { value: macroShadowRect } }
				: {}),
			...AP_UNIFORMS,
			...weatherUniforms,
		}

		layers.forEach((layer, index) => {
			if (!layer.surface) return
			const prefix = `uL${index}`

			;(layer.blend || []).forEach((cond, cIdx) => {
				if (cond.range) {
					uniforms[`${prefix}C${cIdx}`] = { value: new Vector3(cond.range[0], cond.range[1], cond.noise ?? 0) }
				}
			})
		})

		const mat = new ShaderMaterial({
			defines: { DETAIL_BLEND_START, DETAIL_BLEND_END },
			uniforms: assignLightUniforms(uniforms),
			vertexShader: vertSrc,
			fragmentShader: fragSrc,
			lights: true,
		})
		Object.assign(mat.uniforms, AP_UNIFORMS, weatherUniforms, { uHazeDensity: hazeDensityUniform })
		return mat
	}, [structureKey, albedo, detail, heightAtlasTexture, normalAtlasTexture, detailTexture, macroShadowTexture, macroShadowRect, canUseMacroShadow])

	useLayoutEffect(() => {
		if (!material) return
		const u = material.uniforms

		u.uHeightmapAtlas.value = heightAtlasTexture
		u.uNormalAtlas.value = normalAtlasTexture
		u.uDetailNoise.value = detailTexture
		u.uTerrainSize.value = params.terrainSize
		u.uTerrainHeightScale.value = params.terrainHeightScale
		u.uWaterLevel.value = params.waterHeight * params.terrainHeightScale
		u.uWaterClarity.value = params.waterMaxVisibleDepth
		u.uStandSeed.value = getGroveSeed(params.worldSeed)
		u.uSegments.value = params.tileResolution

		fillPalette(u.uPalette.value, params.terrainLayers)
		params.terrainLayers.forEach((layer, index) => {
			const prefix = `uL${index}`

			;(layer.blend || []).forEach((cond, cIdx) => {
				const condUniform = u[`${prefix}C${cIdx}`]
				if (condUniform && cond.range) {
					condUniform.value.set(cond.range[0], cond.range[1], cond.noise ?? 0)
				}
			})
		})
	}, [material, params, heightAtlasTexture, normalAtlasTexture, detailTexture])

	useFrame(() => {
		if (!material) return
		const l = getLighting()
		const sunScale = l.lightIntensity * weatherFrame.atmosphere.sunScale
		material.uniforms.uSunColor.value.copy(l.lightColor).multiplyScalar(sunScale)
		material.uniforms.uSunDirection.value.copy(l.lightDirection)
		material.uniforms.uBounceColor.value.copy(l.bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)
	})

	useCSMMaterial(material)

	useEffect(() => () => material?.dispose(), [material])

	return material
}

export default useTerrainMaterial
