import { useMemo } from 'react'
import { Matrix4 } from 'three'
import { useGLTF } from '@react-three/drei'

import useTerrainStore from '../store/terrainStore'
import { getModelVegetation } from '../utils/terrain/layerUtils'

// Extract model-based vegetation from terrainLayers (memoised by layer reference)
const selectTerrainLayers = (state) => state.terrainLayers

/**
 * useVegetation Hook
 *
 * Loads and caches vegetation models at different LOD levels based on layer vegetation config.
 * Each unique GLTF model is loaded only once and shared across all vegetation types that use it.
 * Returns an array of vegetation type objects, each containing:
 * - name: The vegetation type name
 * - definition: The original vegetation type definition
 * - lods: Object with LOD levels 0-3, each containing an array of mesh data
 *   (geometry and material pairs) that can be used for instanced rendering.
 *
 * @returns {Array|null} Array of vegetation type models, or null if not loaded
 */
const useVegetation = () => {
	const terrainLayers = useTerrainStore(selectTerrainLayers)

	// Derive model vegetation types from terrainLayers
	const vegetationTypes = useMemo(() => getModelVegetation(terrainLayers), [terrainLayers])

	// Extract unique GLTF models
	const uniqueModels = useMemo(() => {
		const models = new Set()
		vegetationTypes.forEach((type) => {
			if (type.model && typeof type.model === 'string') {
				models.add(type.model)
			}
		})
		return Array.from(models)
	}, [vegetationTypes])

	// Load all unique GLTF models in a single call — drei's array form is natively supported
	const gltfs = useGLTF(uniqueModels)

	return useMemo(() => {
		// Check if all GLTF models are loaded
		if (uniqueModels.length > 0 && gltfs.some((gltf) => !gltf || !gltf.scene)) return null

		// Create a map of model path to GLTF for quick lookup
		const modelMap = new Map()
		uniqueModels.forEach((modelPath, index) => {
			modelMap.set(modelPath, gltfs[index])
		})

		// Share one depthWrite-fixed clone per source material so all meshes
		// that use it stay batchable under a single material instance.
		const depthWriteClones = new Map()

		// Process each vegetation type
		return vegetationTypes.map((type) => {
			const lods = {}

			// Handle GLTF model-based vegetation
			const gltf = modelMap.get(type.model)
			if (!gltf) {
				console.warn(`[useVegetation] Could not load model for ${type.name}`)
				return null
			}

			const lodLevels = ['lod0', 'lod1', 'lod2', 'lod3']

// Track the last valid LOD for fallback
			let lastValidMeshName = null

			// Load each LOD level
			lodLevels.forEach((lodKey, lodIndex) => {
				const meshName = type.meshes?.[lodKey]

				// Use provided mesh name or fall back to last valid LOD
				const actualMeshName = meshName || lastValidMeshName

				if (!actualMeshName) {
					return // No valid mesh for this LOD
				}

				const vegetation = gltf.scene.getObjectByName(actualMeshName)

				if (!vegetation) {
					console.warn(`[useVegetation] Could not find ${actualMeshName} in model for ${type.name}`)
					return
				}

				// Collect all meshes from this LOD
				const meshes = []
				vegetation.traverse((child) => {
					if (child.isMesh) {
						// Check if spherical normals are enabled for this LOD
						const useSphericalNormals = type.sphericalNormals?.[lodKey]

						// Only clone geometry when we need to modify normals;
						// otherwise share the GLTF's geometry directly (InstancedMesh won't mutate it)
						const geometry = useSphericalNormals ? child.geometry.clone() : child.geometry

						if (useSphericalNormals) {
							// Compute spherical-ish normals from billboard UV
							const uvs = geometry.attributes.uv
							const normals = geometry.attributes.normal

							if (normals && uvs) {
								for (let i = 0; i < normals.count; i++) {
									// Get UV coordinates (0-1 range)
									const u = uvs.getX(i)
									const v = uvs.getY(i)

									// Map UV to spherical coordinates
									// Center UVs around 0 and scale to create sphere-like curvature
									const centerU = (u - 0.5) * 2 // -1 to 1
									const centerV = (v - 0.5) * 2 // -1 to 1

									// Create spherical normal
									// X and Z are based on horizontal position, Y points upward
									const nx = centerU * 0.5 // Subtle horizontal curvature
									const ny = 0.8 + centerV * 0.2 // Mostly upward with slight vertical variation
									const nz = 0.1 // Slight forward bias

									// Normalize the vector
									const length = Math.sqrt(nx * nx + ny * ny + nz * nz)
									normals.setXYZ(i, nx / length, ny / length, nz / length)
								}
								normals.needsUpdate = true
							}
						}

						// Bake the mesh's local transform into a matrix
						// This captures the mesh's position, rotation, and scale relative to its parent
						const meshTransform = new Matrix4()
						meshTransform.compose(child.position, child.quaternion, child.scale)

						// Clone transparent foliage materials: force depthWrite:true so they
						// occlude the grass pass (renderOrder=10) behind them, but add a small
						// alphaTest so fully-transparent pixels (empty space between branches)
						// are discarded before depth write — preventing nearby grass from being
						// incorrectly clipped by invisible leaf texture areas.
						// transparent:true is preserved so fog and soft edges remain intact.
						let mat = child.material
						if (mat.transparent && !mat.depthWrite) {
							let clone = depthWriteClones.get(mat)
							if (!clone) {
								clone = mat.clone()
								clone.depthWrite = true
								clone.alphaTest = 0.05
								depthWriteClones.set(mat, clone)
							}
							mat = clone
						}

						meshes.push({
							geometry,
							material: mat,
							transform: meshTransform,
						})
					}
				})

				if (meshes.length > 0) {
					lods[lodIndex] = meshes
					// Update last valid mesh for fallback
					if (meshName) {
						lastValidMeshName = meshName
					}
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
	}, [gltfs, vegetationTypes])
}

export default useVegetation
