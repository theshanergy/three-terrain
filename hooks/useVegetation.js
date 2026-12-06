import { useMemo } from 'react'
import { BufferAttribute, Matrix4 } from 'three'
import { useGLTF } from '@react-three/drei'

import useTerrainStore from '../store/terrainStore'
import { getModelVegetation } from '../utils/terrain/layerUtils'

const selectTerrainLayers = (state) => state.terrainLayers

/**
 * useVegetation Hook
 *
 * Loads and caches vegetation models at different LOD levels based on layer vegetation config.
 * - Preserves compact Draco/KHR_mesh_quantization GPU vertex buffers directly without
 *   cloning or mutating quantized position attributes.
 * - Converts alpha-blended foliage/billboards to crisp alpha-cutout opaque materials so they
 *   benefit from early-Z and cast accurate leaf-shaped CSM shadows.
 * - Memoizes strictly on model-vegetation config so editing unrelated terrain layers never
 *   rebuilds vegetation.
 */
const useVegetation = () => {
	const terrainLayers = useTerrainStore(selectTerrainLayers)

	// Derive stable model vegetation config keyed by serialized definition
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

		const cutoutClones = new Map()

		return vegetationTypes.map((type) => {
			const lods = {}
			const gltf = modelMap.get(type.model)
			if (!gltf) {
				console.warn(`[useVegetation] Could not load model for ${type.name}`)
				return null
			}

			const lodLevels = ['lod0', 'lod1', 'lod2', 'lod3']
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

				const meshes = []
				vegetation.traverse((child) => {
					if (!child.isMesh) return

					const useSphericalNormals = type.sphericalNormals?.[lodKey]
					const geometry = useSphericalNormals ? child.geometry.clone() : child.geometry

					if (useSphericalNormals) {
						const uvs = geometry.attributes.uv
						const srcNorm = geometry.attributes.normal
						if (srcNorm && uvs) {
							const floatNorm = new Float32Array(srcNorm.count * 3)
							for (let i = 0; i < srcNorm.count; i++) {
								const centerU = (uvs.getX(i) - 0.5) * 2
								const centerV = (uvs.getY(i) - 0.5) * 2
								const nx = centerU * 0.5
								const ny = 0.8 + centerV * 0.2
								const nz = 0.1
								const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
								floatNorm[i * 3] = nx * invLen
								floatNorm[i * 3 + 1] = ny * invLen
								floatNorm[i * 3 + 2] = nz * invLen
							}
							geometry.setAttribute('normal', new BufferAttribute(floatNorm, 3))
						}
					}

					// Capture child local transform (essential for KHR_mesh_quantization node scale/translation)
					const meshTransform = new Matrix4()
					meshTransform.compose(child.position, child.quaternion, child.scale)

					// Convert transparent foliage/billboard materials to crisp opaque alpha-cutout:
					// enables early-Z occlusion, eliminates transparent sort halos, and lets CSM
					// shadow maps cast accurate needle silhouettes instead of solid cards.
					let mat = child.material
					if (mat.transparent && !mat.depthWrite) {
						let clone = cutoutClones.get(mat)
						if (!clone) {
							clone = mat.clone()
							clone.transparent = false
							clone.depthWrite = true
							clone.alphaTest = 0.35
							cutoutClones.set(mat, clone)
						}
						mat = clone
					}

					meshes.push({
						geometry,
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

			return {
				name: type.name,
				definition: type,
				lods,
				maxAvailableLod,
			}
		}).filter(Boolean)
	}, [gltfs, vegetationTypes, uniqueModels])
}

export default useVegetation
