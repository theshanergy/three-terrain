import { useMemo, useEffect, useRef } from 'react'
import { MeshStandardMaterial, Vector2, TextureLoader, RepeatWrapping, SRGBColorSpace } from 'three'
import { useShallow } from 'zustand/react/shallow'
import useTerrainStore from '../store/terrainStore'
import { BUFFER_SIZE } from '../config/terrain'

const selectMaterialParams = (state) => ({
	waterHeight: state.waterHeight,
	grassHeight: state.grassHeight,
	snowHeight: state.snowHeight,
	cliffColor: state.cliffColor,
	dirtColor: state.dirtColor,
	grassColor: state.grassColor,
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

	// Load tiling ground textures once (grass meadow + sand/dirt)
	const groundTextures = useMemo(() => {
		const loader = new TextureLoader()
		const grass = loader.load('/assets/images/ground/terrain_grass.jpg')
		grass.wrapS = grass.wrapT = RepeatWrapping
		grass.colorSpace = SRGBColorSpace
		grass.anisotropy = 8
		const sand = loader.load('/assets/images/ground/terrain_sand.jpg')
		sand.wrapS = sand.wrapT = RepeatWrapping
		sand.colorSpace = SRGBColorSpace
		sand.anisotropy = 8
		return { grass, sand }
	}, [])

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
			shader.uniforms.uGrassColor = { value: p.grassColor }
			shader.uniforms.uSandColor = { value: p.sandColor }
			shader.uniforms.uSnowColor = { value: p.snowColor }
			shader.uniforms.uGroundGrass = { value: groundTextures.grass }
			shader.uniforms.uGroundSand = { value: groundTextures.sand }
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
				uniform vec3 uGrassColor;
				uniform vec3 uSandColor;
				uniform vec3 uSnowColor;
				uniform sampler2D uGroundGrass;
				uniform sampler2D uGroundSand;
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

					// ----------------------------------------------------------
					// Ground textures: altitude blend grass ↔ sand.
					// Textures are SRGBColorSpace so the GPU linearizes on
					// sample — we get correct linear values for PBR.
					// ----------------------------------------------------------
					vec2 groundUV = vWorldPos.xz / 48.0;

					// Sand: texture * sandColor tint
					vec3 sandTex = texture2D(uGroundSand, groundUV).rgb * uSandColor;

					// Grass: texture * grassColor tint with noise variation (±15%)
					vec3 grassTexRaw = texture2D(uGroundGrass, groundUV).rgb;
					float variation = 0.85 + breakup * 0.3;
					vec3 grassTex = grassTexRaw * uGrassColor * variation;

					// Transition band between sand (waterHeight) and grass (grassHeight)
					float transitionNoise = breakup * 0.015 - 0.0075;
					float noisyHeight = normalizedHeight + transitionNoise;
					float grassAmount = smoothstep(uWaterHeight, uWaterHeight + 0.06, noisyHeight);

					// Also attenuate grass on steep slopes
					grassAmount *= smoothstep(0.2, 0.0, slopeAmount + breakup * 0.1);

					vec3 groundColor = mix(sandTex, grassTex, grassAmount);

					// Where grass blades will cover the surface close-up, show dirt
					// underneath instead of the grass texture (terra dirt-under-grass).
					float camDist = length(vWorldPos.xyz - cameraPosition);
					float grassFogFar = 200.0;
					float dirtFactor = 1.0 - smoothstep(grassFogFar * 0.2, grassFogFar * 0.65, camDist);
					dirtFactor *= grassAmount;
					float dirtLuma = (groundColor.r + groundColor.g + groundColor.b) / 3.0;
					groundColor = mix(groundColor, vec3(0.77, 0.67, 0.45) * dirtLuma, dirtFactor);

					// ----------------------------------------------------------
					// High-altitude procedural colours (cliff / dirt / snow / trees)
					// ----------------------------------------------------------
					vec3 highColor = uCliffColor * smoothstep(0.3, 0.42, normalizedHeight);

					// Dirt in eroded areas
					highColor = mix(highColor, uDirtColor,
						smoothstep(0.6, 0.0, occlusion + breakup * 1.5));

					// Snow at high elevations
					highColor = mix(highColor, uSnowColor,
						smoothstep(uSnowHeight - 0.04, uSnowHeight + 0.04,
						normalizedHeight + breakup * 0.02));

					// Tree coloring (green tint where trees grow)
					vec3 treeColor = vec3(0.12, 0.26, 0.1) * pow(max(0.0, trees), 8.0);
					highColor = mix(highColor, treeColor,
						clamp(trees * 2.2 - 0.8, 0.0, 1.0) * 0.6);

					// ----------------------------------------------------------
					// Blend ground textures (low) ↔ procedural colours (high)
					// Ground textures dominate below grassHeight; procedural above.
					// ----------------------------------------------------------
					float groundBlend = 1.0 - smoothstep(
						uGrassHeight - 0.02,
						uGrassHeight + 0.04,
						normalizedHeight + (occlusion - 0.8) * 0.05 - breakup * 0.02
					);
					// Also pull ground blend down on steep slopes
					groundBlend *= smoothstep(0.25, 0.0, slopeAmount + breakup * 0.1);

					vec3 terrainColor = mix(highColor, groundColor, groundBlend);

					// Detail texture breakup for surface variation
					terrainColor *= 1.0 + breakup * 0.15;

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
		shader.uniforms.uGrassColor.value = matParams.grassColor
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
