import { useMemo } from 'react'
import { BufferGeometry, BufferAttribute } from 'three'

import useTerrainStore from '../store/terrainStore'
import { useTerrainContext } from '../context/TerrainContext'

/**
 * Creates a single terrain grid mesh and optional water geometry.
 * Heights are sampled from the GPU erosion heightmap (CPU readback).
 */
const useTerrainGeometry = () => {
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const terrainHeightScale = useTerrainStore((state) => state.terrainHeightScale)
	const meshResolution = useTerrainStore((state) => state.meshResolution)
	const waterHeight = useTerrainStore((state) => state.waterHeight)
	const terrain = useTerrainContext()

	return useMemo(() => {
		const { sampleHeight } = terrain
		const segments = meshResolution
		const sampleCount = segments + 1
		const totalSamples = sampleCount * sampleCount
		const step = terrainSize / segments
		const halfSize = terrainSize / 2
		const worldWaterLevel = waterHeight * terrainHeightScale

		const positions = new Float32Array(totalSamples * 3)
		const normals = new Float32Array(totalSamples * 3)
		const uvs = new Float32Array(totalSamples * 2)
		const heightCache = new Float32Array(totalSamples)
		let hasWater = false

		// First pass: sample heights
		let idx = 0
		for (let j = 0; j < sampleCount; j++) {
			const worldZ = j * step - halfSize
			for (let i = 0; i < sampleCount; i++) {
				const worldX = i * step - halfSize
				const normalizedHeight = sampleHeight(worldX, worldZ)
				const worldHeight = normalizedHeight * terrainHeightScale

				heightCache[idx] = worldHeight
				positions[idx * 3] = worldX
				positions[idx * 3 + 1] = worldHeight
				positions[idx * 3 + 2] = worldZ
				uvs[idx * 2] = i / segments
				uvs[idx * 2 + 1] = j / segments

				if (worldHeight < worldWaterLevel) hasWater = true
				idx++
			}
		}

		// Second pass: normals via finite differences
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

		// Build water geometry if needed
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

			// Only include triangles where terrain is below water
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
	}, [terrain, terrainSize, terrainHeightScale, meshResolution, waterHeight])
}

export default useTerrainGeometry
