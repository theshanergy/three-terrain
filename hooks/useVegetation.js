import { useMemo, useEffect } from 'react'
import { Matrix4, Color, Vector3 } from 'three'
import { useGLTF } from '@react-three/drei'
import { useShallow } from 'zustand/react/shallow'

import useTerrainStore from '../store/terrainStore'
import { getModelVegetation } from '../utils/terrain/layerUtils'
import { computeFogDensity } from '../utils/uniforms'
import impostorAtlas from '../config/treeImpostorAtlas.json'
import atmosphereGlsl from '../shaders/atmosphere.glsl?raw'

const selectTerrainLayers = (state) => state.terrainLayers

// Shared live uniforms for 3D tree aerial perspective so near 3D trees and distant
// impostors dissolve identically into golden valley mist & Rayleigh distance haze.
const _treeAerialUniforms = {
	uAerialSunDir: { value: new Vector3(0.78, 0.27, 0.56).normalize() },
	uAerialSunColor: { value: new Color('#ffd9a0') },
	uAerialSkyColor: { value: new Color('#2c62a6') },
	uAerialHorizonColor: { value: new Color('#d9c5b0') },
	uAerialFogDensity: { value: 0.0001 },
	uAerialWaterLevel: { value: 1474.56 },
}

// Offroadearth foliage tuning:
// - Grazing-angle Fresnel F90 taming prevents dense pine crowns from glowing pale at rims.
// - Near LODs use a sharper cutout (0.42); mid LOD2 uses a looser cutoff (0.24) so mipmapped
//   canopies retain their visual mass instead of thinning to skeletal trunks.
const FOLIAGE_SPECULAR_F90 = 0.1
const FOLIAGE_NEAR_ALPHA_TEST = 0.42
const FOLIAGE_DISTANT_ALPHA_TEST = 0.24

