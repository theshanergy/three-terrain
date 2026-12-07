import { useMemo, useEffect, useLayoutEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Color, ShaderMaterial, TextureLoader, RepeatWrapping, SRGBColorSpace, Vector3 } from 'three'
import { useShallow } from 'zustand/react/shallow'

import useTerrainStore from '../store/terrainStore'
import { getLighting, useLighting, weatherFrame } from '../store/environmentStore'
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
			const hasA = l.textures?.albedo ? 1 : 0
			const hasN = l.textures?.normal ? 1 : 0
			const hasT = l.tint !== undefined ? 1 : 0
			const at = l.antiTile ? 1 : 0
			const bKey = (l.blend || []).map((c) => `${c.input}:${c.range ? 1 : 0}:${c.noise !== undefined ? 1 : 0}`).join(',')
			return `${l.name}|${hasA}${hasN}${hasT}${at}|${bKey}`
		})
		.join(';')
}

function generateShader(layers) {
	let uniformDecls = ''
	let body = ''

	// Deduplicate albedo/normal sampler2D declarations across layers sharing identical texture paths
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

	layers.forEach((layer, index) => {
		const prefix = `uL${index}`
		const hasAlbedo = !!layer.textures?.albedo
		const hasNormal = !!layer.textures?.normal
		const hasTint = layer.tint !== undefined
		const isRenderable = hasAlbedo || hasTint

		if (!isRenderable) return

		const albedoSampler = hasAlbedo ? internSampler(albedoSamplerMap, layer.textures.albedo, 'uTexA') : null
		const normalSampler = hasNormal ? internSampler(normalSamplerMap, layer.textures.normal, 'uTexN') : null
		uniformDecls += `uniform float ${prefix}UVScale;\n`
		uniformDecls += `uniform float ${prefix}CoarseUVScale;\n`
		uniformDecls += `uniform float ${prefix}Opacity;\n`
		if (hasTint) uniformDecls += `uniform vec3 ${prefix}Tint;\n`

		const conditions = layer.blend || []
		const exprs = []
		conditions.forEach((cond, cIdx) => {
			const valueRef = INPUT_VARS[cond.input]
			if (!valueRef) return
			if (!cond.range) {
				exprs.push(valueRef)
			} else {
				const uCond = `${prefix}C${cIdx}`
				uniformDecls += `uniform vec3 ${uCond};\n`
				if (cond.noise !== undefined) {
					exprs.push(`smoothstep(${uCond}.x, ${uCond}.y, ${valueRef} + breakup * ${uCond}.z)`)
				} else {
					exprs.push(`smoothstep(${uCond}.x, ${uCond}.y, ${valueRef})`)
				}
			}
		})

		const blendExpr = exprs.length > 0 ? exprs.join(' * ') : '1.0'

		const biomeGate =
			layer.name === 'beach'
				? ' * beachBiomeMask'
				: layer.name === 'sand'
					? ' * aridBiomeMask'
					: layer.name === 'dryMeadow'
						? ' * (1.0 - aridBiomeMask)'
						: layer.name === 'snow'
							? ' * snowBiomeMask'
							: ''

		const normalUvMult = layer.normalUvScale !== undefined ? layer.normalUvScale.toFixed(4) : '1.0'
		const useAntiTile = !!layer.antiTile

		if (index === 0) {
			body += `float b0 = (${blendExpr}) * uL0Opacity${biomeGate};\n`
			body += `float altMix0 = 0.0;\n`
			if (hasAlbedo) {
				body += useAntiTile
					? `vec3 c0 = sampleAntiTileAlbedo(${albedoSampler}, vWorldPos.xz, uL0UVScale, uL0CoarseUVScale, farBlend, midBlend, altWeight, meadowBreakup, altMix0)${hasTint ? ' * uL0Tint' : ''};\n`
					: `vec3 c0 = sampleLayerAlbedo(${albedoSampler}, vWorldPos.xz, vWorldPos.y, uL0UVScale, uL0CoarseUVScale, macroWeight, cliffWeight * 0.5)${hasTint ? ' * uL0Tint' : ''};\n`
			} else {
				body += `vec3 c0 = uL0Tint;\n`
			}
			if (hasNormal) {
				body += useAntiTile
					? `vec3 fn = sampleAntiTileNormal(${normalSampler}, vWorldPos.xz, uL0UVScale * ${normalUvMult}, terrainNormal, farBlend, altMix0);\n`
					: `vec3 fn = sampleLayerNormal(${normalSampler}, vWorldPos.xz * (uL0UVScale * ${normalUvMult}), terrainNormal, detailNormalWeight);\n`
			} else {
				body += `vec3 fn = terrainNormal;\n`
			}
			body += `vec3 fc = c0 * b0;\n`
			body += `float fh = dot(c0, LUMA);\n`
		} else {
			body += `float b${index} = (${blendExpr}) * ${prefix}Opacity${biomeGate};\n`
			body += `if (b${index} > 0.004) {\n`
			body += `\tfloat altMix${index} = 0.0;\n`
			if (hasAlbedo) {
				const cliffScale = layer.name === 'rock' ? 'cliffWeight' : '0.0'
				body += useAntiTile
					? `\tvec3 c${index} = sampleAntiTileAlbedo(${albedoSampler}, vWorldPos.xz, ${prefix}UVScale, ${prefix}CoarseUVScale, farBlend, midBlend, altWeight, meadowBreakup, altMix${index})${hasTint ? ` * ${prefix}Tint` : ''};\n`
					: `\tvec3 c${index} = sampleLayerAlbedo(${albedoSampler}, vWorldPos.xz, vWorldPos.y, ${prefix}UVScale, ${prefix}CoarseUVScale, macroWeight, ${cliffScale})${hasTint ? ` * ${prefix}Tint` : ''};\n`
			} else {
				body += `\tvec3 c${index} = ${prefix}Tint;\n`
			}
			if (hasNormal) {
				body += useAntiTile
					? `\tvec3 n${index} = sampleAntiTileNormal(${normalSampler}, vWorldPos.xz, ${prefix}UVScale * ${normalUvMult}, terrainNormal, farBlend, altMix${index});\n`
					: `\tvec3 n${index} = sampleLayerNormal(${normalSampler}, vWorldPos.xz * (${prefix}UVScale * ${normalUvMult}), terrainNormal, detailNormalWeight);\n`
			} else {
				body += `\tvec3 n${index} = terrainNormal;\n`
			}
			body += `\tfloat h${index} = dot(c${index}, LUMA);\n`
			body += `\tfloat hb${index} = heightBlend(fh, h${index}, b${index}, 0.2);\n`
			body += `\tfc = mix(fc, c${index}, hb${index});\n`
			body += `\tfn = mix(fn, n${index}, hb${index});\n`
			body += `\tfh = mix(fh, h${index}, hb${index});\n`
			body += `}\n`
		}
	})

	return { uniformDecls, body, albedoSamplerMap, normalSamplerMap }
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
	const lighting = useLighting()
	const structureKey = useMemo(() => getLayerStructureKey(params.terrainLayers), [params.terrainLayers])
	const canUseMacroShadow = Boolean(macroShadowTexture && (gl?.capabilities?.maxTextures ?? 16) >= 20)

	const material = useMemo(() => {
		if (!heightAtlasTexture || !normalAtlasTexture || !detailTexture) return null

		const layers = useTerrainStore.getState().terrainLayers
		const { uniformDecls, body, albedoSamplerMap, normalSamplerMap } = generateShader(layers)
		const fragPrefix = canUseMacroShadow ? '#define USE_MACRO_SHADOW\n' : ''
		const fragSrc = fragPrefix + terrainFrag
			.replace('%%LAYER_UNIFORMS%%', uniformDecls)
			.replace('%%CLIMATE%%', climateGlsl)
			.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
			.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL)
			.replace('%%WET_SURFACE%%', WET_SURFACE_GLSL)
			.replace('%%LAYER_BODY%%', body)

		const state = useTerrainStore.getState()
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
				? {
						uMacroShadow: { value: macroShadowTexture },
						uMacroShadowRect: { value: macroShadowRect },
					}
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
			const prefix = `uL${index}`
			const hasAlbedo = !!layer.textures?.albedo
			const hasTint = layer.tint !== undefined
			if (!hasAlbedo && !hasTint) return

			const uvScale = layer.uvScale ?? 0.02
			uniforms[`${prefix}UVScale`] = { value: uvScale }
			uniforms[`${prefix}CoarseUVScale`] = { value: layer.coarseUvScale ?? uvScale * 0.193 }
			uniforms[`${prefix}Opacity`] = { value: layer.opacity ?? 1.0 }
			if (hasTint) uniforms[`${prefix}Tint`] = { value: hexToFloat3(layer.tint) }

			;(layer.blend || []).forEach((cond, cIdx) => {
				if (cond.range) {
					uniforms[`${prefix}C${cIdx}`] = {
						value: new Vector3(cond.range[0], cond.range[1], cond.noise ?? 0),
					}
				}
			})
		})

		const mat = new ShaderMaterial({
			uniforms: assignLightUniforms(uniforms),
			vertexShader: terrainVert,
			fragmentShader: fragSrc,
			lights: true,
		})
		// Keep shared uniform objects bound by reference
		Object.assign(mat.uniforms, AP_UNIFORMS, weatherUniforms, { uHazeDensity: hazeDensityUniform })
		return mat
	}, [structureKey, heightAtlasTexture, normalAtlasTexture, detailTexture, macroShadowTexture, macroShadowRect, canUseMacroShadow])

	// Live uniform sync for terrain layers & terrain params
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

	// Live lighting/bounce sync
	useEffect(() => {
		if (!material) return
		material.uniforms.uBounceColor.value.copy(lighting.bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)
		material.uniforms.uSunDirection.value.copy(lighting.lightDirection)
	}, [material, lighting])

	useFrame(() => {
		if (!material) return
		const l = getLighting()
		const sunScale = l.lightIntensity * weatherFrame.atmosphere.sunScale
		material.uniforms.uSunColor.value.copy(l.lightColor).multiplyScalar(sunScale)
		material.uniforms.uSunDirection.value.copy(l.lightDirection)
		material.uniforms.uBounceColor.value.copy(l.bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)
	})

	useCSMMaterial(material)

	useEffect(() => {
		return () => {
			material?.dispose()
		}
	}, [material])

	return material
}

export default useTerrainMaterial
