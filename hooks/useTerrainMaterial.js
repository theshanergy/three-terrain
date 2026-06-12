import { useMemo, useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react'
import { ShaderMaterial, TextureLoader, RepeatWrapping } from 'three'
import { useShallow } from 'zustand/react/shallow'

import useTerrainStore from '../store/terrainStore'
import useCSMMaterial from './useCSMMaterial'
import { ROOT_BLEND_MAP_SIZE } from '../config/renderer'
import { setColorHex, computeFogDensity, assignLightUniforms } from '../utils/uniforms'
import { hexToFloat3 } from '../utils/math'

import terrainVert from '../shaders/terrain/terrain.vert.glsl?raw'
import terrainFrag from '../shaders/terrain/terrain.frag.glsl?raw'
import terrainNormalGlsl from '../shaders/terrain/terrain_normal.glsl?raw'

const INPUT_VARS = {
	height: 'normalizedHeight',
	slope: 'slopeAmount',
	erosion: 'erosion',
	grassCoverage: 'grassCoverage',
	trees: 'trees',
	cameraDistance: 'cameraHorizDist',
}

function buildBlendExpr(conditions) {
	if (!conditions || conditions.length === 0) return '1.0'
	return conditions
		.map((condition) => {
			const valueRef = INPUT_VARS[condition.input]
			if (!condition.range) return valueRef
			const noiseStr = condition.noise ? ` + breakup * ${condition.noise.toFixed(4)}` : ''
			return `smoothstep(${condition.range[0].toFixed(4)}, ${condition.range[1].toFixed(4)}, ${valueRef}${noiseStr})`
		})
		.join(' * ')
}

function generateShader(layers) {
	let uniformDecls = ''
	let body = ''

	layers.forEach((layer, index) => {
		const prefix = `uL${index}`
		const hasAlbedo = !!layer.textures?.albedo
		const hasNormal = !!layer.textures?.normal
		const hasTint = layer.tint !== undefined

		if (hasAlbedo) uniformDecls += `uniform sampler2D ${prefix}Albedo;\n`
		if (hasNormal) uniformDecls += `uniform sampler2D ${prefix}Normal;\n`
		uniformDecls += `uniform float ${prefix}UVScale;\n`
		if (hasTint) uniformDecls += `uniform vec3 ${prefix}Tint;\n`

		body += `float b${index} = ${buildBlendExpr(layer.blend)};\n`
		if (layer.opacity !== undefined && layer.opacity !== 1.0) {
			body += `b${index} *= ${layer.opacity.toFixed(4)};\n`
		}

		if (!hasAlbedo && !hasTint) {
			body += `b${index} = 0.0;\n`
			body += `vec3 c${index} = vec3(0.0);\n`
		} else if (hasAlbedo) {
			body += `vec2 uv${index} = vWorldPos.xz * ${prefix}UVScale;\n`
			if (hasTint) {
				body += `vec3 c${index} = texture2D(${prefix}Albedo, uv${index}).rgb * ${prefix}Tint;\n`
			} else {
				body += `vec3 c${index} = texture2D(${prefix}Albedo, uv${index}).rgb;\n`
			}
		} else {
			body += `vec3 c${index} = ${prefix}Tint;\n`
		}

		if (hasNormal) {
			const uvRef = hasAlbedo ? `uv${index}` : `vWorldPos.xz * ${prefix}UVScale`
			body += `vec3 ns${index} = texture2D(${prefix}Normal, ${uvRef}).xyz * 2.0 - 1.0;\n`
			body += `vec3 n${index} = normalize(vec3(ns${index}.x + terrainNormal.x, abs(ns${index}.z) * terrainNormal.y, ns${index}.y + terrainNormal.z));\n`
		} else {
			body += `vec3 n${index} = terrainNormal;\n`
		}

		if (index === 0) {
			body += `vec3 fc = c0 * b0;\nvec3 fn = n0;\n`
			body += `float fh = dot(c0, vec3(0.299, 0.587, 0.114));\n`
		} else {
			body += `float h${index} = dot(c${index}, vec3(0.299, 0.587, 0.114));\n`
			body += `float hb${index} = heightBlend(fh, h${index}, b${index}, 0.2);\n`
			body += `fc = mix(fc, c${index}, hb${index});\nfn = mix(fn, n${index}, hb${index});\n`
			body += `fh = mix(fh, h${index}, hb${index});\n`
		}
	})

	body += `fc *= 1.0 + breakup * 0.15;\n`

	return { uniformDecls, body }
}

const selectParams = (state) => ({
	terrainLayers: state.terrainLayers,
	terrainSize: state.terrainSize,
	terrainHeightScale: state.terrainHeightScale,
	sunColor: state.sunColor,
	skyColorHorizon: state.skyColorHorizon,
	viewRange: state.viewRange,
	rootSize: state.rootSize,
})

const useTerrainMaterial = (rootEntries, detailTexture) => {
	const params = useTerrainStore(useShallow(selectParams))
	const materialCacheRef = useRef(new Map())
	const [cacheVersion, setCacheVersion] = useState(0)

	const layerTextures = useMemo(() => {
		const loader = new TextureLoader()
		return params.terrainLayers.map((layer) => {
			const textures = {}
			for (const key of ['albedo', 'normal']) {
				const path = layer.textures?.[key]
				if (path) {
					const texture = loader.load(path)
					texture.wrapS = texture.wrapT = RepeatWrapping
					texture.anisotropy = 8
					textures[key] = texture
				}
			}
			return textures
		})
	}, [params.terrainLayers])

	const shaderCode = useMemo(() => generateShader(params.terrainLayers), [params.terrainLayers])

	// One shared source string for all per-root materials. Sharing the string
	// instance keeps the renderer's shader-cache lookups cheap (V8 caches the
	// string hash) instead of re-hashing a fresh multi-KB string per material.
	const fragSrc = useMemo(
		() =>
			terrainFrag
				.replace('%%HEIGHTMAP_SIZE%%', ROOT_BLEND_MAP_SIZE.toFixed(1))
				.replace('%%TERRAIN_NORMAL%%', terrainNormalGlsl)
				.replace('%%LAYER_UNIFORMS%%', shaderCode.uniformDecls)
				.replace('%%LAYER_BODY%%', shaderCode.body),
		[shaderCode]
	)

	const createMaterial = useCallback((rootEntry) => {
		const fogDensity = computeFogDensity(params.viewRange, params.rootSize)

		const uniforms = {
			sunColor: { value: hexToFloat3(params.sunColor) },
			fogColor: { value: hexToFloat3(params.skyColorHorizon) },
			fogDensity: { value: fogDensity },
			uHeightmap: { value: rootEntry.texture },
			uDetailNoise: { value: detailTexture },
			uTerrainSize: { value: params.terrainSize },
			uTerrainHeightScale: { value: params.terrainHeightScale },
			uCoverageOrigin: { value: [rootEntry.sampleOrigin[0], rootEntry.sampleOrigin[1]] },
			uCoverageSize: { value: rootEntry.sampleSize },
		}

		params.terrainLayers.forEach((layer, index) => {
			const prefix = `uL${index}`
			const textures = layerTextures[index]
			if (textures.albedo) uniforms[`${prefix}Albedo`] = { value: textures.albedo }
			if (textures.normal) uniforms[`${prefix}Normal`] = { value: textures.normal }
			uniforms[`${prefix}UVScale`] = { value: layer.uvScale || 0.02 }
			if (layer.tint !== undefined) uniforms[`${prefix}Tint`] = { value: hexToFloat3(layer.tint) }
		})

		return new ShaderMaterial({
			uniforms: assignLightUniforms(uniforms),
			vertexShader: terrainVert,
			fragmentShader: fragSrc,
			lights: true,
		})
	}, [detailTexture, layerTextures, fragSrc])

	const materialSignature = useMemo(() => ({
		layerTextures,
		shaderCode,
		detailTexture,
	}), [layerTextures, shaderCode, detailTexture])

	useEffect(() => {
		for (const material of materialCacheRef.current.values()) {
			material.dispose()
		}
		materialCacheRef.current.clear()
		setCacheVersion((version) => version + 1)
	}, [materialSignature])

	useEffect(() => {
		let changed = false
		const activeKeys = new Set(rootEntries.keys())

		for (const [key, material] of materialCacheRef.current) {
			if (!activeKeys.has(key)) {
				material.dispose()
				materialCacheRef.current.delete(key)
				changed = true
			}
		}

		if (detailTexture) {
			for (const [key, rootEntry] of rootEntries) {
				if (!materialCacheRef.current.has(key)) {
					materialCacheRef.current.set(key, createMaterial(rootEntry))
					changed = true
				}
			}
		}

		if (changed) setCacheVersion((version) => version + 1)
	}, [createMaterial, detailTexture, rootEntries])

	useLayoutEffect(() => {
		for (const [key, material] of materialCacheRef.current) {
			const rootEntry = rootEntries.get(key)
			if (!rootEntry) continue
			const uniforms = material.uniforms
			uniforms.uHeightmap.value = rootEntry.texture
			uniforms.uDetailNoise.value = detailTexture
			uniforms.uTerrainSize.value = params.terrainSize
			uniforms.uTerrainHeightScale.value = params.terrainHeightScale
			uniforms.uCoverageOrigin.value[0] = rootEntry.sampleOrigin[0]
			uniforms.uCoverageOrigin.value[1] = rootEntry.sampleOrigin[1]
			uniforms.uCoverageSize.value = rootEntry.sampleSize
			setColorHex(uniforms.sunColor, params.sunColor)
			setColorHex(uniforms.fogColor, params.skyColorHorizon)
			uniforms.fogDensity.value = computeFogDensity(params.viewRange, params.rootSize)
		}
	}, [detailTexture, params, rootEntries])

	// Register all cached materials with CSM for shadow reception
	useCSMMaterial(materialCacheRef.current.values())

	useEffect(() => {
		return () => {
			for (const material of materialCacheRef.current.values()) {
				material.dispose()
			}
			materialCacheRef.current.clear()
		}
	}, [])

	return useMemo(() => new Map(materialCacheRef.current), [cacheVersion])
}

export default useTerrainMaterial
