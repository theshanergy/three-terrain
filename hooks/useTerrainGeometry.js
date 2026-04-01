import { useMemo } from 'react'
import { BufferGeometry, BufferAttribute } from 'three'

import useTerrainStore from '../store/terrainStore'
import { useTerrainContext } from '../context/TerrainContext'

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

	return useMemo(() => {
		if (!node) return { terrainGeometry: null, waterGeometry: null }

		const { sampleHeight } = terrain
		const { centerX, centerZ, size } = node
		const segments = tileResolution
		const sampleCount = segments + 1
		const totalSamples = sampleCount * sampleCount
		const step = size / segments
		const halfSize = size / 2
		const worldWaterLevel = waterHeight * terrainHeightScale

		const positions = new Float32Array(totalSamples * 3)
		const normals = new Float32Array(totalSamples * 3)
		const uvs = new Float32Array(totalSamples * 2)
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
				uvs[idx * 2] = i / segments
				uvs[idx * 2 + 1] = j / segments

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

		// Second pass: normals via central finite differences (uses snapped heights)
		idx = 0
		for (let j = 0; j < sampleCount; j++) {
			for (let i = 0; i < sampleCount; i++) {
				const iL = Math.max(0, i - 1)
				const iR = Math.min(segments, i + 1)
				const jD = Math.max(0, j - 1)
				const jU = Math.min(segments, j + 1)
				const dx = (iR - iL) * step
				const dz = (jU - jD) * step

				const hL = heightCache[j * sampleCount + iL]
				const hR = heightCache[j * sampleCount + iR]
				const hD = heightCache[jD * sampleCount + i]
				const hU = heightCache[jU * sampleCount + i]

				const nx = -(hR - hL) / dx
				const nz = -(hU - hD) / dz
				const len = Math.sqrt(nx * nx + 1 + nz * nz)

				normals[idx * 3] = nx / len
				normals[idx * 3 + 1] = 1 / len
				normals[idx * 3 + 2] = nz / len
				idx++
			}
		}

		// Indices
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

		// Build terrain geometry
		const terrainGeometry = new BufferGeometry()
		terrainGeometry.setAttribute('position', new BufferAttribute(positions, 3))
		terrainGeometry.setAttribute('normal', new BufferAttribute(normals, 3))
		terrainGeometry.setAttribute('uv', new BufferAttribute(uvs, 2))
		terrainGeometry.setIndex(new BufferAttribute(indices, 1))

		// Build water geometry (flat plane at water level, only where terrain is submerged)
		let waterGeometry = null
		if (hasWater && waterHeight > 0) {
			const waterPositions = new Float32Array(totalSamples * 3)
			const waterNormals = new Float32Array(totalSamples * 3)
			const waterUvs = new Float32Array(totalSamples * 2)
			const depths = new Float32Array(totalSamples)

			for (let i = 0; i < totalSamples; i++) {
				waterPositions[i * 3] = positions[i * 3]
				waterPositions[i * 3 + 1] = worldWaterLevel
				waterPositions[i * 3 + 2] = positions[i * 3 + 2]
				waterNormals[i * 3 + 1] = 1
				waterUvs[i * 2] = positions[i * 3]
				waterUvs[i * 2 + 1] = positions[i * 3 + 2]
				depths[i] = Math.max(0, worldWaterLevel - heightCache[i])
			}

			const waterIndicesArr = []
			for (let j = 0; j < segments; j++) {
				for (let i = 0; i < segments; i++) {
					const a = j * sampleCount + i
					const b = a + 1
					const c = a + sampleCount
					const d = c + 1
					if (depths[a] > 0 || depths[b] > 0 || depths[c] > 0 || depths[d] > 0) {
						waterIndicesArr.push(a, c, b, b, c, d)
					}
				}
			}

			if (waterIndicesArr.length > 0) {
				waterGeometry = new BufferGeometry()
				waterGeometry.setAttribute('position', new BufferAttribute(waterPositions, 3))
				waterGeometry.setAttribute('normal', new BufferAttribute(waterNormals, 3))
				waterGeometry.setAttribute('uv', new BufferAttribute(waterUvs, 2))
				waterGeometry.setAttribute('depth', new BufferAttribute(depths, 1))
				waterGeometry.setIndex(new BufferAttribute(new Uint32Array(waterIndicesArr), 1))
			}
		}

		return { terrainGeometry, waterGeometry }
	}, [
		terrain,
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
