import { useMemo } from 'react'
import { Matrix4 } from 'three'
import { useGLTF } from '@react-three/drei'

import useTerrainStore from '../store/terrainStore'
import { getModelVegetation } from '../utils/terrain/layerUtils'
import impostorAtlas from '../config/treeImpostorAtlas.json'

const selectTerrainLayers = (state) => state.terrainLayers

// Offroadearth foliage tuning:
// - Grazing-angle Fresnel F90 taming prevents dense pine crowns from glowing pale at rims.
// - Near LODs use a sharper cutout (0.42); mid LOD2 uses a looser cutoff (0.24) so mipmapped
//   canopies retain their visual mass instead of thinning to skeletal trunks.
const FOLIAGE_SPECULAR_F90 = 0.1
const FOLIAGE_NEAR_ALPHA_TEST = 0.42
const FOLIAGE_DISTANT_ALPHA_TEST = 0.24

function tameTreeFoliageSpecular(material) {
	const prevCompile = material.onBeforeCompile
	material.onBeforeCompile = function (shader, renderer) {
		prevCompile?.call(this, shader, renderer)
		if (shader.fragmentShader.includes('// tree-foliage-specular')) return
		shader.fragmentShader = shader.fragmentShader.replace(
			'#include <lights_physical_fragment>',
			`#include <lights_physical_fragment>
// tree-foliage-specular
material.specularF90 = ${FOLIAGE_SPECULAR_F90.toFixed(2)};`
		)
	}
	const prevKey = material.customProgramCacheKey?.bind(material)
	material.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|treefoliagef90`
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
							tameTreeFoliageSpecular(clone)
							cloneCache.set(mat, clone)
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
