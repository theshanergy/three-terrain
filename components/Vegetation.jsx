import { useRef, useMemo, useEffect } from 'react'
import { InstancedMesh, Matrix4 } from 'three'

import useVegetation from '../hooks/useVegetation'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { generateVegetationForType } from '../utils/terrain/vegetationGeneration'

const _tempMatrix = new Matrix4()
const _composedMatrix = new Matrix4()

/**
 * VegetationInstances - Builds global instanced meshes for all visible vegetation tiles.
 */
const VegetationInstances = ({ leafTiles, terrain, minTileSize, vegetationDensity }) => {
	const vegetationModels = useVegetation()

	if (!vegetationModels || !leafTiles.length) return null

	// Cache: nodeKey → Array<{ lod, matrixData: Float32Array } | null> (indexed by typeIndex)
	const tileCache = useRef(new Map())

	// Track the last invalidation state — if any of these change, all cached placements must regenerate
	const lastInvalidKey = useRef(null)
	const lastVegetationModels = useRef(null)

	const instances = useMemo(() => {
		// A single string key encodes all numeric/scalar cache invalidation triggers
		const invalidKey = `${terrain.paramsVersion}-${vegetationDensity}-${minTileSize}`
		if (invalidKey !== lastInvalidKey.current || vegetationModels !== lastVegetationModels.current) {
			tileCache.current.clear()
			lastInvalidKey.current = invalidKey
			lastVegetationModels.current = vegetationModels
		}

		// Remove stale tiles from cache
		const currentKeys = new Set(leafTiles.map((t) => t.node.key))
		for (const key of tileCache.current.keys()) {
			if (!currentKeys.has(key)) tileCache.current.delete(key)
		}

		// Generate placement matrices only for new tiles
		for (const { node } of leafTiles) {
			if (tileCache.current.has(node.key)) continue

			const typeResults = vegetationModels.map((vt, typeIndex) => {
				const { maxAvailableLod } = vt
				let actualLod = node.lod

				if (!vt.lods[actualLod]) {
					actualLod = node.lod > maxAvailableLod ? maxAvailableLod : -1
				}
				if (actualLod < 0) return null
				if (vt.config.maxLod !== undefined && actualLod > vt.config.maxLod) return null
				if (!vt.lods[actualLod]?.length) return null

				const matrixData = generateVegetationForType(node, terrain, vt.config, typeIndex, minTileSize, vegetationDensity)
				return matrixData.length > 0 ? { lod: actualLod, matrixData } : null
			})

			tileCache.current.set(node.key, typeResults)
		}

		// Aggregate cached matrices into buckets: "typeIndex-lod-meshIndex" → { meshData, totalCount, sources[] }
		const buckets = new Map()

		for (const typeResults of tileCache.current.values()) {
			typeResults.forEach((result, typeIndex) => {
				if (!result) return
				const { lod, matrixData } = result
				const vt = vegetationModels[typeIndex]
				const lodMeshes = vt.lods[lod]
				if (!lodMeshes) return

				lodMeshes.forEach((meshData, meshIndex) => {
					const key = `${typeIndex}-${lod}-${meshIndex}`
					if (!buckets.has(key)) {
						buckets.set(key, { meshData, sources: [] })
					}
					buckets.get(key).sources.push(matrixData)
				})
			})
		}

		// Build one InstancedMesh per bucket
		const result = []
		buckets.forEach(({ meshData, sources }, key) => {
			// Total instance count across all contributing tiles
			let total = 0
			for (const data of sources) total += data.length / 16
			if (total === 0) return

			const mesh = new InstancedMesh(meshData.geometry, meshData.material, total)
			mesh.castShadow = true
			mesh.receiveShadow = false
			// Frustum culling at the mesh level is inaccurate for a mesh spanning the
			// whole visible terrain — disable it so instances near the edges aren't clipped.
			mesh.frustumCulled = false

			let idx = 0
			for (const matrixData of sources) {
				const count = matrixData.length / 16
				for (let i = 0; i < count; i++) {
					_tempMatrix.fromArray(matrixData, i * 16)
					_composedMatrix.multiplyMatrices(_tempMatrix, meshData.transform)
					mesh.setMatrixAt(idx++, _composedMatrix)
				}
			}
			mesh.instanceMatrix.needsUpdate = true

			result.push({ mesh, key })
		})

		return result
	}, [leafTiles, vegetationModels, terrain.paramsVersion, vegetationDensity, minTileSize])

	// Dispose previous meshes when the instance list changes
	useEffect(() => {
		return () => {
			instances.forEach(({ mesh }) => mesh.dispose())
		}
	}, [instances])

	return (
		<>
			{instances.map(({ mesh, key }) => (
				<primitive key={key} object={mesh} />
			))}
		</>
	)
}

const Vegetation = ({ leafTiles }) => {
	const terrain = useTerrainContext()
	const minTileSize = useTerrainStore((s) => s.minTileSize)
	const vegetationEnabled = useTerrainStore((s) => s.vegetationEnabled)
	const vegetationDensity = useTerrainStore((s) => s.vegetationDensity)

	// Delay model loading until vegetation can actually render.
	if (!vegetationEnabled || leafTiles.length === 0) return null

	return <VegetationInstances leafTiles={leafTiles} terrain={terrain} minTileSize={minTileSize} vegetationDensity={vegetationDensity} />
}

export default Vegetation
