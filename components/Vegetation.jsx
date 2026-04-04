import { useRef, useMemo, useEffect } from 'react'
import { InstancedMesh, Matrix4 } from 'three'
import { useFrame } from '@react-three/fiber'

import useVegetation from '../hooks/useVegetation'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { generateVegetationForType } from '../utils/terrain/vegetationGeneration'
import { getCSM } from './Sun'

/**
 * Returns the LOD index to use for a given quadtree node and vegetation type,
 * or -1 if this type should not render at the node's LOD level.
 * Clamps to the artist-configured maxLod cap (if set), then scans upward
 * to skip any LOD slots that have no loaded mesh data.
 */
function resolveVegetationLod(nodeLod, vt) {
	const { lods, maxAvailableLod, definition } = vt
	const cap = definition.maxLod !== undefined ? Math.min(definition.maxLod, maxAvailableLod) : maxAvailableLod
	let lod = Math.min(nodeLod, cap)
	while (lod <= cap && !lods[lod]) lod++
	return lod <= cap ? lod : -1
}

/**
 * VegetationInstances - Builds global instanced meshes for all visible vegetation tiles.
 */
const VegetationInstances = ({ leafTiles, terrain, minTileSize, vegetationDensity }) => {
	const vegetationModels = useVegetation()

	// Cache: nodeKey → Array<{ lod, matrixData: Float32Array } | null> (indexed by typeIndex)
	const tileCache = useRef(new Map())
	const prevInvalidKey = useRef(null)
	const prevVegetationModels = useRef(null)

	// When placement-affecting params or models change, wipe all cached tile matrices.
	// This ref mutation during render is intentional: it is purely local cache state
	// with no external side effects, and must be visible to the instances memo below.
	const invalidKey = `${terrain.paramsVersion}-${vegetationDensity}-${minTileSize}`
	if (invalidKey !== prevInvalidKey.current || vegetationModels !== prevVegetationModels.current) {
		tileCache.current.clear()
		prevInvalidKey.current = invalidKey
		prevVegetationModels.current = vegetationModels
	}

	const instances = useMemo(() => {
		if (!vegetationModels || !leafTiles.length) return []

		// Scratch matrices scoped to this memo call (runs only when deps change, not per-frame)
		const tempMatrix = new Matrix4()
		const composedMatrix = new Matrix4()

		// Remove stale tiles from cache
		const currentKeys = new Set(leafTiles.map((t) => t.node.key))
		for (const key of tileCache.current.keys()) {
			if (!currentKeys.has(key)) tileCache.current.delete(key)
		}

		// Generate placement matrices only for new tiles
		for (const { node } of leafTiles) {
			if (tileCache.current.has(node.key)) continue

			const typeResults = vegetationModels.map((vt, typeIndex) => {
				const actualLod = resolveVegetationLod(node.lod, vt)
				if (actualLod < 0) return null

				const matrixData = generateVegetationForType(node, terrain, vt.definition, typeIndex, minTileSize, vegetationDensity)
				return matrixData.length > 0 ? { lod: actualLod, matrixData } : null
			})

			tileCache.current.set(node.key, typeResults)
		}

		// Aggregate cached matrices into buckets: "typeIndex-lod-meshIndex" → { meshData, sources[] }
		const buckets = new Map()

		for (const typeResults of tileCache.current.values()) {
			typeResults.forEach((result, typeIndex) => {
				if (!result) return
				const { lod, matrixData } = result
				const lodMeshes = vegetationModels[typeIndex].lods[lod]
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
			mesh.receiveShadow = true
			// Frustum culling at the mesh level is inaccurate for a mesh spanning the
			// whole visible terrain — disable it so instances near the edges aren't clipped.
			mesh.frustumCulled = false

			let idx = 0
			for (const matrixData of sources) {
				const count = matrixData.length / 16
				for (let i = 0; i < count; i++) {
					tempMatrix.fromArray(matrixData, i * 16)
					composedMatrix.multiplyMatrices(tempMatrix, meshData.transform)
					mesh.setMatrixAt(idx++, composedMatrix)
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

	// Set up vegetation materials with CSM for cascaded shadow receiving.
	// Runs once per instance set change; idempotent for already-setup materials.
	const csmSetupDone = useRef(new WeakSet())
	useFrame(() => {
		const csm = getCSM()
		if (!csm || !instances.length) return
		for (const { mesh } of instances) {
			if (!csmSetupDone.current.has(mesh.material)) {
				csm.setupMaterial(mesh.material)
				csmSetupDone.current.add(mesh.material)
			}
		}
	})

	if (!instances.length) return null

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
