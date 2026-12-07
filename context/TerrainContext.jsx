// Terrain Context - provides unified GPU terrain atlas, CPU spatial queries,
// and root streaming state to all terrain, water, grass, vegetation, and camera systems.

import { createContext, useContext, useMemo, useRef, useState } from 'react'

import useTerrainStore from '../store/terrainStore'
import useRootTerrainCache from '../hooks/useRootTerrainCache'

const TerrainContext = createContext(null)

export function TerrainProvider({ children }) {
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const terrainHeightScale = useTerrainStore((state) => state.terrainHeightScale)
	const waterHeight = useTerrainStore((state) => state.waterHeight)
	const rootSize = useTerrainStore((state) => state.rootSize)
	const [activeRoots, setActiveRoots] = useState([])

	const rootTerrain = useRootTerrainCache(activeRoots)
	const terrainRef = useRef(null)

	const terrain = useMemo(
		() => ({
			...rootTerrain,
			getHeight: (x, z) => rootTerrain.sampleHeight(x, z) * terrainHeightScale,
			terrainSize,
			terrainHeightScale,
			waterHeight,
			rootSize,
			setActiveRoots,
			ref: terrainRef,
		}),
		[
			rootTerrain.computeVersion,
			rootTerrain.paramsVersion,
			rootTerrain.heightAtlasTexture,
			rootTerrain.normalAtlasTexture,
			rootTerrain.detailTexture,
			rootTerrain.macroShadowTexture,
			rootTerrain.macroShadowRect,
			rootTerrain.sampleHeight,
			rootTerrain.sampleChannel,
			rootTerrain.getEntryForWorld,
			rootTerrain.findScenicSpot,
			rootTerrain.coreReady,
			terrainSize,
			terrainHeightScale,
			waterHeight,
			rootSize,
		],
	)

	terrainRef.current = terrain

	return <TerrainContext.Provider value={terrain}>{children}</TerrainContext.Provider>
}

export function useTerrainContext() {
	const context = useContext(TerrainContext)
	if (!context) throw new Error('useTerrainContext must be used within a TerrainProvider')
	return context
}
