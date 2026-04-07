import { useEffect, useMemo } from 'react'
import { BufferGeometry, BufferAttribute } from 'three'

import useTerrainStore from '../store/terrainStore'
import { useTerrainContext } from '../context/TerrainContext'
import { getRootKeyForWorld } from '../utils/terrain/quadtree'

// Module-level cache: shared index + UV BufferAttributes across all tiles of the same resolution.
// These buffers are purely a function of segment count and never mutated after creation.
const _sharedBufferCache = new Map()
const _geometryCache = new Map()
const MAX_CACHED_GEOMETRIES = 768

let _geometryCacheTick = 0

function getSharedBuffers(segments) {
	if (_sharedBufferCache.has(segments)) return _sharedBufferCache.get(segments)

	const sampleCount = segments + 1
	const totalSamples = sampleCount * sampleCount

	const uvs = new Float32Array(totalSamples * 2)
	let idx = 0
	for (let j = 0; j < sampleCount; j++) {
		for (let i = 0; i < sampleCount; i++) {
			uvs[idx * 2] = i / segments
			uvs[idx * 2 + 1] = j / segments
			idx++
		}
	}

	const numTriangles = segments * segments * 2
	const indices = new Uint32Array(numTriangles * 3)
	let ii = 0
	for (let j = 0; j < segments; j++) {
		for (let i = 0; i < segments; i++) {
			const a = j * sampleCount + i
			const b = a + 1
			const c = a + sampleCount
			const d = c + 1
			indices[ii++] = a
			indices[ii++] = c
			indices[ii++] = b
			indices[ii++] = b
			indices[ii++] = c
			indices[ii++] = d
		}
	}

	const uvAttr = new BufferAttribute(uvs, 2)
	const indexAttr = new BufferAttribute(indices, 1)
	const buffers = { uvAttr, indexAttr }
	_sharedBufferCache.set(segments, buffers)
	return buffers
}

function getEdgeStitchSignature(edgeStitchInfo) {
	if (!edgeStitchInfo) return '0:0|0:0|0:0|0:0'
	const { north, south, east, west } = edgeStitchInfo
	return [north, south, east, west]
		.map((edge) => `${edge?.needsStitch ? 1 : 0}:${edge?.neighborStep ?? 0}`)
		.join('|')
}

function disposeGeometryEntry(entry) {
	entry.terrainGeometry?.dispose()
	entry.waterGeometry?.dispose()
}

function pruneGeometryCache() {
	if (_geometryCache.size <= MAX_CACHED_GEOMETRIES) return

	const releasableEntries = []
	for (const [key, entry] of _geometryCache) {
		if (entry.refCount === 0) releasableEntries.push([key, entry])
	}

	releasableEntries.sort(([, a], [, b]) => a.lastUsed - b.lastUsed)

	for (const [key, entry] of releasableEntries) {
		if (_geometryCache.size <= MAX_CACHED_GEOMETRIES) break
		disposeGeometryEntry(entry)
		_geometryCache.delete(key)
	}
}

function getOrCreateGeometryEntry(cacheKey, buildGeometry) {
	let entry = _geometryCache.get(cacheKey)
	if (entry) {
		entry.lastUsed = ++_geometryCacheTick
		return entry
	}

	const { terrainGeometry, waterGeometry } = buildGeometry()
	entry = {
		terrainGeometry,
		waterGeometry,
		refCount: 0,
		lastUsed: ++_geometryCacheTick,
	}
	_geometryCache.set(cacheKey, entry)
	pruneGeometryCache()
	return entry
}

function releaseGeometryEntry(cacheKey) {
	const entry = _geometryCache.get(cacheKey)
	if (!entry) return
	entry.refCount = Math.max(0, entry.refCount - 1)
	entry.lastUsed = ++_geometryCacheTick
	pruneGeometryCache()
}

