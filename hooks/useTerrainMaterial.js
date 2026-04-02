import { useMemo, useEffect, useRef } from 'react'
import { MeshStandardMaterial, Vector2 } from 'three'
import { useShallow } from 'zustand/react/shallow'
import useTerrainStore from '../store/terrainStore'
import { BUFFER_SIZE } from '../config/terrain'

const selectMaterialParams = (state) => ({
	waterHeight: state.waterHeight,
	grassHeight: state.grassHeight,
	snowHeight: state.snowHeight,
	cliffColor: state.cliffColor,
	dirtColor: state.dirtColor,
	grassColor1: state.grassColor1,
	grassColor2: state.grassColor2,
	sandColor: state.sandColor,
	snowColor: state.snowColor,
	terrainSize: state.terrainSize,
	terrainHeightScale: state.terrainHeightScale,
})
/**
 * Creates a MeshStandardMaterial with procedural terrain coloring.
 * Uses onBeforeCompile to inject:
 *   - Heightmap + detail noise texture sampling in fragment shader
 *   - Procedural color blending based on height, slope, and erosion data
 *
 * @param {THREE.Texture} heightmapTexture - GPU erosion heightmap (RGBA float)
 * @param {THREE.Texture} detailTexture - Detail noise texture
 * @param {number[]} coverageOrigin - [x, z] world origin of heightmap coverage
 * @param {number} coverageSize - World size of heightmap coverage
 */
