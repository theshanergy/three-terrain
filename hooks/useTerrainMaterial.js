import { useMemo, useEffect, useLayoutEffect } from 'react'
import { ShaderMaterial, TextureLoader, RepeatWrapping, SRGBColorSpace, Vector3 } from 'three'
import { useShallow } from 'zustand/react/shallow'

import useTerrainStore from '../store/terrainStore'
import useCSMMaterial from './useCSMMaterial'
import { setColorHex, computeFogDensity, assignLightUniforms } from '../utils/uniforms'
import { hexToFloat3 } from '../utils/math'

import atmosphereGlsl from '../shaders/atmosphere.glsl?raw'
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

// Persistent URL-keyed texture cache so dragging layer sliders never re-downloads textures.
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

// Structural signature of terrainLayers: only changes if layers are added/removed
// or texture/blend input topology changes — NEVER when numeric sliders move.
function getLayerStructureKey(layers) {
	return layers
		.map((l) => {
			const hasA = l.textures?.albedo ? 1 : 0
			const hasN = l.textures?.normal ? 1 : 0
			const hasT = l.tint !== undefined ? 1 : 0
			const bKey = (l.blend || []).map((c) => `${c.input}:${c.range ? 1 : 0}:${c.noise !== undefined ? 1 : 0}`).join(',')
			return `${l.name}|${hasA}${hasN}${hasT}|${bKey}`
		})
		.join(';')
}

function generateShader(layers) {
	let uniformDecls = ''
	let body = ''

	layers.forEach((layer, index) => {
		const prefix = `uL${index}`
		const hasAlbedo = !!layer.textures?.albedo
		const hasNormal = !!layer.textures?.normal
		const hasTint = layer.tint !== undefined
		const isRenderable = hasAlbedo || hasTint

		if (!isRenderable) return

		if (hasAlbedo) uniformDecls += `uniform sampler2D ${prefix}Albedo;\n`
		if (hasNormal) uniformDecls += `uniform sampler2D ${prefix}Normal;\n`
		uniformDecls += `uniform float ${prefix}UVScale;\n`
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
					: layer.name === 'snow'
						? ' * snowBiomeMask'
						: ''

		const normalUvMult = layer.normalUvScale !== undefined ? layer.normalUvScale.toFixed(4) : '1.0'

		if (index === 0) {
			body += `float b0 = (${blendExpr}) * uL0Opacity${biomeGate};\n`
			if (hasAlbedo) {
				body += `vec3 c0 = sampleLayerAlbedo(uL0Albedo, vWorldPos.xz, vWorldPos.y, uL0UVScale, macroWeight, cliffWeight * 0.5)${hasTint ? ' * uL0Tint' : ''};\n`
			} else {
				body += `vec3 c0 = uL0Tint;\n`
			}
			if (hasNormal) {
				body += `vec3 fn = sampleLayerNormal(uL0Normal, vWorldPos.xz * (uL0UVScale * ${normalUvMult}), terrainNormal, detailNormalWeight);\n`
			} else {
				body += `vec3 fn = terrainNormal;\n`
			}
			body += `vec3 fc = c0 * b0;\n`
			body += `float fh = dot(c0, vec3(0.299, 0.587, 0.114));\n`
		} else {
			body += `float b${index} = (${blendExpr}) * ${prefix}Opacity${biomeGate};\n`
			body += `if (b${index} > 0.001) {\n`
			if (hasAlbedo) {
				const cliffScale = layer.name === 'rock' ? 'cliffWeight' : '0.0'
				body += `\tvec3 c${index} = sampleLayerAlbedo(${prefix}Albedo, vWorldPos.xz, vWorldPos.y, ${prefix}UVScale, macroWeight, ${cliffScale})${hasTint ? ` * ${prefix}Tint` : ''};\n`
			} else {
				body += `\tvec3 c${index} = ${prefix}Tint;\n`
			}
			if (hasNormal) {
				body += `\tvec3 n${index} = sampleLayerNormal(${prefix}Normal, vWorldPos.xz * (${prefix}UVScale * ${normalUvMult}), terrainNormal, detailNormalWeight);\n`
			} else {
				body += `\tvec3 n${index} = terrainNormal;\n`
			}
			body += `\tfloat h${index} = dot(c${index}, vec3(0.299, 0.587, 0.114));\n`
			body += `\tfloat hb${index} = heightBlend(fh, h${index}, b${index}, 0.2);\n`
			body += `\tfc = mix(fc, c${index}, hb${index});\n`
			body += `\tfn = mix(fn, n${index}, hb${index});\n`
			body += `\tfh = mix(fh, h${index}, hb${index});\n`
			body += `}\n`
		}
	})

	return { uniformDecls, body }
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
	sunDirection: state.sunDirection,
	sunColor: state.sunColor,
	skyColorZenith: state.skyColorZenith,
	skyColorHorizon: state.skyColorHorizon,
	viewRange: state.viewRange,
	rootSize: state.rootSize,
})

