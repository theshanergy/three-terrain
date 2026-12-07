// Terrain Context - provides unified GPU terrain atlas, CPU spatial queries,
// and root streaming state to all terrain, water, grass, vegetation, and camera systems.

import { createContext, useContext, useMemo, useRef, useState, useCallback } from 'react'

import useTerrainStore from '../store/terrainStore'
import useRootTerrainCache from '../hooks/useRootTerrainCache'

const TerrainContext = createContext(null)

function sameRoots(prevRoots, nextRoots) {
	if (prevRoots === nextRoots) return true
	if (prevRoots.length !== nextRoots.length) return false
	for (let i = 0; i < prevRoots.length; i++) {
		const prev = prevRoots[i]
		const next = nextRoots[i]
		if (
			prev.key !== next.key ||
			prev.tier !== next.tier ||
			prev.size !== next.size ||
			prev.origin[0] !== next.origin[0] ||
			prev.origin[1] !== next.origin[1]
		) {
			return false
		}
	}
	return true
}

export function TerrainProvider({ children }) {
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const terrainHeightScale = useTerrainStore((state) => state.terrainHeightScale)
	const waterHeight = useTerrainStore((state) => state.waterHeight)
	const rootSize = useTerrainStore((state) => state.rootSize)
	const [activeRoots, setActiveRootsState] = useState([])

	// Unified GPU Root Terrain Atlas (heightmap + baked normals + detail noise + Tier-0 async CPU readback)
	const rootTerrain = useRootTerrainCache(activeRoots)

	const setActiveRoots = useCallback((roots) => {
		setActiveRootsState((prevRoots) => {
			if (sameRoots(prevRoots, roots)) return prevRoots
			return roots.map((root) => ({
				id: root.id,
				tier: root.tier ?? 0,
				gridX: root.gridX,
				gridZ: root.gridZ,
				key: root.key,
				origin: [root.origin[0], root.origin[1]],
				size: root.size,
			}))
		})
	}, [])

	// Stable ref for imperative access (useFrame, camera collision, frustum culling)
	const terrainRef = useRef(null)

	const terrain = useMemo(() => {
		const getHeight = (x, z) => rootTerrain.sampleHeight(x, z) * terrainHeightScale

		return {
			sampleHeight: rootTerrain.sampleHeight,
			sampleChannel: rootTerrain.sampleChannel,
			getEntryForWorld: rootTerrain.getEntryForWorld,
			findScenicSpot: rootTerrain.findScenicSpot,
			getHeight,
			terrainSize,
			terrainHeightScale,
			waterHeight,
			rootSize,
			heightAtlasTexture: rootTerrain.heightAtlasTexture,
			normalAtlasTexture: rootTerrain.normalAtlasTexture,
			detailTexture: rootTerrain.detailTexture,
			macroShadowTexture: rootTerrain.macroShadowTexture,
			macroShadowRect: rootTerrain.macroShadowRect,
			rootEntries: rootTerrain.rootEntries,
			rootEntriesRef: rootTerrain.rootEntriesRef,
			rootEntriesByIdRef: rootTerrain.rootEntriesByIdRef,
			coreReady: rootTerrain.coreReady,
			setActiveRoots,
			computeVersion: rootTerrain.computeVersion,
			paramsVersion: rootTerrain.paramsVersion,
			ref: terrainRef,
		}
	}, [
		rootTerrain.computeVersion,
		rootTerrain.paramsVersion,
		rootTerrain.rootEntries,
		rootTerrain.rootEntriesRef,
		rootTerrain.rootEntriesByIdRef,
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
		setActiveRoots,
		terrainSize,
		terrainHeightScale,
		waterHeight,
		rootSize,
	])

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