function buildTileGeometry({
	node,
	edgeStitchInfo,
	tileResolution,
	terrainHeightScale,
	waterHeight,
	sampleHeight,
}) {
	const { centerX, centerZ, size } = node
	const segments = tileResolution
	const sampleCount = segments + 1
	const totalSamples = sampleCount * sampleCount
	const step = size / segments
	const halfSize = size / 2
	const worldWaterLevel = waterHeight * terrainHeightScale

	const { uvAttr, indexAttr } = getSharedBuffers(segments)

	const positions = new Float32Array(totalSamples * 3)
	const heightCache = new Float32Array(totalSamples)
	let hasWater = false

	let idx = 0
	for (let j = 0; j < sampleCount; j++) {
		const localZ = j * step - halfSize
		const worldZ = centerZ + localZ
		for (let i = 0; i < sampleCount; i++) {
			const localX = i * step - halfSize
			const worldX = centerX + localX
			const normalizedHeight = sampleHeight(worldX, worldZ)
			const worldHeight = normalizedHeight * terrainHeightScale

			heightCache[idx] = worldHeight
			positions[idx * 3] = localX
			positions[idx * 3 + 1] = worldHeight
			positions[idx * 3 + 2] = localZ

			if (worldHeight < worldWaterLevel) hasWater = true
			idx++
		}
	}

	const snapEdge = (edgeInfo, isHorizontalEdge, fixedCoord) => {
		if (!edgeInfo?.needsStitch) return
		const ratio = Math.round(edgeInfo.neighborStep / step)
		if (ratio <= 1) return
		for (let v = 0; v <= segments; v++) {
			if (v % ratio !== 0) {
				const prevValid = Math.floor(v / ratio) * ratio
				const nextValid = Math.min(prevValid + ratio, segments)
				const t = (v - prevValid) / ratio
				let idxCurr, idxPrev, idxNext
				if (isHorizontalEdge) {
					idxCurr = fixedCoord * sampleCount + v
					idxPrev = fixedCoord * sampleCount + prevValid
					idxNext = fixedCoord * sampleCount + nextValid
				} else {
					idxCurr = v * sampleCount + fixedCoord
					idxPrev = prevValid * sampleCount + fixedCoord
					idxNext = nextValid * sampleCount + fixedCoord
				}
				const snappedY = heightCache[idxPrev] + t * (heightCache[idxNext] - heightCache[idxPrev])
				positions[idxCurr * 3 + 1] = snappedY
				heightCache[idxCurr] = snappedY
			}
		}
	}

	if (edgeStitchInfo) {
		snapEdge(edgeStitchInfo.north, true, segments)
		snapEdge(edgeStitchInfo.south, true, 0)
		snapEdge(edgeStitchInfo.east, false, segments)
		snapEdge(edgeStitchInfo.west, false, 0)
	}

	const terrainGeometry = new BufferGeometry()
	terrainGeometry.setAttribute('position', new BufferAttribute(positions, 3))
	terrainGeometry.setAttribute('uv', uvAttr)
	terrainGeometry.setIndex(indexAttr)

	let waterGeometry = null
	if (hasWater && waterHeight > 0) {
		const waterPositions = new Float32Array(totalSamples * 3)
		const waterUvs = new Float32Array(totalSamples * 2)
		const depths = new Float32Array(totalSamples)

		for (let i = 0; i < totalSamples; i++) {
			waterPositions[i * 3] = positions[i * 3]
			waterPositions[i * 3 + 1] = worldWaterLevel
			waterPositions[i * 3 + 2] = positions[i * 3 + 2]
			waterUvs[i * 2] = centerX + positions[i * 3]
			waterUvs[i * 2 + 1] = centerZ + positions[i * 3 + 2]
			depths[i] = Math.max(0, worldWaterLevel - heightCache[i])
		}

		waterGeometry = new BufferGeometry()
		waterGeometry.setAttribute('position', new BufferAttribute(waterPositions, 3))
		waterGeometry.setAttribute('uv', new BufferAttribute(waterUvs, 2))
		waterGeometry.setAttribute('depth', new BufferAttribute(depths, 1))
		waterGeometry.setIndex(indexAttr)
	}

	return { terrainGeometry, waterGeometry }
}

/**
 * Creates terrain tile geometry for a quadtree leaf node.
 * Heights are sampled from the GPU erosion heightmap (CPU readback).
 * Applies edge stitching on LOD seam edges to eliminate cracks.
 *
 * @param {Object} node - Quadtree leaf node { centerX, centerZ, size, key }
 * @param {Object} edgeStitchInfo - Per-edge stitching config from getEdgeStitchInfo
 */
const useTerrainGeometry = (node, edgeStitchInfo) => {
	const tileResolution = useTerrainStore((state) => state.tileResolution)
	const terrainHeightScale = useTerrainStore((state) => state.terrainHeightScale)
	const waterHeight = useTerrainStore((state) => state.waterHeight)
	const rootSize = useTerrainStore((state) => state.rootSize)
	const terrain = useTerrainContext()

	const { sampleHeight, rootEntries } = terrain
	const rootKey = node ? getRootKeyForWorld(node.centerX, node.centerZ, rootSize) : null
	const rootEntry = rootKey ? rootEntries.get(rootKey) ?? null : null
	const edgeSignature = getEdgeStitchSignature(edgeStitchInfo)

	const cacheKey = useMemo(() => {
		if (!node || !rootEntry) return null
		return [
			node.key,
			node.size,
			edgeSignature,
			tileResolution,
			terrainHeightScale,
			waterHeight,
			rootEntry.paramsVersion,
		].join(':')
	}, [node?.key, node?.size, edgeSignature, tileResolution, terrainHeightScale, waterHeight, rootEntry?.paramsVersion])

	const geometryEntry = useMemo(() => {
		if (!cacheKey || !node || !rootEntry) return null
		return getOrCreateGeometryEntry(cacheKey, () => buildTileGeometry({
			node,
			edgeStitchInfo,
			tileResolution,
			terrainHeightScale,
			waterHeight,
			sampleHeight,
		}))
	}, [cacheKey])

	useEffect(() => {
		if (!geometryEntry) return undefined
		geometryEntry.refCount += 1
		geometryEntry.lastUsed = ++_geometryCacheTick

		return () => {
			releaseGeometryEntry(cacheKey)
		}
	}, [geometryEntry, cacheKey])

	if (!geometryEntry) {
		return { terrainGeometry: null, waterGeometry: null }
	}

	return {
		terrainGeometry: geometryEntry.terrainGeometry,
		waterGeometry: geometryEntry.waterGeometry,
	}
}

export default useTerrainGeometry
