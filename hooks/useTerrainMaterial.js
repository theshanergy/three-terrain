import { useMemo, useEffect, useRef } from 'react'
import { RawShaderMaterial, TextureLoader, RepeatWrapping, Vector3 } from 'three'
import { useFrame } from '@react-three/fiber'
import { useShallow } from 'zustand/react/shallow'
import useTerrainStore from '../store/terrainStore'
import { BUFFER_SIZE } from '../config/renderer'

import terrainVert from '../shaders/terrain/terrain.vert.glsl?raw'
import terrainFrag from '../shaders/terrain/terrain.frag.glsl?raw'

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
	sunDirection: state.sunDirection,
	sunColor: state.sunColor,
	skyColorHorizon: state.skyColorHorizon,
	viewRange: state.viewRange,
	rootSize: state.rootSize,
})

/**
 * Creates a RawShaderMaterial with config-driven terrain layer blending.
 * Uses the same simple diffuse lighting model as the grass shader so both
 * blend seamlessly at their boundary.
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

		const fogDensity = 1.0 / (params.viewRange * params.rootSize)

		// Build fragment shader from template
		let fragSrc = terrainFrag
			.replace('%%HEIGHTMAP_SIZE%%', BUFFER_SIZE.toFixed(1))
			.replace('%%LAYER_UNIFORMS%%', shaderCode.uniformDecls)
			.replace('%%LAYER_BODY%%', shaderCode.body)

		// Build uniforms
		const uniforms = {
			sunColor: { value: [...params.sunColor] },
			lightDir: { value: [...params.sunDirection] },
			fogColor: { value: [...params.skyColorHorizon] },
			fogDensity: { value: fogDensity },
			uHeightmap: { value: heightmapTexture },
			uDetailNoise: { value: detailTexture },
			uTerrainSize: { value: params.terrainSize },
			uTerrainHeightScale: { value: params.terrainHeightScale },
			uCoverageOrigin: { value: [coverageOrigin[0], coverageOrigin[1]] },
			uCoverageSize: { value: coverageSize },
			uCameraPos: { value: [0.0, 0.0, 0.0] },
		}

		// Per-layer uniforms
		params.terrainLayers.forEach((layer, i) => {
			const prefix = `uL${i}`
			const tex = layerTextures[i]
			if (tex.albedo) uniforms[`${prefix}Albedo`] = { value: tex.albedo }
			if (tex.normal) uniforms[`${prefix}Normal`] = { value: tex.normal }
			uniforms[`${prefix}UVScale`] = { value: layer.uvScale || 0.02 }
			if (layer.tint !== undefined) uniforms[`${prefix}Tint`] = { value: [...layer.tint] }
		})

		const mat = new RawShaderMaterial({
			uniforms,
			vertexShader: terrainVert,
			fragmentShader: fragSrc,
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
		u.sunColor.value[0] = params.sunColor[0]
		u.sunColor.value[1] = params.sunColor[1]
		u.sunColor.value[2] = params.sunColor[2]
		u.lightDir.value[0] = params.sunDirection[0]
		u.lightDir.value[1] = params.sunDirection[1]
		u.lightDir.value[2] = params.sunDirection[2]
		u.fogColor.value[0] = params.skyColorHorizon[0]
		u.fogColor.value[1] = params.skyColorHorizon[1]
		u.fogColor.value[2] = params.skyColorHorizon[2]
		u.fogDensity.value = 1.0 / (params.viewRange * params.rootSize)
	}, [params, coverageOrigin, coverageSize])

	// Per-frame: update camera position uniform
	useFrame(({ camera }) => {
		if (!materialRef.current) return
		const u = materialRef.current.uniforms
		u.uCameraPos.value[0] = camera.position.x
		u.uCameraPos.value[1] = camera.position.y
		u.uCameraPos.value[2] = camera.position.z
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