/**
 * Creates and maintains ONE shared ShaderMaterial for the entire GPU-instanced
 * infinite terrain. All layer blend thresholds, tints, scales, opacities, and
 * environment colors are live uniforms — zero shader recompiles on GUI edits.
 */
const useTerrainMaterial = (heightAtlasTexture, normalAtlasTexture, detailTexture) => {
	const params = useTerrainStore(useShallow(selectParams))
	const structureKey = useMemo(() => getLayerStructureKey(params.terrainLayers), [params.terrainLayers])

	const material = useMemo(() => {
		if (!heightAtlasTexture || !normalAtlasTexture || !detailTexture) return null

		const layers = useTerrainStore.getState().terrainLayers
		const { uniformDecls, body } = generateShader(layers)
		const fragSrc = terrainFrag
			.replace('%%LAYER_UNIFORMS%%', uniformDecls)
			.replace('%%CLIMATE%%', climateGlsl)
			.replace('%%ATMOSPHERE%%', atmosphereGlsl)
			.replace('%%LAYER_BODY%%', body)

		const state = useTerrainStore.getState()
		const uniforms = {
			sunColor: { value: hexToFloat3(state.sunColor) },
			sunDirection: { value: state.sunDirection.clone() },
			skyColor: { value: hexToFloat3(state.skyColorZenith) },
			fogColor: { value: hexToFloat3(state.skyColorHorizon) },
			fogDensity: { value: computeFogDensity(state.viewRange, state.rootSize) },
			uWaterLevel: { value: state.waterHeight * state.terrainHeightScale },
			uHeightmapAtlas: { value: heightAtlasTexture },
			uNormalAtlas: { value: normalAtlasTexture },
			uDetailNoise: { value: detailTexture },
			uDesertSlopeAlbedo: { value: getCachedTexture('/assets/images/ground/terrain_sand.jpg', true) },
			uTerrainSize: { value: state.terrainSize },
			uTerrainHeightScale: { value: state.terrainHeightScale },
			uSegments: { value: state.tileResolution },
			u_seed: { value: state.worldSeed },
			u_continentFrequency: { value: state.continentFrequency },
			u_moistureFrequency: { value: state.moistureFrequency },
		}

		layers.forEach((layer, index) => {
			const prefix = `uL${index}`
			const hasAlbedo = !!layer.textures?.albedo
			const hasNormal = !!layer.textures?.normal
			const hasTint = layer.tint !== undefined
			if (!hasAlbedo && !hasTint) return

			if (hasAlbedo) uniforms[`${prefix}Albedo`] = { value: getCachedTexture(layer.textures.albedo, true) }
			if (hasNormal) uniforms[`${prefix}Normal`] = { value: getCachedTexture(layer.textures.normal, false) }
			uniforms[`${prefix}UVScale`] = { value: layer.uvScale ?? 0.02 }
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

		return new ShaderMaterial({
			uniforms: assignLightUniforms(uniforms),
			vertexShader: terrainVert,
			fragmentShader: fragSrc,
			lights: true,
		})
	}, [structureKey, heightAtlasTexture, normalAtlasTexture, detailTexture])

	// Live uniform sync (zero recompilation, zero texture reload)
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
		u.sunDirection.value.copy(params.sunDirection)
		setColorHex(u.sunColor, params.sunColor)
		setColorHex(u.skyColor, params.skyColorZenith)
		setColorHex(u.fogColor, params.skyColorHorizon)
		u.fogDensity.value = computeFogDensity(params.viewRange, params.rootSize)

		params.terrainLayers.forEach((layer, index) => {
			const prefix = `uL${index}`
			if (u[`${prefix}UVScale`]) u[`${prefix}UVScale`].value = layer.uvScale ?? 0.02
			if (u[`${prefix}Opacity`]) u[`${prefix}Opacity`].value = layer.opacity ?? 1.0
			if (u[`${prefix}Tint`] && layer.tint !== undefined) setColorHex(u[`${prefix}Tint`], layer.tint)
			if (u[`${prefix}Albedo`] && layer.textures?.albedo) u[`${prefix}Albedo`].value = getCachedTexture(layer.textures.albedo, true)
			if (u[`${prefix}Normal`] && layer.textures?.normal) u[`${prefix}Normal`].value = getCachedTexture(layer.textures.normal, false)

			;(layer.blend || []).forEach((cond, cIdx) => {
				const condUniform = u[`${prefix}C${cIdx}`]
				if (condUniform && cond.range) {
					condUniform.value.set(cond.range[0], cond.range[1], cond.noise ?? 0)
				}
			})
		})
	}, [material, params, heightAtlasTexture, normalAtlasTexture, detailTexture])

	// Register the single terrain material with CSM for shadow reception
	useCSMMaterial(material)

	useEffect(() => {
		return () => {
			material?.dispose()
		}
	}, [material])

	return material
}

export default useTerrainMaterial
