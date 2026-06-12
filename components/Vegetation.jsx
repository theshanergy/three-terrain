import { useRef, useMemo, useEffect } from 'react'
import { useThree, useFrame } from '@react-three/fiber'
import { InstancedMesh, Matrix4 } from 'three'

import useVegetation from '../hooks/useVegetation'
import useCSMMaterial from '../hooks/useCSMMaterial'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { generateVegetationForType } from '../utils/terrain/vegetationGeneration'

// Per-frame budget (ms) for generating vegetation for newly visible tiles and
// rewriting bucket instance buffers. Spreads streaming work across frames
// instead of stalling a single frame when many tiles appear at once.
const FRAME_BUDGET_MS = 2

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

const _tileMatrix = new Matrix4()
const _composedMatrix = new Matrix4()

// Write all cached chunks into the bucket's InstancedMesh. The mesh keeps
// spare capacity so steady tile churn is a pure typed-array copy plus a
// buffer re-upload — no mesh/buffer reallocation, no full rebuild.
function syncBucketMesh(bucket, sceneGroup) {
	let total = 0
	for (const composed of bucket.chunks.values()) {
		total += composed.length / 16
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
		mesh.castShadow = true
		mesh.receiveShadow = true
		// Instances span the whole vegetation radius around the camera, so a
		// bounding sphere would never cull; skip the per-frame test instead.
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
	for (const composed of bucket.chunks.values()) {
		array.set(composed, offset)
		offset += composed.length
	}
	mesh.count = total
	mesh.instanceMatrix.clearUpdateRanges()
	mesh.instanceMatrix.addUpdateRange(0, offset)
	mesh.instanceMatrix.needsUpdate = true
}

/**
 * VegetationInstances - Streams vegetation into one capacity-managed
 * InstancedMesh per (type, LOD, mesh) bucket. Tile generation and bucket
 * buffer rewrites are time-sliced in useFrame so tile churn never stalls a
 * frame, and instance matrices are pre-composed at generation time so a
 * bucket rewrite is a plain memcpy.
 */
const VegetationInstances = ({ leafTiles, terrain, minTileSize, vegetationDensity }) => {
	const camera = useThree((state) => state.camera)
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

	// nodeKey → Array<bucketKey> for per-tile removal
	const tileBucketsRef = useRef(new Map())
	// bucketKey → { key, meshData, chunks: Map<nodeKey, Float32Array>, mesh, capacity }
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

	// Track tile arrivals/departures. Departures update bucket chunk maps
	// immediately (cheap); arrivals are queued for time-sliced generation.
	useEffect(() => {
		if (!vegetationModels) {
			if (bucketCache.current.size > 0 || tileBucketsRef.current.size > 0) {
				teardown()
				useTerrainStore.getState().invalidateShadows()
			}
			return
		}

		const invalidKey = `${terrainQueries.paramsVersion}-${vegetationDensity}-${minTileSize}`
		if (invalidKey !== prevInvalidKey.current || vegetationModels !== prevVegetationModels.current) {
			teardown()
			prevInvalidKey.current = invalidKey
			prevVegetationModels.current = vegetationModels
		}

		const nextVisibleTileKeys = new Set(leafTiles.map(({ node }) => node.key))

		// Departed tiles: drop their chunks from affected buckets.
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

		// New tiles: queue for generation in useFrame.
		for (const { node } of leafTiles) {
			if (tileBucketsRef.current.has(node.key) || queuedKeys.current.has(node.key)) continue
			pendingTiles.current.push(node)
			queuedKeys.current.add(node.key)
		}

		// Generate nearby vegetation first.
		if (pendingTiles.current.length > 1) {
			const camX = camera.position.x
			const camZ = camera.position.z
			pendingTiles.current.sort((a, b) => {
				const ax = a.centerX - camX, az = a.centerZ - camZ
				const bx = b.centerX - camX, bz = b.centerZ - camZ
				return (ax * ax + az * az) - (bx * bx + bz * bz)
			})
		}

		visibleTileKeys.current = nextVisibleTileKeys
	}, [leafTiles, vegetationModels, terrainQueries, vegetationDensity, minTileSize, camera])

	// Time-sliced streaming: generate queued tiles and rewrite dirty bucket
	// buffers within a fixed per-frame budget.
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

			const bucketKeys = []
			vegetationModels.forEach((vt, typeIndex) => {
				const actualLod = resolveVegetationLod(node.lod, vt)
				if (actualLod < 0) return
				const lodMeshes = vt.lods[actualLod]
				if (!lodMeshes) return

				const matrixData = generateVegetationForType(node, terrainQueries, vt.definition, typeIndex, minTileSize, vegetationDensity)
				const count = matrixData.length / 16
				if (count === 0) return

				lodMeshes.forEach((meshData, meshIndex) => {
					// Pre-compose the mesh-local transform so bucket rewrites are
					// pure copies.
					const composed = new Float32Array(matrixData.length)
					for (let i = 0; i < matrixData.length; i += 16) {
						_tileMatrix.fromArray(matrixData, i)
						_composedMatrix.multiplyMatrices(_tileMatrix, meshData.transform)
						_composedMatrix.toArray(composed, i)
					}

					const key = getBucketKey(typeIndex, actualLod, meshIndex)
					let bucket = bucketCache.current.get(key)
					if (!bucket) {
						bucket = { key, meshData, chunks: new Map(), mesh: null, capacity: 0 }
						bucketCache.current.set(key, bucket)
					}
					bucket.chunks.set(node.key, composed)
					dirty.add(key)
					bucketKeys.push(key)
				})
			})

			tileBucketsRef.current.set(node.key, bucketKeys)
		}

		// Rewrite dirty buckets. Always flush at least one per frame so
		// progress is guaranteed even when generation consumed the budget.
		let synced = false
		for (const key of dirty) {
			dirty.delete(key)
			const bucket = bucketCache.current.get(key)
			if (bucket) {
				syncBucketMesh(bucket, sceneGroupRef.current)
				if (!bucket.mesh && bucket.chunks.size === 0) bucketCache.current.delete(key)
				synced = true
			}
			if (performance.now() - start >= FRAME_BUDGET_MS) break
		}

		// Vegetation casts shadows — re-render cascades when meshes change.
		if (synced) useTerrainStore.getState().invalidateShadows()
	})

	useEffect(() => {
		return () => teardown()
	}, [])

	// Register all vegetation materials with CSM up front so shaders compile
	// with cascaded-shadow support before the first instance appears.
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

	// Delay model loading until vegetation can actually render.
	if (!vegetationEnabled || leafTiles.length === 0) return null

	return <VegetationInstances leafTiles={leafTiles} terrain={terrain} minTileSize={minTileSize} vegetationDensity={vegetationDensity} />
}

export default Vegetation
