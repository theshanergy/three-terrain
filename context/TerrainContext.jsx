// Terrain Context - provides terrain data via GPU erosion compute
// All terrain queries (height, normal, water) flow through this context

import { createContext, useContext, useMemo, useRef } from 'react'
import { Vector3 } from 'three'

import useTerrainStore from '../store/terrainStore'
import useErosionCompute from '../hooks/useErosionCompute'

const TerrainContext = createContext(null)

const _normalScratch = new Vector3()

export function TerrainProvider({ children }) {
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const terrainHeightScale = useTerrainStore((state) => state.terrainHeightScale)
	const waterHeight = useTerrainStore((state) => state.waterHeight)

	// GPU erosion compute - produces heightmap texture + CPU readback data
	const { sampleHeight, heightmapTexture, detailTexture, computeVersion, paramsVersion, bufferSize, coverageOrigin, coverageSize } = useErosionCompute()

	// Create terrain API when compute data changes
	const terrain = useMemo(() => {
		const getHeight = (x, z) => sampleHeight(x, z) * terrainHeightScale

		const getNormal = (x, z, target) => {
			const result = target || _normalScratch
			const eps = terrainSize / 512
			const hL = sampleHeight(x - eps, z) * terrainHeightScale
			const hR = sampleHeight(x + eps, z) * terrainHeightScale
			const hD = sampleHeight(x, z - eps) * terrainHeightScale
			const hU = sampleHeight(x, z + eps) * terrainHeightScale
			const nx = -(hR - hL) / (2 * eps)
			const nz = -(hU - hD) / (2 * eps)
			result.set(nx, 1, nz).normalize()
			return result
		}

		const isWater = (x, z) => sampleHeight(x, z) < waterHeight

		return {
			sampleHeight,
			getHeight,
			getNormal,
			isWater,
			terrainSize,
			terrainHeightScale,
			heightmapTexture,
			detailTexture,
			bufferSize,
			coverageOrigin,
			coverageSize,
			computeVersion,
			paramsVersion,
		}
	}, [computeVersion, paramsVersion, sampleHeight, terrainSize, terrainHeightScale, waterHeight, heightmapTexture, detailTexture, bufferSize, coverageOrigin, coverageSize])

	// Stable ref for imperative access (useFrame, physics)
	const terrainRef = useRef(terrain)
	terrainRef.current = terrain

	const value = useMemo(
		() => ({
			...terrain,
			ref: terrainRef,
		}),
		[terrain]
	)

	return <TerrainContext.Provider value={value}>{children}</TerrainContext.Provider>
}

export function useTerrainContext() {
	const context = useContext(TerrainContext)
	if (!context) {
		throw new Error('useTerrainContext must be used within a TerrainProvider')
	}
	return context
}
