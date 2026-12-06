import { useRef, useMemo, useEffect } from 'react'
import { useThree, useFrame } from '@react-three/fiber'
import { InstancedMesh } from 'three'

import useVegetation from '../hooks/useVegetation'
import useCSMMaterial from '../hooks/useCSMMaterial'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { generateVegetationForType } from '../utils/terrain/vegetationGeneration'

// Per-frame budget (ms) for generating vegetation for newly visible tiles and
// rewriting bucket instance buffers.
const FRAME_BUDGET_MS = 2.5

// Tiles larger than this (size >= 1024m) sit beyond CSM maxFar (1500m), so they
// go into non-shadow-casting buckets to save tens of thousands of wasted shadow vertices.
const SHADOW_MAX_TILE_SIZE = 512

function resolveVegetationLod(nodeLod, vt) {
	const { lods, maxAvailableLod, definition } = vt
	const cap = definition.maxLod !== undefined ? Math.min(definition.maxLod, maxAvailableLod) : maxAvailableLod
	let lod = Math.min(nodeLod, cap)
	while (lod <= cap && !lods[lod]) lod++
	return lod <= cap ? lod : -1
}

// Fast inline column-major 4×4 matrix multiplication: out = A * B
// Avoids Three.js Matrix4.fromArray / toArray object overhead on every tree instance.
function composeInstanceMatrices(tileMatrices, b) {
	const len = tileMatrices.length
	const out = new Float32Array(len)
	const b00 = b[0], b10 = b[1], b20 = b[2], b30 = b[3]
	const b01 = b[4], b11 = b[5], b21 = b[6], b31 = b[7]
	const b02 = b[8], b12 = b[9], b22 = b[10], b32 = b[11]
	const b03 = b[12], b13 = b[13], b23 = b[14], b33 = b[15]

	for (let i = 0; i < len; i += 16) {
		const a00 = tileMatrices[i + 0], a10 = tileMatrices[i + 1], a20 = tileMatrices[i + 2], a30 = tileMatrices[i + 3]
		const a01 = tileMatrices[i + 4], a11 = tileMatrices[i + 5], a21 = tileMatrices[i + 6], a31 = tileMatrices[i + 7]
		const a02 = tileMatrices[i + 8], a12 = tileMatrices[i + 9], a22 = tileMatrices[i + 10], a32 = tileMatrices[i + 11]
		const a03 = tileMatrices[i + 12], a13 = tileMatrices[i + 13], a23 = tileMatrices[i + 14], a33 = tileMatrices[i + 15]

		out[i + 0] = a00 * b00 + a01 * b10 + a02 * b20 + a03 * b30
		out[i + 1] = a10 * b00 + a11 * b10 + a12 * b20 + a13 * b30
		out[i + 2] = a20 * b00 + a21 * b10 + a22 * b20 + a23 * b30
		out[i + 3] = a30 * b00 + a31 * b10 + a32 * b20 + a33 * b30

		out[i + 4] = a00 * b01 + a01 * b11 + a02 * b21 + a03 * b31
		out[i + 5] = a10 * b01 + a11 * b11 + a12 * b21 + a13 * b31
		out[i + 6] = a20 * b01 + a21 * b11 + a22 * b21 + a23 * b31
		out[i + 7] = a30 * b01 + a31 * b11 + a32 * b21 + a33 * b31

		out[i + 8] = a00 * b02 + a01 * b12 + a02 * b22 + a03 * b32
		out[i + 9] = a10 * b02 + a11 * b12 + a12 * b22 + a13 * b32
		out[i + 10] = a20 * b02 + a21 * b12 + a22 * b22 + a23 * b32
		out[i + 11] = a30 * b02 + a31 * b12 + a32 * b22 + a33 * b32

		out[i + 12] = a00 * b03 + a01 * b13 + a02 * b23 + a03 * b33
		out[i + 13] = a10 * b03 + a11 * b13 + a12 * b23 + a13 * b33
		out[i + 14] = a20 * b03 + a21 * b13 + a22 * b23 + a23 * b33
		out[i + 15] = a30 * b03 + a31 * b13 + a32 * b23 + a33 * b33
	}
	return out
}

function getBucketKey(typeIndex, lod, meshIndex, castsShadow) {
	return `${typeIndex}-${lod}-${meshIndex}-${castsShadow ? 1 : 0}`
}

