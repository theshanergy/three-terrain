import { useRef, useMemo, useEffect, useState } from 'react'
import { InstancedMesh, Matrix4 } from 'three'

import useVegetation from '../hooks/useVegetation'
import useCSMMaterial from '../hooks/useCSMMaterial'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { generateVegetationForType } from '../utils/terrain/vegetationGeneration'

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

function getBucketKey(typeIndex, lod, meshIndex) {
	return `${typeIndex}-${lod}-${meshIndex}`
}

function disposeBuckets(bucketMap) {
	for (const bucket of bucketMap.values()) {
		bucket.mesh?.dispose()
	}
	bucketMap.clear()
}

function rebuildBucketMesh(bucket) {
	let total = 0
	for (const matrixData of bucket.chunks.values()) {
		total += matrixData.length / 16
	}

	const previousMesh = bucket.mesh
	if (total === 0) {
		previousMesh?.dispose()
		bucket.mesh = null
		return
	}

	const mesh = new InstancedMesh(bucket.meshData.geometry, bucket.meshData.material, total)
	mesh.castShadow = true
	mesh.receiveShadow = true
	mesh.frustumCulled = false

	const tempMatrix = new Matrix4()
	const composedMatrix = new Matrix4()
	let instanceIndex = 0

	for (const matrixData of bucket.chunks.values()) {
		const count = matrixData.length / 16
		for (let i = 0; i < count; i++) {
			tempMatrix.fromArray(matrixData, i * 16)
			composedMatrix.multiplyMatrices(tempMatrix, bucket.meshData.transform)
			mesh.setMatrixAt(instanceIndex++, composedMatrix)
		}
	}

	mesh.instanceMatrix.needsUpdate = true
	previousMesh?.dispose()
	bucket.mesh = mesh
}

/**
 * VegetationInstances - Builds global instanced meshes for all visible vegetation tiles.
 */
const VegetationInstances = ({ leafTiles, terrain, minTileSize, vegetationDensity }) => {
	const vegetationModels = useVegetation()
	const terrainQueries = useMemo(() => ({
		sampleHeight: terrain.sampleHeight,
		sampleChannel: terrain.sampleChannel,
		terrainSize: terrain.terrainSize,
		terrainHeightScale: terrain.terrainHeightScale,
		waterHeight: terrain.waterHeight,
		paramsVersion: terrain.paramsVersion,
	}), [
		terrain.sampleHeight,
		terrain.sampleChannel,
		terrain.terrainSize,
		terrain.terrainHeightScale,
		terrain.waterHeight,
		terrain.paramsVersion,
	])

	// Cache: nodeKey → Array<{ lod, matrixData: Float32Array } | null> (indexed by typeIndex)
	const tileCache = useRef(new Map())
	const bucketCache = useRef(new Map())
	const visibleTileKeys = useRef(new Set())
	const prevInvalidKey = useRef(null)
	const prevVegetationModels = useRef(null)
	const [bucketVersion, setBucketVersion] = useState(0)

	useEffect(() => {
		if (!vegetationModels) {
			const hadCachedState = bucketCache.current.size > 0 || tileCache.current.size > 0 || visibleTileKeys.current.size > 0
			if (hadCachedState) {
				disposeBuckets(bucketCache.current)
				tileCache.current.clear()
				visibleTileKeys.current = new Set()
				setBucketVersion((version) => version + 1)
			}
			return
		}

		const invalidKey = `${terrainQueries.paramsVersion}-${vegetationDensity}-${minTileSize}`
		const modelsChanged = invalidKey !== prevInvalidKey.current || vegetationModels !== prevVegetationModels.current
		const dirtyBuckets = new Set()
		let changed = false

		if (modelsChanged) {
			disposeBuckets(bucketCache.current)
			tileCache.current.clear()
			visibleTileKeys.current = new Set()
			prevInvalidKey.current = invalidKey
			prevVegetationModels.current = vegetationModels
			changed = true
		}

		const nextVisibleTileKeys = new Set(leafTiles.map(({ node }) => node.key))

		for (const tileKey of visibleTileKeys.current) {
			if (nextVisibleTileKeys.has(tileKey)) continue

			const cachedResults = tileCache.current.get(tileKey)
			if (cachedResults) {
				cachedResults.forEach((result, typeIndex) => {
					if (!result) return
					const lodMeshes = vegetationModels[typeIndex]?.lods[result.lod]
					if (!lodMeshes) return

					lodMeshes.forEach((_, meshIndex) => {
						const bucket = bucketCache.current.get(getBucketKey(typeIndex, result.lod, meshIndex))
						if (!bucket) return
						if (bucket.chunks.delete(tileKey)) dirtyBuckets.add(bucket.key)
					})
				})
			}

			tileCache.current.delete(tileKey)
			changed = true
		}

		for (const { node } of leafTiles) {
			if (tileCache.current.has(node.key)) continue

			const typeResults = vegetationModels.map((vt, typeIndex) => {
				const actualLod = resolveVegetationLod(node.lod, vt)
				if (actualLod < 0) return null

				const matrixData = generateVegetationForType(node, terrainQueries, vt.definition, typeIndex, minTileSize, vegetationDensity)
				return matrixData.length > 0 ? { lod: actualLod, matrixData } : null
			})

			tileCache.current.set(node.key, typeResults)
			changed = true

			typeResults.forEach((result, typeIndex) => {
				if (!result) return
				const lodMeshes = vegetationModels[typeIndex].lods[result.lod]
				if (!lodMeshes) return

				lodMeshes.forEach((meshData, meshIndex) => {
					const key = getBucketKey(typeIndex, result.lod, meshIndex)
					let bucket = bucketCache.current.get(key)
					if (!bucket) {
						bucket = { key, meshData, chunks: new Map(), mesh: null }
						bucketCache.current.set(key, bucket)
					}
					bucket.chunks.set(node.key, result.matrixData)
					dirtyBuckets.add(key)
				})
			})
		}

		visibleTileKeys.current = nextVisibleTileKeys

		for (const key of dirtyBuckets) {
			const bucket = bucketCache.current.get(key)
			if (!bucket) continue
			rebuildBucketMesh(bucket)
			if (!bucket.mesh) bucketCache.current.delete(key)
		}

		if (changed || dirtyBuckets.size > 0) {
			setBucketVersion((version) => version + 1)
		}
	}, [leafTiles, vegetationModels, terrainQueries, vegetationDensity, minTileSize])

	const instances = useMemo(
		() => Array.from(bucketCache.current.values())
			.filter((bucket) => bucket.mesh)
			.map((bucket) => ({ key: bucket.key, mesh: bucket.mesh })),
		[bucketVersion]
	)

	useEffect(() => {
		return () => {
			disposeBuckets(bucketCache.current)
			tileCache.current.clear()
			visibleTileKeys.current.clear()
		}
	}, [])

	// Register vegetation materials with CSM for cascaded shadow receiving.
	const vegMaterials = useMemo(() => instances.map(({ mesh }) => mesh.material), [instances])
	useCSMMaterial(vegMaterials)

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
