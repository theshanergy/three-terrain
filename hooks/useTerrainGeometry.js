import { useMemo } from 'react'
import { BufferGeometry, BufferAttribute } from 'three'

import useTerrainStore from '../store/terrainStore'
import { useTerrainContext } from '../context/TerrainContext'

// Module-level cache: shared index + UV BufferAttributes across all tiles of the same resolution.
// These buffers are purely a function of segment count and never mutated after creation.
const _sharedBufferCache = new Map()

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
	const terrain = useTerrainContext()

	// Extract stable sampleHeight callback (reads from cacheRef at call time).
	// Depend on computeVersion to rebuild when height data actually changes,
	// instead of the whole terrain context object (which changes on unrelated updates).
	const { sampleHeight, computeVersion } = terrain

	return useMemo(() => {
		if (!node) return { terrainGeometry: null, waterGeometry: null }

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

		// First pass: sample heights for every vertex in local tile space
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

		// Edge stitching: snap intermediate edge vertices onto the coarser neighbor's grid.
		// This eliminates cracks where a fine tile meets a coarse tile.
		// isHorizontalEdge = true  → north/south seam (j is fixed, i varies)
		// isHorizontalEdge = false → east/west seam  (i is fixed, j varies)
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
						// j is fixed (north / south)
						idxCurr = fixedCoord * sampleCount + v
						idxPrev = fixedCoord * sampleCount + prevValid
						idxNext = fixedCoord * sampleCount + nextValid
					} else {
						// i is fixed (east / west)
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
			snapEdge(edgeStitchInfo.north, true, segments)  // j = segments (+Z)
			snapEdge(edgeStitchInfo.south, true, 0)         // j = 0       (-Z)
			snapEdge(edgeStitchInfo.east, false, segments)  // i = segments (+X)
			snapEdge(edgeStitchInfo.west, false, 0)         // i = 0       (-X)
		}

		// Build terrain geometry
		const terrainGeometry = new BufferGeometry()
		terrainGeometry.setAttribute('position', new BufferAttribute(positions, 3))
		terrainGeometry.setAttribute('uv', uvAttr)
		terrainGeometry.setIndex(indexAttr)

		// Build water geometry (flat plane at water level, only where terrain is submerged)
		let waterGeometry = null
		if (hasWater && waterHeight > 0) {
			const waterPositions = new Float32Array(totalSamples * 3)
			const waterUvs = new Float32Array(totalSamples * 2)
			const depths = new Float32Array(totalSamples)

			for (let i = 0; i < totalSamples; i++) {
				waterPositions[i * 3] = positions[i * 3]
				waterPositions[i * 3 + 1] = worldWaterLevel
				waterPositions[i * 3 + 2] = positions[i * 3 + 2]
				// World-space UVs so Gerstner wave phase is continuous across tile and LOD boundaries
				waterUvs[i * 2] = centerX + positions[i * 3]
				waterUvs[i * 2 + 1] = centerZ + positions[i * 3 + 2]
				depths[i] = Math.max(0, worldWaterLevel - heightCache[i])
			}

			// Reuse terrain index buffer — same quad grid, no per-quad depth culling.
			// The shader fades alpha to 0 where depth == 0, so dry quads are invisible.
			// Culling individual quads caused gaps at tile/LOD seam edges.
			waterGeometry = new BufferGeometry()
			waterGeometry.setAttribute('position', new BufferAttribute(waterPositions, 3))
			waterGeometry.setAttribute('uv', new BufferAttribute(waterUvs, 2))
			waterGeometry.setAttribute('depth', new BufferAttribute(depths, 1))
			waterGeometry.setIndex(indexAttr)
		}

		return { terrainGeometry, waterGeometry }
	}, [
		computeVersion,
		node?.key,
		edgeStitchInfo?.north.needsStitch,
		edgeStitchInfo?.south.needsStitch,
		edgeStitchInfo?.east.needsStitch,
		edgeStitchInfo?.west.needsStitch,
		edgeStitchInfo?.north.neighborStep,
		edgeStitchInfo?.south.neighborStep,
		edgeStitchInfo?.east.neighborStep,
		edgeStitchInfo?.west.neighborStep,
		tileResolution,
		terrainHeightScale,
		waterHeight,
	])
}

export default useTerrainGeometry