function syncBucketMesh(bucket, sceneGroup) {
	let total = 0
	for (const matrices of bucket.chunks.values()) {
		total += matrices.length / 16
	}

	if (total === 0) {
		if (bucket.mesh) {
			sceneGroup.remove(bucket.mesh)
			bucket.mesh.dispose()
			bucket.mesh = null
			bucket.capacity = 0
		}
		return
	}

	if (!bucket.mesh || bucket.capacity < total) {
		const capacity = Math.max(256, Math.ceil(total * 1.5))
		const mesh = new InstancedMesh(bucket.meshData.geometry, bucket.meshData.material, capacity)
		mesh.castShadow = bucket.castsShadow
		mesh.receiveShadow = bucket.castsShadow
		mesh.frustumCulled = false
		mesh.matrixAutoUpdate = false
		if (bucket.mesh) {
			sceneGroup.remove(bucket.mesh)
			bucket.mesh.dispose()
		}
		bucket.mesh = mesh
		bucket.capacity = capacity
		sceneGroup.add(mesh)
	}

	const mesh = bucket.mesh
	const array = mesh.instanceMatrix.array
	let offset = 0
	for (const matrices of bucket.chunks.values()) {
		array.set(matrices, offset)
		offset += matrices.length
	}
	mesh.count = total
	mesh.instanceMatrix.clearUpdateRanges()
	mesh.instanceMatrix.addUpdateRange(0, offset)
	mesh.instanceMatrix.needsUpdate = true
}

/**
 * VegetationInstances — Streams vegetation into capacity-managed InstancedMeshes
 * partitioned by (type, LOD, mesh, shadowTier).
 * - Mesh local transforms are pre-baked in useVegetation, so sub-meshes share one
 *   Float32Array with zero per-instance matrix composition.
 * - Far billboard tiles (>= 1024m) live in non-shadow-casting buckets to keep CSM fast.
 */