const useTerrainMaterial = (heightmapTexture, detailTexture, coverageOrigin, coverageSize) => {
	const matParams = useTerrainStore(useShallow(selectMaterialParams))
	const shaderRef = useRef(null)
	const matParamsRef = useRef(matParams)
	matParamsRef.current = matParams

	const material = useMemo(() => {
		if (!heightmapTexture || !detailTexture) return null
		shaderRef.current = null

		const mat = new MeshStandardMaterial({
			// Need normalMap reference to trigger USE_NORMALMAP define
			normalMap: detailTexture,
		})
		mat.onBeforeCompile = (shader) => {
			// Add custom uniforms
			const p = matParamsRef.current
			shader.uniforms.uHeightmap = { value: heightmapTexture }
			shader.uniforms.uDetailNoise = { value: detailTexture }
			shader.uniforms.uTerrainSize = { value: p.terrainSize }
			shader.uniforms.uTerrainHeightScale = { value: p.terrainHeightScale }
			shader.uniforms.uWaterHeight = { value: p.waterHeight }
			shader.uniforms.uGrassHeight = { value: p.grassHeight }
			shader.uniforms.uSnowHeight = { value: p.snowHeight }
			shader.uniforms.uCliffColor = { value: p.cliffColor }
			shader.uniforms.uDirtColor = { value: p.dirtColor }
			shader.uniforms.uGrassColor1 = { value: p.grassColor1 }
			shader.uniforms.uGrassColor2 = { value: p.grassColor2 }
			shader.uniforms.uSandColor = { value: p.sandColor }
			shader.uniforms.uSnowColor = { value: p.snowColor }
			// Coverage uniforms for non-tiling heightmap lookup
			shader.uniforms.uCoverageOrigin = { value: new Vector2(coverageOrigin[0], coverageOrigin[1]) }
			shader.uniforms.uCoverageSize = { value: coverageSize }
			// Vertex shader: pass world position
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

			// Fragment shader: procedural terrain coloring
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <common>',
				`#include <common>
				varying vec3 vWorldPos;

				uniform sampler2D uHeightmap;
				uniform sampler2D uDetailNoise;
				uniform float uTerrainSize;
				uniform float uTerrainHeightScale;
				uniform float uWaterHeight;
				uniform float uGrassHeight;
				uniform float uSnowHeight;
				uniform vec3 uCliffColor;
				uniform vec3 uDirtColor;
				uniform vec3 uGrassColor1;
				uniform vec3 uGrassColor2;
				uniform vec3 uSandColor;
				uniform vec3 uSnowColor;
				uniform vec2 uCoverageOrigin;
				uniform float uCoverageSize;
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

			// Replace diffuse color with procedural terrain color
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <map_fragment>',
				`#include <map_fragment>
				{
					// Compute terrain UV from world position relative to coverage window
					vec2 terrainUV = clamp((vWorldPos.xz - uCoverageOrigin) / uCoverageSize, 0.0, 1.0);

					// Detail noise uses tiling UV (imperceptible repeat at terrainSize)
					vec2 detailUV = fract(vWorldPos.xz / uTerrainSize + 0.5);

					// Sample erosion data from heightmap texture
					// R = height, G = erosion occlusion, B = ridgemap, A = trees
					vec4 hmData = texture2D(uHeightmap, terrainUV);
					float erosionOcclusion = hmData.g * 2.0 - 1.0;
					float ridgemap = hmData.b;
					float trees = hmData.a * 2.0 - 1.0;
					float occlusion = clamp(erosionOcclusion + 0.5, 0.0, 1.0);

					// Sample detail noise for surface breakup
					float breakup = texture2D(uDetailNoise, detailUV).x;

					// Normalized height for threshold comparisons
					float normalizedHeight = vWorldPos.y / uTerrainHeightScale;

					// Slope from heightmap-derived normal (continuous across LOD seams)
					vec3 surfaceNormal = getTerrainNormal(terrainUV);
					float slopeAmount = 1.0 - surfaceNormal.y;

					// Start with cliff color as base
					vec3 terrainColor = uCliffColor * smoothstep(0.3, 0.42, normalizedHeight);

					// Dirt in eroded areas
					terrainColor = mix(terrainColor, uDirtColor,
						smoothstep(0.6, 0.0, occlusion + breakup * 1.5));

					// Snow at high elevations
					terrainColor = mix(terrainColor, uSnowColor,
						smoothstep(uSnowHeight - 0.04, uSnowHeight + 0.04,
						normalizedHeight + breakup * 0.02));

					// Sand near water level
					if (uWaterHeight > 0.0) {
						terrainColor = mix(terrainColor, uSandColor,
							smoothstep(uWaterHeight + 0.005, uWaterHeight,
							normalizedHeight + breakup * 0.01));
					}

					// Grass on flat terrain below grass height
					if (uGrassHeight > 0.0) {
						vec3 grassMix = mix(uGrassColor1, uGrassColor2,
							smoothstep(0.4, 0.6,
							normalizedHeight - erosionOcclusion * 0.05 + breakup * 0.3));
						float grassFactor = smoothstep(uGrassHeight + 0.05, uGrassHeight + 0.02,
							normalizedHeight + 0.01 + (occlusion - 0.8) * 0.05 - breakup * 0.02);
						grassFactor *= smoothstep(0.2, 0.0,
							slopeAmount * (1.0 - max(0.0, trees)) + breakup * 0.1);
						terrainColor = mix(terrainColor, grassMix, grassFactor);
					}

					// Tree coloring (green tint where trees grow)
					float tree = max(0.0, trees * 2.0 - 1.0);
					vec3 treeColor = vec3(0.12, 0.26, 0.1) * pow(max(0.0, trees), 8.0);
					terrainColor = mix(terrainColor, treeColor,
						clamp(trees * 2.2 - 0.8, 0.0, 1.0) * 0.6);

					// Detail texture breakup for surface variation
					terrainColor *= 1.0 + breakup * 0.3;

					diffuseColor.rgb = terrainColor;
				}
				`
			)

			// Derive lighting normal from heightmap for seamless shading across LOD boundaries
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <normal_fragment_maps>',
				`{
					vec2 hmUV = clamp((vWorldPos.xz - uCoverageOrigin) / uCoverageSize, 0.0, 1.0);
					normal = normalize((viewMatrix * vec4(getTerrainNormal(hmUV), 0.0)).xyz);
				}`
			)

			// Replace built-in fog with analytical height fog + aerial perspective
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <fog_fragment>',
				`{
					// Analytical exponential height fog.
					// Density decays with altitude so valleys fill with haze,
					// peaks stay clearer - no flat silhouette band.
					float camHeight  = cameraPosition.y;
					float fragHeight = vWorldPos.y;
					float dist       = length(vWorldPos.xyz - cameraPosition);
					float dh         = fragHeight - camHeight;

					// Height falloff: density halves every half-terrain-height
					float heightFalloff = 2.0 / uTerrainHeightScale;
					// Use fogDensity (from scene fogExp2) scaled up for height fog
					float baseDensity = fogDensity * 3.5;

					// Integrate density = baseDensity * exp(-heightFalloff * y) along ray.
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
	}, [heightmapTexture, detailTexture])

	// Update only uniform values when material params or coverage change — no shader recompilation needed
	useEffect(() => {
		const shader = shaderRef.current
		if (!shader) return
		shader.uniforms.uTerrainSize.value = matParams.terrainSize
		shader.uniforms.uTerrainHeightScale.value = matParams.terrainHeightScale
		shader.uniforms.uWaterHeight.value = matParams.waterHeight
		shader.uniforms.uGrassHeight.value = matParams.grassHeight
		shader.uniforms.uSnowHeight.value = matParams.snowHeight
		shader.uniforms.uCliffColor.value = matParams.cliffColor
		shader.uniforms.uDirtColor.value = matParams.dirtColor
		shader.uniforms.uGrassColor1.value = matParams.grassColor1
		shader.uniforms.uGrassColor2.value = matParams.grassColor2
		shader.uniforms.uSandColor.value = matParams.sandColor
		shader.uniforms.uSnowColor.value = matParams.snowColor
		shader.uniforms.uCoverageOrigin.value.set(coverageOrigin[0], coverageOrigin[1])
		shader.uniforms.uCoverageSize.value = coverageSize
	}, [matParams, coverageOrigin, coverageSize])

	useEffect(() => {
		const currentMaterial = material
		return () => {
			if (currentMaterial) currentMaterial.dispose()
		}
	}, [material])

	return material
}

export default useTerrainMaterial
