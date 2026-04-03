import { useMemo, useEffect, useRef } from 'react'
import { MeshStandardMaterial, Vector2, TextureLoader, RepeatWrapping, SRGBColorSpace } from 'three'
import { useShallow } from 'zustand/react/shallow'
import useTerrainStore from '../store/terrainStore'
import { BUFFER_SIZE } from '../config/renderer'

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
		const hasRoughness = !!layer.textures?.roughness

		const hasTint = layer.tint !== undefined

		// --- Uniform declarations ---
		if (hasAlbedo) uniformDecls += `uniform sampler2D ${p}Albedo;\n`
		if (hasNormal) uniformDecls += `uniform sampler2D ${p}Normal;\n`
		if (hasRoughness) uniformDecls += `uniform sampler2D ${p}Roughness;\n`
		uniformDecls += `uniform float ${p}UVScale;\n`
		if (hasTint) uniformDecls += `uniform vec3 ${p}Tint;\n`

		// --- Blend weight ---
		body += `float b${i} = ${buildBlendExpr(layer.blend)};\n`
		if (layer.opacity !== undefined && layer.opacity !== 1.0) {
			body += `b${i} *= ${layer.opacity.toFixed(4)};\n`
		}

		// --- Color sampling ---
		if (!hasAlbedo && !hasTint) {
			// No visual content — zero the blend so this layer is placement-only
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

		// --- Roughness ---
		if (hasRoughness) {
			const uvRef = hasAlbedo ? `uv${i}` : `vWorldPos.xz * ${p}UVScale`
			body += `float r${i} = texture2D(${p}Roughness, ${uvRef}).r;\n`
		} else {
			body += `float r${i} = ${(layer.roughnessValue || 0.85).toFixed(4)};\n`
		}

		// --- Composite ---
		if (i === 0) {
			body += `vec3 fc = c0 * b0;\nvec3 fn = n0;\nfloat fr = r0;\n`
		} else {
			body += `fc = mix(fc, c${i}, b${i});\nfn = mix(fn, n${i}, b${i});\nfr = mix(fr, r${i}, b${i});\n`
		}
	})

	// Detail breakup and output
	body += `fc *= 1.0 + breakup * 0.15;\n`
	body += `diffuseColor.rgb = fc;\nblendedNormal = fn;\nblendedRoughness = fr;\n`

	return { uniformDecls, body }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

const selectParams = (state) => ({
	terrainLayers: state.terrainLayers,
	terrainSize: state.terrainSize,
	terrainHeightScale: state.terrainHeightScale,
})

/**
 * Creates a MeshStandardMaterial with config-driven terrain layer blending.
 * Shader code is generated dynamically from terrainLayers so each biome
 * can specify entirely different textures and blend rules.
 */
