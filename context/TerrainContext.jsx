// Terrain Context - provides terrain data via GPU erosion compute
// All terrain queries (height, normal, water) flow through this context

import { createContext, useContext, useMemo, useRef, useState, useCallback } from 'react'

import useTerrainStore from '../store/terrainStore'
import useErosionCompute from '../hooks/useErosionCompute'
import useRootTerrainCache from '../hooks/useRootTerrainCache'

const TerrainContext = createContext(null)
const GrassMapContext = createContext(null)

function sameRoots(prevRoots, nextRoots) {
	if (prevRoots === nextRoots) return true
	if (prevRoots.length !== nextRoots.length) return false
	for (let i = 0; i < prevRoots.length; i++) {
		const prev = prevRoots[i]
		const next = nextRoots[i]
		if (
			prev.key !== next.key ||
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
	const [activeRoots, setActiveRootsState] = useState([])

	// Stable root-owned terrain cache for geometry, collision, vegetation, and terrain shading.
	const rootTerrain = useRootTerrainCache(activeRoots)

	// Sliding-window erosion compute for grass rendering.
	const { heightmapTexture, normalTexture, detailTexture, coverageOrigin, coverageSize } = useErosionCompute()

	const setActiveRoots = useCallback((roots) => {
		setActiveRootsState((prevRoots) => {
			if (sameRoots(prevRoots, roots)) return prevRoots
			return roots.map((root) => ({
				key: root.key,
				origin: [root.origin[0], root.origin[1]],
				size: root.size,
			}))
		})
	}, [])

	// Stable ref for imperative access (useFrame, physics)
	const terrainRef = useRef(null)

	// Create terrain API when compute data changes
	const terrain = useMemo(() => {
		const getHeight = (x, z) => rootTerrain.sampleHeight(x, z) * terrainHeightScale

		return {
			sampleHeight: rootTerrain.sampleHeight,
			sampleChannel: rootTerrain.sampleChannel,
			getHeight,
			terrainSize,
			terrainHeightScale,
			waterHeight,
			rootEntries: rootTerrain.rootEntries,
			setActiveRoots,
			computeVersion: rootTerrain.computeVersion,
			paramsVersion: rootTerrain.paramsVersion,
			ref: terrainRef,
		}
	}, [rootTerrain.computeVersion, rootTerrain.paramsVersion, rootTerrain.rootEntries, rootTerrain.sampleHeight, rootTerrain.sampleChannel, setActiveRoots, terrainSize, terrainHeightScale, waterHeight])

	const grassMap = useMemo(() => ({
		heightmapTexture,
		normalTexture,
		detailTexture,
		coverageOrigin,
		coverageSize,
		terrainHeightScale,
		terrainSize,
	}), [heightmapTexture, normalTexture, detailTexture, coverageOrigin, coverageSize, terrainHeightScale, terrainSize])

	terrainRef.current = terrain

	return (
		<TerrainContext.Provider value={terrain}>
			<GrassMapContext.Provider value={grassMap}>{children}</GrassMapContext.Provider>
		</TerrainContext.Provider>
	)
}

export function useTerrainContext() {
	const context = useContext(TerrainContext)
	if (!context) {
		throw new Error('useTerrainContext must be used within a TerrainProvider')
	}
	return context
}

export function useGrassMapContext() {
	const context = useContext(GrassMapContext)
	if (!context) {
		throw new Error('useGrassMapContext must be used within a TerrainProvider')
	}
	return context
}
