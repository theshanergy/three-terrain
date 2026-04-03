// Terrain Context - provides terrain data via GPU erosion compute
// All terrain queries (height, normal, water) flow through this context

import { createContext, useContext, useMemo, useRef } from 'react'

import useTerrainStore from '../store/terrainStore'
import useErosionCompute from '../hooks/useErosionCompute'

const TerrainContext = createContext(null)

export function TerrainProvider({ children }) {
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const terrainHeightScale = useTerrainStore((state) => state.terrainHeightScale)
	const waterHeight = useTerrainStore((state) => state.waterHeight)

	// GPU erosion compute - produces heightmap texture + CPU readback data
	const { sampleHeight, sampleChannel, heightmapTexture, detailTexture, computeVersion, paramsVersion, bufferSize, coverageOrigin, coverageSize } = useErosionCompute()

	// Stable ref for imperative access (useFrame, physics)
	const terrainRef = useRef(null)

	// Create terrain API when compute data changes
	const terrain = useMemo(() => {
		const getHeight = (x, z) => sampleHeight(x, z) * terrainHeightScale

		return {
			sampleHeight,
			sampleChannel,
			getHeight,
			terrainSize,
			terrainHeightScale,
			waterHeight,
			heightmapTexture,
			detailTexture,
			bufferSize,
			coverageOrigin,
			coverageSize,
			computeVersion,
			paramsVersion,
			ref: terrainRef,
		}
	}, [computeVersion, paramsVersion, sampleHeight, sampleChannel, terrainSize, terrainHeightScale, waterHeight, heightmapTexture, detailTexture, bufferSize, coverageOrigin, coverageSize])

	terrainRef.current = terrain

	return <TerrainContext.Provider value={terrain}>{children}</TerrainContext.Provider>
}

export function useTerrainContext() {
	const context = useContext(TerrainContext)
	if (!context) {
		throw new Error('useTerrainContext must be used within a TerrainProvider')
	}
	return context
}
