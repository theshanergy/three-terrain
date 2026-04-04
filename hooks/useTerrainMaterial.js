import { useMemo, useEffect, useRef } from 'react'
import { ShaderMaterial, TextureLoader, RepeatWrapping, UniformsLib, UniformsUtils } from 'three'
import { useFrame } from '@react-three/fiber'
import { useShallow } from 'zustand/react/shallow'
import useTerrainStore from '../store/terrainStore'
import { BUFFER_SIZE } from '../config/renderer'
import { setColorHex, computeFogDensity } from '../utils/uniforms'
import { hexToFloat3 } from '../utils/math'
import { getCSM } from '../components/Sun'

import terrainVert from '../shaders/terrain/terrain.vert.glsl?raw'
import terrainFrag from '../shaders/terrain/terrain.frag.glsl?raw'
import terrainNormalGlsl from '../shaders/terrain/terrain_normal.glsl?raw'

// Copies light uniform entries into an existing uniforms object without cloning
// textures (avoids the render-target clone bug in UniformsUtils.merge).
function assignLightUniforms(target) {
	for (const key in UniformsLib.lights) {
		if (!(key in target)) {
			target[key] = UniformsUtils.clone({ [key]: UniformsLib.lights[key] })[key]
		}
	}
	return target
}

// ---------------------------------------------------------------------------
// Shader code generation from layer config
// ---------------------------------------------------------------------------

// Map blend condition input names to GLSL variable names
const INPUT_VARS = {
	height: 'normalizedHeight',
	slope: 'slopeAmount',
	erosion: 'erosion',
	grassCoverage: 'grassCoverage',
	trees: 'trees',
	cameraDistance: 'cameraHorizDist',
}

// Build a GLSL expression for a single blend factor from layer conditions
function buildBlendExpr(conditions) {
	if (!conditions || conditions.length === 0) return '1.0'
	return conditions
		.map((c) => {
			const v = INPUT_VARS[c.input]
			if (!c.range) return v
			const noiseStr = c.noise ? ` + breakup * ${c.noise.toFixed(4)}` : ''
			return `smoothstep(${c.range[0].toFixed(4)}, ${c.range[1].toFixed(4)}, ${v}${noiseStr})`
		})
		.join(' * ')
}