function enhanceTreeMaterial(material, isFoliage) {
	const prevCompile = material.onBeforeCompile
	material.onBeforeCompile = function (shader, renderer) {
		prevCompile?.call(this, shader, renderer)
		if (shader.fragmentShader.includes('// tree-aerial-perspective')) return

		Object.assign(shader.uniforms, _treeAerialUniforms)

		// Pass world position from vertex shader (works for InstancedMesh & static Mesh)
		shader.vertexShader = shader.vertexShader
			.replace(
				'#include <common>',
				`#include <common>
varying vec3 vTreeWorldPos;`
			)
			.replace(
				'#include <project_vertex>',
				`vec4 treeWp = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
	treeWp = instanceMatrix * treeWp;
#endif
treeWp = modelMatrix * treeWp;
vTreeWorldPos = treeWp.xyz;
#include <project_vertex>`
			)

		if (isFoliage) {
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <lights_physical_fragment>',
				`#include <lights_physical_fragment>
// tree-foliage-specular
material.specularF90 = ${FOLIAGE_SPECULAR_F90.toFixed(2)};`
			)
		}

		// Replace built-in uniform fogExp2 with unified height-aware Mie aerial perspective
		shader.fragmentShader = shader.fragmentShader
			.replace(
				'#include <common>',
				`#include <common>
varying vec3 vTreeWorldPos;
uniform vec3 uAerialSunDir;
uniform vec3 uAerialSunColor;
uniform vec3 uAerialSkyColor;
uniform vec3 uAerialHorizonColor;
uniform float uAerialFogDensity;
uniform float uAerialWaterLevel;
${atmosphereGlsl}`
			)
			.replace(
				'#include <fog_fragment>',
				`// tree-aerial-perspective
{
	float treeDist = length(vTreeWorldPos - cameraPosition);
	gl_FragColor.rgb = ApplyAerialPerspective(
		gl_FragColor.rgb,
		vTreeWorldPos,
		cameraPosition,
		treeDist,
		uAerialWaterLevel,
		uAerialFogDensity,
		uAerialSkyColor,
		uAerialHorizonColor,
		normalize(uAerialSunDir),
		uAerialSunColor
	);
}`
			)
	}
	const prevKey = material.customProgramCacheKey?.bind(material)
	material.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|treeaerial:${isFoliage ? 1 : 0}`
}

/**
 * useVegetation Hook
 *
 * Loads and caches cleaned 3-LOD tree models from pine_trees.glb and binds each
 * species to its multi-angle baked impostor row in treeImpostorAtlas.json.
 * - Preserves compact Draco/KHR_mesh_quantization GPU vertex buffers directly.
 * - Converts alpha-blended foliage to opaque alpha-cutout with tamed grazing Fresnel F90
 *   and distance-tuned alphaTest for crisp shadows and full canopy mass.
 */
const useVegetation = () => {
	const terrainLayers = useTerrainStore(selectTerrainLayers)
	const env = useTerrainStore(
		useShallow((s) => ({
			sunDirection: s.sunDirection,
			sunColor: s.sunColor,
			skyColorZenith: s.skyColorZenith,
			skyColorHorizon: s.skyColorHorizon,
			viewRange: s.viewRange,
			rootSize: s.rootSize,
			waterHeight: s.waterHeight,
			terrainHeightScale: s.terrainHeightScale,
		}))
	)

	// Keep shared 3D tree aerial perspective uniforms live-synced with scene atmosphere
	useEffect(() => {
		_treeAerialUniforms.uAerialSunDir.value.copy(env.sunDirection)
		_treeAerialUniforms.uAerialSunColor.value.set(env.sunColor)
		_treeAerialUniforms.uAerialSkyColor.value.set(env.skyColorZenith)
		_treeAerialUniforms.uAerialHorizonColor.value.set(env.skyColorHorizon)
		_treeAerialUniforms.uAerialFogDensity.value = computeFogDensity(env.viewRange, env.rootSize)
		_treeAerialUniforms.uAerialWaterLevel.value = env.waterHeight * env.terrainHeightScale
	}, [env])

	const vegConfigKey = useMemo(() => {
		const types = getModelVegetation(terrainLayers)
		return JSON.stringify(types)
	}, [terrainLayers])

	const vegetationTypes = useMemo(() => JSON.parse(vegConfigKey), [vegConfigKey])

	const uniqueModels = useMemo(() => {
		const models = new Set()
		vegetationTypes.forEach((type) => {
			if (type.model && typeof type.model === 'string') {
				models.add(type.model)
			}
		})
		return Array.from(models)
	}, [vegetationTypes])

	const gltfs = useGLTF(uniqueModels)

	return useMemo(() => {
		if (uniqueModels.length > 0 && gltfs.some((gltf) => !gltf || !gltf.scene)) return null

		const modelMap = new Map()
		uniqueModels.forEach((modelPath, index) => {
			modelMap.set(modelPath, gltfs[index])
		})

		const cutoutClonesNear = new Map()
		const cutoutClonesDistant = new Map()
		const barkClones = new Map()

		return vegetationTypes.map((type) => {
			const lods = {}
			const gltf = modelMap.get(type.model)
			if (!gltf) {
				console.warn(`[useVegetation] Could not load model for ${type.name}`)
				return null
			}

			const lodLevels = ['lod0', 'lod1', 'lod2']
			let lastValidMeshName = null

			lodLevels.forEach((lodKey, lodIndex) => {
				const meshName = type.meshes?.[lodKey]
				const actualMeshName = meshName || lastValidMeshName
				if (!actualMeshName) return

				const vegetation = gltf.scene.getObjectByName(actualMeshName)
				if (!vegetation) {
					console.warn(`[useVegetation] Could not find ${actualMeshName} in model for ${type.name}`)
					return
				}

				const isDistantLod = lodIndex >= 2
				const cloneCache = isDistantLod ? cutoutClonesDistant : cutoutClonesNear
				const alphaCutoff = isDistantLod ? FOLIAGE_DISTANT_ALPHA_TEST : FOLIAGE_NEAR_ALPHA_TEST

				const meshes = []
				vegetation.traverse((child) => {
					if (!child.isMesh || child.name.startsWith('UCX_')) return

					const meshTransform = new Matrix4()
					meshTransform.compose(child.position, child.quaternion, child.scale)

					let mat = child.material
					if (mat.transparent && !mat.depthWrite) {
						let clone = cloneCache.get(mat)
						if (!clone) {
							clone = mat.clone()
							clone.transparent = false
							clone.depthWrite = true
							clone.alphaTest = alphaCutoff
							enhanceTreeMaterial(clone, true)
							cloneCache.set(mat, clone)
						}
						mat = clone
					} else {
						let clone = barkClones.get(mat)
						if (!clone) {
							clone = mat.clone()
							enhanceTreeMaterial(clone, false)
							barkClones.set(mat, clone)
						}
						mat = clone
					}

					meshes.push({
						geometry: child.geometry,
						material: mat,
						transform: meshTransform.elements,
					})
				})

				if (meshes.length > 0) {
					lods[lodIndex] = meshes
					if (meshName) lastValidMeshName = meshName
				}
			})

			const lodKeys = Object.keys(lods).map(Number)
			const maxAvailableLod = lodKeys.length > 0 ? Math.max(...lodKeys) : -1
			const impostorTypeIndex = type.impostor
				? impostorAtlas.types.findIndex((t) => t.name === type.name)
				: -1

			return {
				name: type.name,
				definition: type,
				lods,
				maxAvailableLod,
				impostorTypeIndex,
			}
		}).filter(Boolean)
	}, [gltfs, vegetationTypes, uniqueModels])
}

export default useVegetation