const useTerrainMaterial = (heightmapTexture, detailTexture, coverageOrigin, coverageSize) => {
	const params = useTerrainStore(useShallow(selectParams))
	const shaderRef = useRef(null)
	const paramsRef = useRef(params)
	paramsRef.current = params

	// Load all textures referenced by layers
	const layerTextures = useMemo(() => {
		const loader = new TextureLoader()
		return params.terrainLayers.map((layer) => {
			const textures = {}
			for (const [key, path] of Object.entries(layer.textures || {})) {
				const tex = loader.load(path)
				tex.wrapS = tex.wrapT = RepeatWrapping
				if (key === 'albedo') tex.colorSpace = SRGBColorSpace
				tex.anisotropy = 8
				textures[key] = tex
			}
			return textures
		})
	}, [params.terrainLayers])

	// Pre-generate shader source from layer config
	const shaderCode = useMemo(() => generateShader(params.terrainLayers), [params.terrainLayers])

	const material = useMemo(() => {
		if (!heightmapTexture || !detailTexture) return null
		shaderRef.current = null

		const mat = new MeshStandardMaterial({
			// normalMap reference triggers USE_NORMALMAP define in the standard shader
			normalMap: detailTexture,
		})

		mat.onBeforeCompile = (shader) => {
			const p = paramsRef.current

			// Core uniforms
			shader.uniforms.uHeightmap = { value: heightmapTexture }
			shader.uniforms.uDetailNoise = { value: detailTexture }
			shader.uniforms.uTerrainSize = { value: p.terrainSize }
			shader.uniforms.uTerrainHeightScale = { value: p.terrainHeightScale }
			shader.uniforms.uCoverageOrigin = { value: new Vector2(coverageOrigin[0], coverageOrigin[1]) }
			shader.uniforms.uCoverageSize = { value: coverageSize }

			// Per-layer uniforms
			p.terrainLayers.forEach((layer, i) => {
				const prefix = `uL${i}`
				const tex = layerTextures[i]
				if (tex.albedo) shader.uniforms[`${prefix}Albedo`] = { value: tex.albedo }
				if (tex.normal) shader.uniforms[`${prefix}Normal`] = { value: tex.normal }
				if (tex.roughness) shader.uniforms[`${prefix}Roughness`] = { value: tex.roughness }
				shader.uniforms[`${prefix}UVScale`] = { value: layer.uvScale || 0.02 }
				if (layer.tint !== undefined) shader.uniforms[`${prefix}Tint`] = { value: [...layer.tint] }
			})

			// ---- Vertex shader: pass world position ----
			shader.vertexShader = shader.vertexShader.replace(
				'#include <common>',
				`#include <common>
				varying vec3 vWorldPos;`
			)
			shader.vertexShader = shader.vertexShader.replace(
				'#include <worldpos_vertex>',
				`#include <worldpos_vertex>
				vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;`
			)

			// ---- Fragment shader: declarations ----
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <common>',
				`#include <common>
				varying vec3 vWorldPos;

				uniform sampler2D uHeightmap;
				uniform sampler2D uDetailNoise;
				uniform float uTerrainSize;
				uniform float uTerrainHeightScale;
				uniform vec2 uCoverageOrigin;
				uniform float uCoverageSize;

				${shaderCode.uniformDecls}

				// Globals written by layer compositing, read by later includes
				vec3 blendedNormal = vec3(0.0, 1.0, 0.0);
				float blendedRoughness = 0.85;

				// Derive surface normal from the heightmap — continuous across LOD tile boundaries.
				vec3 getTerrainNormal(vec2 hmUV) {
					float texelSize = 1.0 / ${BUFFER_SIZE}.0;
					float worldStep = texelSize * uCoverageSize;
					float hL = texture2D(uHeightmap, hmUV + vec2(-texelSize, 0.0)).r * uTerrainHeightScale;
					float hR = texture2D(uHeightmap, hmUV + vec2( texelSize, 0.0)).r * uTerrainHeightScale;
					float hD = texture2D(uHeightmap, hmUV + vec2(0.0, -texelSize)).r * uTerrainHeightScale;
					float hU = texture2D(uHeightmap, hmUV + vec2(0.0,  texelSize)).r * uTerrainHeightScale;
					return normalize(vec3(
						-(hR - hL) / (2.0 * worldStep),
						1.0,
						-(hU - hD) / (2.0 * worldStep)
					));
				}
				`
			)

			// ---- Fragment shader: layer blending in map_fragment ----
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <map_fragment>',
				`#include <map_fragment>
				{
					// Compute terrain UV from world position relative to coverage window
					vec2 terrainUV = clamp((vWorldPos.xz - uCoverageOrigin) / uCoverageSize, 0.0, 1.0);

					// Sample erosion data: R=height, G=erosionOcclusion, B=grassCoverage, A=trees
					vec4 hmData = texture2D(uHeightmap, terrainUV);
					float erosion = clamp(hmData.g * 2.0 - 1.0 + 0.5, 0.0, 1.0);
					float grassCoverage = hmData.b;
					float trees = hmData.a * 2.0 - 1.0;

					// Detail noise for surface breakup (tiles at terrainSize)
					float breakup = texture2D(uDetailNoise, fract(vWorldPos.xz / uTerrainSize + 0.5)).x;

					// Normalized height and slope from heightmap-derived normal
					float normalizedHeight = vWorldPos.y / uTerrainHeightScale;
					vec3 terrainNormal = getTerrainNormal(terrainUV);
					float slopeAmount = 1.0 - terrainNormal.y;

					// Horizontal distance from camera (world units) for near-camera layer blending
					float cameraHorizDist = length(vWorldPos.xz - cameraPosition.xz);

					// --- Generated layer blend, sample, and composite ---
					${shaderCode.body}
				}
				`
			)

			// ---- Roughness from layer blending ----
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <roughnessmap_fragment>',
				`float roughnessFactor = blendedRoughness;`
			)

			// ---- Normal from layer blending ----
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <normal_fragment_maps>',
				`normal = normalize((viewMatrix * vec4(blendedNormal, 0.0)).xyz);`
			)

			// ---- Analytical height fog + aerial perspective ----
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <fog_fragment>',
				`{
					float camHeight  = cameraPosition.y;
					float fragHeight = vWorldPos.y;
					float dist       = length(vWorldPos.xyz - cameraPosition);
					float dh         = fragHeight - camHeight;

					// Height falloff: density halves every half-terrain-height
					float heightFalloff = 2.0 / uTerrainHeightScale;
					float baseDensity = fogDensity * 3.5;

					// Integrate density along ray
					float fogIntegral;
					if (abs(dh) < 0.01) {
						fogIntegral = baseDensity * exp(-heightFalloff * camHeight) * dist;
					} else {
						fogIntegral = baseDensity * exp(-heightFalloff * camHeight)
							* (1.0 - exp(-heightFalloff * dh))
							/ (heightFalloff * dh) * dist;
					}

					float fogFactor = clamp(1.0 - exp(-(fogIntegral * fogIntegral)), 0.0, 1.0);

					// Aerial perspective: slight blue shift at distance
					vec3 aerialColor = fogColor + vec3(-0.04, 0.02, 0.06) * fogFactor * 0.5;
					gl_FragColor.rgb = mix(gl_FragColor.rgb, aerialColor, fogFactor);
				}`
			)

			shaderRef.current = shader
		}

		mat.fog = true
		mat.needsUpdate = true
		return mat
	}, [heightmapTexture, detailTexture, layerTextures, shaderCode])

	// Update only dynamic uniforms — no shader recompilation needed
	useEffect(() => {
		const shader = shaderRef.current
		if (!shader) return
		shader.uniforms.uTerrainSize.value = params.terrainSize
		shader.uniforms.uTerrainHeightScale.value = params.terrainHeightScale
		shader.uniforms.uCoverageOrigin.value.set(coverageOrigin[0], coverageOrigin[1])
		shader.uniforms.uCoverageSize.value = coverageSize
	}, [params, coverageOrigin, coverageSize])

	useEffect(() => {
		const currentMaterial = material
		return () => {
			if (currentMaterial) currentMaterial.dispose()
		}
	}, [material])

	return material
}

export default useTerrainMaterial