// Generate all dynamic GLSL: uniform declarations and the layer body
function generateShader(layers) {
	let uniformDecls = ''
	let body = ''

	layers.forEach((layer, i) => {
		const p = `uL${i}`
		const hasAlbedo = !!layer.textures?.albedo
		const hasNormal = !!layer.textures?.normal
		const hasTint = layer.tint !== undefined

		// --- Uniform declarations ---
		if (hasAlbedo) uniformDecls += `uniform sampler2D ${p}Albedo;\n`
		if (hasNormal) uniformDecls += `uniform sampler2D ${p}Normal;\n`
		uniformDecls += `uniform float ${p}UVScale;\n`
		if (hasTint) uniformDecls += `uniform vec3 ${p}Tint;\n`

		// --- Blend weight ---
		body += `float b${i} = ${buildBlendExpr(layer.blend)};\n`
		if (layer.opacity !== undefined && layer.opacity !== 1.0) {
			body += `b${i} *= ${layer.opacity.toFixed(4)};\n`
		}

		// --- Color sampling ---
		if (!hasAlbedo && !hasTint) {
			body += `b${i} = 0.0;\n`
			body += `vec3 c${i} = vec3(0.0);\n`
		} else if (hasAlbedo) {
			body += `vec2 uv${i} = vWorldPos.xz * ${p}UVScale;\n`
			if (hasTint) {
				body += `vec3 c${i} = texture2D(${p}Albedo, uv${i}).rgb * ${p}Tint;\n`
			} else {
				body += `vec3 c${i} = texture2D(${p}Albedo, uv${i}).rgb;\n`
			}
		} else {
			body += `vec3 c${i} = ${p}Tint;\n`
		}

		// --- Normal sampling ---
		if (hasNormal) {
			const uvRef = hasAlbedo ? `uv${i}` : `vWorldPos.xz * ${p}UVScale`
			body += `vec3 ns${i} = texture2D(${p}Normal, ${uvRef}).xyz * 2.0 - 1.0;\n`
			body += `vec3 n${i} = normalize(vec3(ns${i}.x + terrainNormal.x, abs(ns${i}.z) * terrainNormal.y, ns${i}.y + terrainNormal.z));\n`
		} else {
			body += `vec3 n${i} = terrainNormal;\n`
		}

		// --- Composite ---
		if (i === 0) {
			body += `vec3 fc = c0 * b0;\nvec3 fn = n0;\n`
			body += `float fh = dot(c0, vec3(0.299, 0.587, 0.114));\n`
		} else {
			body += `float h${i} = dot(c${i}, vec3(0.299, 0.587, 0.114));\n`
			body += `float hb${i} = heightBlend(fh, h${i}, b${i}, 0.2);\n`
			body += `fc = mix(fc, c${i}, hb${i});\nfn = mix(fn, n${i}, hb${i});\n`
			body += `fh = mix(fh, h${i}, hb${i});\n`
		}
	})

	// Detail breakup
	body += `fc *= 1.0 + breakup * 0.15;\n`

	return { uniformDecls, body }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

const selectParams = (state) => ({
	terrainLayers: state.terrainLayers,
	terrainSize: state.terrainSize,
	terrainHeightScale: state.terrainHeightScale,
	sunColor: state.sunColor,
	skyColorHorizon: state.skyColorHorizon,
	viewRange: state.viewRange,
	rootSize: state.rootSize,
})

/**
 * Creates a ShaderMaterial with config-driven terrain layer blending.
 * Uses Three.js standard Lambert lighting with CSM cascade shadow maps.
 */
const useTerrainMaterial = (heightmapTexture, detailTexture, coverageOrigin, coverageSize) => {
	const params = useTerrainStore(useShallow(selectParams))
	const materialRef = useRef(null)

	// Load albedo and normal textures referenced by layers
	const layerTextures = useMemo(() => {
		const loader = new TextureLoader()
		return params.terrainLayers.map((layer) => {
			const textures = {}
			for (const key of ['albedo', 'normal']) {
				const path = layer.textures?.[key]
				if (path) {
					const tex = loader.load(path)
					tex.wrapS = tex.wrapT = RepeatWrapping
					tex.anisotropy = 8
					textures[key] = tex
				}
			}
			return textures
		})
	}, [params.terrainLayers])

	// Pre-generate shader source from layer config
	const shaderCode = useMemo(() => generateShader(params.terrainLayers), [params.terrainLayers])

	const material = useMemo(() => {
		if (!heightmapTexture || !detailTexture) return null

		const fogDensity = computeFogDensity(params.viewRange, params.rootSize)

		// Build fragment shader from template
		let fragSrc = terrainFrag
			.replace('%%HEIGHTMAP_SIZE%%', BUFFER_SIZE.toFixed(1))
			.replace('%%TERRAIN_NORMAL%%', terrainNormalGlsl)
			.replace('%%LAYER_UNIFORMS%%', shaderCode.uniformDecls)
			.replace('%%LAYER_BODY%%', shaderCode.body)

		// Build uniforms
		const uniforms = {
			sunColor: { value: hexToFloat3(params.sunColor) },
			fogColor: { value: hexToFloat3(params.skyColorHorizon) },
			fogDensity: { value: fogDensity },
			uHeightmap: { value: heightmapTexture },
			uDetailNoise: { value: detailTexture },
			uTerrainSize: { value: params.terrainSize },
			uTerrainHeightScale: { value: params.terrainHeightScale },
			uCoverageOrigin: { value: [coverageOrigin[0], coverageOrigin[1]] },
			uCoverageSize: { value: coverageSize },
		}

		// Per-layer uniforms
		params.terrainLayers.forEach((layer, i) => {
			const prefix = `uL${i}`
			const tex = layerTextures[i]
			if (tex.albedo) uniforms[`${prefix}Albedo`] = { value: tex.albedo }
			if (tex.normal) uniforms[`${prefix}Normal`] = { value: tex.normal }
			uniforms[`${prefix}UVScale`] = { value: layer.uvScale || 0.02 }
			if (layer.tint !== undefined) uniforms[`${prefix}Tint`] = { value: hexToFloat3(layer.tint) }
		})

		const mat = new ShaderMaterial({
			uniforms: assignLightUniforms(uniforms),
			vertexShader: terrainVert,
			fragmentShader: fragSrc,
			lights: true,
		})

		materialRef.current = mat
		return mat
	}, [heightmapTexture, detailTexture, layerTextures, shaderCode])

	// Keep uniforms in sync with store changes
	useEffect(() => {
		if (!materialRef.current) return
		const u = materialRef.current.uniforms
		u.uTerrainSize.value = params.terrainSize
		u.uTerrainHeightScale.value = params.terrainHeightScale
		u.uCoverageOrigin.value[0] = coverageOrigin[0]
		u.uCoverageOrigin.value[1] = coverageOrigin[1]
		u.uCoverageSize.value = coverageSize
		setColorHex(u.sunColor, params.sunColor)
		setColorHex(u.fogColor, params.skyColorHorizon)
		u.fogDensity.value = computeFogDensity(params.viewRange, params.rootSize)
	}, [params, coverageOrigin, coverageSize])

	// Register terrain material with CSM when available
	const csmMaterial = useRef(null)
	useFrame(() => {
		const mat = materialRef.current
		if (!mat || mat === csmMaterial.current) return
		const csm = getCSM()
		if (csm) {
			csm.setupMaterial(mat)
			mat.needsUpdate = true
			csmMaterial.current = mat
		}
	})

	useEffect(() => {
		const currentMaterial = material
		return () => {
			if (currentMaterial) currentMaterial.dispose()
		}
	}, [material])

	return material
}

export default useTerrainMaterial