const VegetationInstances = ({ leafTiles, terrain, minTileSize, vegetationDensity }) => {
	const camera = useThree((state) => state.camera)
	const vegetationModels = useVegetation()
	const terrainQueries = useMemo(() => ({
		sampleHeight: terrain.sampleHeight,
		sampleChannel: terrain.sampleChannel,
		getEntryForWorld: terrain.getEntryForWorld,
		terrainSize: terrain.terrainSize,
		terrainHeightScale: terrain.terrainHeightScale,
		waterHeight: terrain.waterHeight,
		paramsVersion: terrain.paramsVersion,
	}), [
		terrain.sampleHeight,
		terrain.sampleChannel,
		terrain.getEntryForWorld,
		terrain.terrainSize,
		terrain.terrainHeightScale,
		terrain.waterHeight,
		terrain.paramsVersion,
	])

	const tileBucketsRef = useRef(new Map())
	const bucketCache = useRef(new Map())
	const dirtyBuckets = useRef(new Set())
	const visibleTileKeys = useRef(new Set())
	const pendingTiles = useRef([])
	const queuedKeys = useRef(new Set())
	const prevInvalidKey = useRef(null)
	const prevVegetationModels = useRef(null)
	const sceneGroupRef = useRef(null)

	const teardown = () => {
		for (const bucket of bucketCache.current.values()) {
			if (bucket.mesh) {
				sceneGroupRef.current?.remove(bucket.mesh)
				bucket.mesh.dispose()
			}
		}
		bucketCache.current.clear()
		tileBucketsRef.current.clear()
		dirtyBuckets.current = new Set()
		visibleTileKeys.current = new Set()
		pendingTiles.current = []
		queuedKeys.current = new Set()
	}

	useEffect(() => {
		if (!vegetationModels) {
			if (bucketCache.current.size > 0 || tileBucketsRef.current.size > 0) {
				teardown()
				useTerrainStore.getState().invalidateShadows()
			}
			return
		}

		const invalidKey = `${terrainQueries.paramsVersion}-${terrainQueries.terrainHeightScale}-${terrainQueries.waterHeight}-${vegetationDensity}-${minTileSize}`
		if (invalidKey !== prevInvalidKey.current || vegetationModels !== prevVegetationModels.current) {
			teardown()
			prevInvalidKey.current = invalidKey
			prevVegetationModels.current = vegetationModels
		}

		const nextVisibleTileKeys = new Set(leafTiles.map(({ node }) => node.key))

		for (const tileKey of visibleTileKeys.current) {
			if (nextVisibleTileKeys.has(tileKey)) continue

			const bucketKeys = tileBucketsRef.current.get(tileKey)
			if (bucketKeys) {
				for (const key of bucketKeys) {
					const bucket = bucketCache.current.get(key)
					if (bucket && bucket.chunks.delete(tileKey)) dirtyBuckets.current.add(key)
				}
			}
			tileBucketsRef.current.delete(tileKey)
		}

		for (const { node } of leafTiles) {
			if (tileBucketsRef.current.has(node.key) || queuedKeys.current.has(node.key)) continue
			pendingTiles.current.push(node)
			queuedKeys.current.add(node.key)
		}

		if (pendingTiles.current.length > 1) {
			const camX = camera.position.x
			const camZ = camera.position.z
			pendingTiles.current.sort((a, b) => {
				const ax = a.centerX - camX
				const az = a.centerZ - camZ
				const bx = b.centerX - camX
				const bz = b.centerZ - camZ
				return (ax * ax + az * az) - (bx * bx + bz * bz)
			})
		}

		visibleTileKeys.current = nextVisibleTileKeys
	}, [leafTiles, vegetationModels, terrainQueries, vegetationDensity, minTileSize, camera])

	useFrame(() => {
		if (!vegetationModels || !sceneGroupRef.current) return
		const queue = pendingTiles.current
		const dirty = dirtyBuckets.current
		if (queue.length === 0 && dirty.size === 0) return

		const start = performance.now()

		while (queue.length > 0 && performance.now() - start < FRAME_BUDGET_MS) {
			const node = queue.shift()
			queuedKeys.current.delete(node.key)
			if (!visibleTileKeys.current.has(node.key) || tileBucketsRef.current.has(node.key)) continue

			const castsShadow = node.size <= SHADOW_MAX_TILE_SIZE
			const bucketKeys = []

			for (let typeIndex = 0; typeIndex < vegetationModels.length; typeIndex++) {
				const vt = vegetationModels[typeIndex]
				const actualLod = resolveVegetationLod(node.lod, vt)
				if (actualLod < 0) continue
				const lodMeshes = vt.lods[actualLod]
				if (!lodMeshes) continue

				const matrixData = generateVegetationForType(node, terrainQueries, vt.definition, typeIndex, minTileSize, vegetationDensity)
				if (matrixData.length === 0) continue

				for (let meshIndex = 0; meshIndex < lodMeshes.length; meshIndex++) {
					const meshData = lodMeshes[meshIndex]
					const composed = composeInstanceMatrices(matrixData, meshData.transform)
					const key = getBucketKey(typeIndex, actualLod, meshIndex, castsShadow)
					let bucket = bucketCache.current.get(key)
					if (!bucket) {
						bucket = { key, meshData, castsShadow, chunks: new Map(), mesh: null, capacity: 0 }
						bucketCache.current.set(key, bucket)
					}
					bucket.chunks.set(node.key, composed)
					dirty.add(key)
					bucketKeys.push(key)
				}
			}

			tileBucketsRef.current.set(node.key, bucketKeys)
		}

		let shadowChanged = false
		for (const key of dirty) {
			dirty.delete(key)
			const bucket = bucketCache.current.get(key)
			if (bucket) {
				syncBucketMesh(bucket, sceneGroupRef.current)
				if (bucket.castsShadow) shadowChanged = true
				if (!bucket.mesh && bucket.chunks.size === 0) bucketCache.current.delete(key)
			}
			if (performance.now() - start >= FRAME_BUDGET_MS) break
		}

		// Only invalidate CSM cascades when shadow-casting vegetation buckets actually changed
		if (shadowChanged) useTerrainStore.getState().invalidateShadows()
	})

	useEffect(() => {
		return () => teardown()
	}, [])

	const vegMaterials = useMemo(() => {
		if (!vegetationModels) return null
		const materials = new Set()
		for (const vt of vegetationModels) {
			for (const meshes of Object.values(vt.lods)) {
				for (const meshData of meshes) materials.add(meshData.material)
			}
		}
		return Array.from(materials)
	}, [vegetationModels])
	useCSMMaterial(vegMaterials)

	return <group ref={sceneGroupRef} name='Vegetation' />
}

const Vegetation = ({ leafTiles }) => {
	const terrain = useTerrainContext()
	const minTileSize = useTerrainStore((s) => s.minTileSize)
	const vegetationEnabled = useTerrainStore((s) => s.vegetationEnabled)
	const vegetationDensity = useTerrainStore((s) => s.vegetationDensity)

	if (!vegetationEnabled || leafTiles.length === 0) return null

	return <VegetationInstances leafTiles={leafTiles} terrain={terrain} minTileSize={minTileSize} vegetationDensity={vegetationDensity} />
}

export default Vegetation
