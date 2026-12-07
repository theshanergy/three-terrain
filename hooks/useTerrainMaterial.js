import { useMemo, useEffect, useLayoutEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { ShaderMaterial, TextureLoader, RepeatWrapping, SRGBColorSpace, Vector3 } from 'three'
import { useShallow } from 'zustand/react/shallow'

import useTerrainStore from '../store/terrainStore'
import { getLighting, weatherFrame } from '../store/environmentStore'
import useCSMMaterial from './useCSMMaterial'
import { setColorHex, assignLightUniforms } from '../utils/uniforms'
import { hexToFloat3 } from '../utils/math'
import { getMeadowNoiseTexture } from '../utils/grass/meadowNoiseTexture'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { WET_SURFACE_GLSL, weatherUniforms } from '../utils/environment/weatherUniforms'

import climateGlsl from '../shaders/erosion/climate.glsl?raw'
import terrainVert from '../shaders/terrain/terrain.vert.glsl?raw'
import terrainFrag from '../shaders/terrain/terrain.frag.glsl?raw'

const INPUT_VARS = {
	height: 'normalizedHeight',
	slope: 'slopeAmount',
	erosion: 'erosion',
	grassCoverage: 'grassCoverage',
	trees: 'trees',
	cameraDistance: 'cameraDist',
}

const BIOME_GATES = {
	beach: ' * beachBiomeMask',
	sand: ' * aridBiomeMask',
	dryMeadow: ' * (1.0 - aridBiomeMask)',
	snow: ' * snowBiomeMask',
}

const _textureLoader = new TextureLoader()
const _textureCache = new Map()

function getCachedTexture(path, isSRGB = false) {
	if (!path) return null
	const cacheKey = `${path}|${isSRGB ? 'srgb' : 'lin'}`
	let tex = _textureCache.get(cacheKey)
	if (!tex) {
		tex = _textureLoader.load(path)
		tex.wrapS = tex.wrapT = RepeatWrapping
		tex.anisotropy = 8
		if (isSRGB) tex.colorSpace = SRGBColorSpace
		_textureCache.set(cacheKey, tex)
	}
	return tex
}

function getLayerStructureKey(layers) {
	return layers
		.map((l) => {
			const flags = `${l.textures?.albedo ? 1 : 0}${l.textures?.normal ? 1 : 0}${l.tint !== undefined ? 1 : 0}${l.antiTile ? 1 : 0}`
			const bKey = (l.blend || []).map((c) => `${c.input}:${c.range ? 1 : 0}:${c.noise !== undefined ? 1 : 0}`).join(',')
			return `${l.name}|${flags}|${bKey}`
		})
		.join(';')
}

function generateShader(layers) {
	let uniformDecls = ''
	let weightsBody = 'int topOpaque = 0;\n'
	let sampleBody = 'vec3 fc = vec3(0.0);\nvec3 fn = terrainNormal;\nfloat fh = 0.0;\n'

	const albedoSamplerMap = new Map()
	const normalSamplerMap = new Map()
	const internSampler = (map, path, prefix) => {
		let name = map.get(path)
		if (!name) {
			name = `${prefix}${map.size}`
			map.set(path, name)
			uniformDecls += `uniform sampler2D ${name};\n`
		}
		return name
	}

	// Track prior anti-tile albedo sampler layer so layers sharing identical scan & UV scales (e.g. dryMeadow & grass) reuse 1 sample
	const lastAntiTileBySampler = new Map()

	layers.forEach((layer, index) => {
		const hasAlbedo = !!layer.textures?.albedo
		const hasNormal = !!layer.textures?.normal
		const hasTint = layer.tint !== undefined
		if (!hasAlbedo && !hasTint) return

		const prefix = `uL${index}`
		const albedoSampler = hasAlbedo ? internSampler(albedoSamplerMap, layer.textures.albedo, 'uTexA') : null
		const normalSampler = hasNormal ? internSampler(normalSamplerMap, layer.textures.normal, 'uTexN') : null
		uniformDecls += `uniform float ${prefix}UVScale;\nuniform float ${prefix}CoarseUVScale;\nuniform float ${prefix}Opacity;\n`
		if (hasTint) uniformDecls += `uniform vec3 ${prefix}Tint;\n`

		const exprs = []
		;(layer.blend || []).forEach((cond, cIdx) => {
			const valueRef = INPUT_VARS[cond.input]
			if (!valueRef) return
			if (!cond.range) {
				exprs.push(valueRef)
			} else {
				const uCond = `${prefix}C${cIdx}`
				uniformDecls += `uniform vec3 ${uCond};\n`
				const inputExpr = cond.noise !== undefined ? `${valueRef} + breakup * ${uCond}.z` : valueRef
				exprs.push(`smoothstep(${uCond}.x, ${uCond}.y, ${inputExpr})`)
			}
		})

		const blendExpr = exprs.length > 0 ? exprs.join(' * ') : '1.0'
		const biomeGate = BIOME_GATES[layer.name] ?? ''

		weightsBody += `float b${index} = (${blendExpr}) * ${prefix}Opacity${biomeGate};\n`
		if (index > 0) {
			weightsBody += `if (b${index} >= 0.999) topOpaque = ${index};\n`
		}

		const normalUvMult = layer.normalUvScale !== undefined ? layer.normalUvScale.toFixed(4) : '1.0'
		const useAntiTile = !!layer.antiTile
		const prevSharedIdx = hasAlbedo && useAntiTile ? lastAntiTileBySampler.get(albedoSampler) : undefined
		if (hasAlbedo && useAntiTile && prevSharedIdx === undefined) {
			sampleBody += `vec3 rawA${index} = vec3(0.0); float rawAlt${index} = 0.0; bool hasRawA${index} = false;\n`
			lastAntiTileBySampler.set(albedoSampler, index)
		}

		const guard = index === 0 ? `if (topOpaque == 0)` : `if (${index} >= topOpaque && b${index} > 0.004)`
		sampleBody += `${guard} {\n\tfloat altMix${index} = 0.0;\n`

		if (hasAlbedo) {
			const cliffScale = index === 0 ? 'cliffWeight * 0.5' : layer.name === 'rock' ? 'cliffWeight' : '0.0'
			if (useAntiTile) {
				const fetchExpr = `sampleAntiTileAlbedo(${albedoSampler}, vWorldPos.xz, ${prefix}UVScale, ${prefix}CoarseUVScale, farBlend, midBlend, altWeight, meadowBreakup, altMix${index})`
				if (prevSharedIdx !== undefined) {
					sampleBody += `\tvec3 raw${index};\n`
					sampleBody += `\tif (hasRawA${prevSharedIdx} && abs(${prefix}UVScale - uL${prevSharedIdx}UVScale) < 1e-5 && abs(${prefix}CoarseUVScale - uL${prevSharedIdx}CoarseUVScale) < 1e-5) {\n`
					sampleBody += `\t\traw${index} = rawA${prevSharedIdx}; altMix${index} = rawAlt${prevSharedIdx};\n`
					sampleBody += `\t} else { raw${index} = ${fetchExpr}; }\n`
					sampleBody += `\tvec3 c${index} = raw${index}${hasTint ? ` * ${prefix}Tint` : ''};\n`
				} else {
					sampleBody += `\trawA${index} = ${fetchExpr}; rawAlt${index} = altMix${index}; hasRawA${index} = true;\n`
					sampleBody += `\tvec3 c${index} = rawA${index}${hasTint ? ` * ${prefix}Tint` : ''};\n`
				}
			} else {
				sampleBody += `\tvec3 c${index} = sampleLayerAlbedo(${albedoSampler}, vWorldPos.xz, vWorldPos.y, ${prefix}UVScale, ${prefix}CoarseUVScale, macroWeight, ${cliffScale})${hasTint ? ` * ${prefix}Tint` : ''};\n`
			}
		} else {
			sampleBody += `\tvec3 c${index} = ${prefix}Tint;\n`
		}

		if (hasNormal) {
			sampleBody += useAntiTile
				? `\tvec3 n${index} = sampleAntiTileNormal(${normalSampler}, vWorldPos.xz, ${prefix}UVScale * ${normalUvMult}, terrainNormal, farBlend, altMix${index});\n`
				: `\tvec3 n${index} = sampleLayerNormal(${normalSampler}, vWorldPos.xz * (${prefix}UVScale * ${normalUvMult}), terrainNormal, detailNormalWeight);\n`
		} else {
			sampleBody += `\tvec3 n${index} = terrainNormal;\n`
		}

		if (index === 0) {
			sampleBody += `\tfc = c0 * b0;\n\tfn = n0;\n\tfh = dot(c0, LUMA);\n}\n`
		} else {
			sampleBody += `\tfloat h${index} = dot(c${index}, LUMA);\n`
			sampleBody += `\tif (${index} == topOpaque) {\n\t\tfc = c${index};\n\t\tfn = n${index};\n\t\tfh = h${index};\n\t} else {\n`
			sampleBody += `\t\tfloat hb${index} = heightBlend(fh, h${index}, b${index}, 0.2);\n`
			sampleBody += `\t\tfc = mix(fc, c${index}, hb${index});\n\t\tfn = mix(fn, n${index}, hb${index});\n\t\tfh = mix(fh, h${index}, hb${index});\n\t}\n}\n`
		}
	})

	return { uniformDecls, body: weightsBody + sampleBody, albedoSamplerMap, normalSamplerMap }
}

const selectParams = (state) => ({
	terrainLayers: state.terrainLayers,
	terrainSize: state.terrainSize,
	terrainHeightScale: state.terrainHeightScale,
	waterHeight: state.waterHeight,
	worldSeed: state.worldSeed,
	continentFrequency: state.continentFrequency,
	moistureFrequency: state.moistureFrequency,
	tileResolution: state.tileResolution,
})

const useTerrainMaterial = (
	heightAtlasTexture,
	normalAtlasTexture,
	detailTexture,
	macroShadowTexture,
	macroShadowRect
) => {
	const { gl } = useThree()
	const params = useTerrainStore(useShallow(selectParams))
	const structureKey = useMemo(() => getLayerStructureKey(params.terrainLayers), [params.terrainLayers])
	const canUseMacroShadow = Boolean(macroShadowTexture && (gl?.capabilities?.maxTextures ?? 16) >= 20)

	const material = useMemo(() => {
		if (!heightAtlasTexture || !normalAtlasTexture || !detailTexture) return null

		const state = useTerrainStore.getState()
		const layers = state.terrainLayers
		const { uniformDecls, body, albedoSamplerMap, normalSamplerMap } = generateShader(layers)
		const vertSrc = terrainVert.replace('%%CLIMATE%%', climateGlsl)
		const fragPrefix = canUseMacroShadow ? '#define USE_MACRO_SHADOW\n' : ''
		const fragSrc =
			fragPrefix +
			terrainFrag
				.replace('%%LAYER_UNIFORMS%%', uniformDecls)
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
			uHeightmapAtlas: { value: heightAtlasTexture },
			uNormalAtlas: { value: normalAtlasTexture },
			uDetailNoise: { value: detailTexture },
			uMeadowNoise: { value: getMeadowNoiseTexture() },
			uDesertSlopeAlbedo: { value: getCachedTexture('/assets/images/ground/terrain_sand.jpg', true) },
			uTerrainSize: { value: state.terrainSize },
			uTerrainHeightScale: { value: state.terrainHeightScale },
			uSegments: { value: state.tileResolution },
			uCamPos: { value: new Vector3() },
			...(canUseMacroShadow
				? { uMacroShadow: { value: macroShadowTexture }, uMacroShadowRect: { value: macroShadowRect } }
				: {}),
			u_seed: { value: state.worldSeed },
			u_continentFrequency: { value: state.continentFrequency },
			u_moistureFrequency: { value: state.moistureFrequency },
			...AP_UNIFORMS,
			...weatherUniforms,
		}

		for (const [path, samplerName] of albedoSamplerMap.entries()) {
			uniforms[samplerName] = { value: getCachedTexture(path, true) }
		}
		for (const [path, samplerName] of normalSamplerMap.entries()) {
			uniforms[samplerName] = { value: getCachedTexture(path, false) }
		}

		layers.forEach((layer, index) => {
			if (!layer.textures?.albedo && layer.tint === undefined) return
			const prefix = `uL${index}`
			const uvScale = layer.uvScale ?? 0.02
			uniforms[`${prefix}UVScale`] = { value: uvScale }
			uniforms[`${prefix}CoarseUVScale`] = { value: layer.coarseUvScale ?? uvScale * 0.193 }
			uniforms[`${prefix}Opacity`] = { value: layer.opacity ?? 1.0 }
			if (layer.tint !== undefined) uniforms[`${prefix}Tint`] = { value: hexToFloat3(layer.tint) }

			;(layer.blend || []).forEach((cond, cIdx) => {
				if (cond.range) {
					uniforms[`${prefix}C${cIdx}`] = { value: new Vector3(cond.range[0], cond.range[1], cond.noise ?? 0) }
				}
			})
		})

		const mat = new ShaderMaterial({
			uniforms: assignLightUniforms(uniforms),
			vertexShader: vertSrc,
			fragmentShader: fragSrc,
			lights: true,
		})
		Object.assign(mat.uniforms, AP_UNIFORMS, weatherUniforms, { uHazeDensity: hazeDensityUniform })
		return mat
	}, [structureKey, heightAtlasTexture, normalAtlasTexture, detailTexture, macroShadowTexture, macroShadowRect, canUseMacroShadow])

	useLayoutEffect(() => {
		if (!material) return
		const u = material.uniforms

		u.uHeightmapAtlas.value = heightAtlasTexture
		u.uNormalAtlas.value = normalAtlasTexture
		u.uDetailNoise.value = detailTexture
		u.uTerrainSize.value = params.terrainSize
		u.uTerrainHeightScale.value = params.terrainHeightScale
		u.uWaterLevel.value = params.waterHeight * params.terrainHeightScale
		u.uSegments.value = params.tileResolution
		u.u_seed.value = params.worldSeed
		u.u_continentFrequency.value = params.continentFrequency
		u.u_moistureFrequency.value = params.moistureFrequency

		params.terrainLayers.forEach((layer, index) => {
			const prefix = `uL${index}`
			const uvScale = layer.uvScale ?? 0.02
			if (u[`${prefix}UVScale`]) u[`${prefix}UVScale`].value = uvScale
			if (u[`${prefix}CoarseUVScale`]) u[`${prefix}CoarseUVScale`].value = layer.coarseUvScale ?? uvScale * 0.193
			if (u[`${prefix}Opacity`]) u[`${prefix}Opacity`].value = layer.opacity ?? 1.0
			if (u[`${prefix}Tint`] && layer.tint !== undefined) setColorHex(u[`${prefix}Tint`], layer.tint)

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
