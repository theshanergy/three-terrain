import { useState, useRef, startTransition } from 'react'
import { useFrame } from '@react-three/fiber'

import useTerrainStore from '../store/terrainStore'
import {
	QuadtreeNode,
	getEdgeStitchInfo,
	edgeStitchEqual,
	getRootDescriptorForWorld,
	getRootKeyForWorld,
	getRootIdForWorld,
	getWorldRootGridCoords,
} from '../utils/terrain/quadtree'

const useQuadtreeLOD = (setActiveRoots) => {
	const [leafTiles, setLeafTiles] = useState([])
	const leafTilesRef = useRef([])
	const quadtreeRoots = useRef(new Map())
	const lastUpdatePos = useRef({ x: null, z: null })
	const lastUpdateTime = useRef(0)
	const lastConfigKey = useRef(null)
	const lastLodKey = useRef(null)
	const lastRootKeys = useRef(null)

	useFrame(({ camera, clock }) => {
		const { rootSize, minTileSize, tileResolution, lodSplitFactor, lodHysteresis, viewRange } = useTerrainStore.getState()
		const currentTime = clock.getElapsedTime()

		// Reset all roots when structural tiling config changes
		const configKey = `${rootSize},${minTileSize}`
		if (lastConfigKey.current !== configKey) {
			quadtreeRoots.current.clear()
			lastUpdatePos.current = { x: null, z: null }
			lastConfigKey.current = configKey
		}

		// Force immediate rebuild if viewRange / splitFactor / hysteresis / resolution changed
		const lodKey = `${viewRange},${lodSplitFactor},${lodHysteresis},${tileResolution}`
		const lodConfigChanged = lastLodKey.current !== lodKey
		if (lodConfigChanged) {
			lastLodKey.current = lodKey
		}

		// Throttle steady camera updates to ~10 updates/sec (skip throttle if LOD config changed)
		if (!lodConfigChanged && currentTime - lastUpdateTime.current < 0.1) return

		const { x, z } = camera.position
		const isFirst = lastUpdatePos.current.x === null
		if (!isFirst && !lodConfigChanged) {
			const dx = x - lastUpdatePos.current.x
			const dz = z - lastUpdatePos.current.z
			if (dx * dx + dz * dz < minTileSize * minTileSize) return
		}
		lastUpdatePos.current = { x, z }
		lastUpdateTime.current = currentTime

		// Determine which root chunks are needed around the camera
		const rootsNeeded = new Map()
		const { x: centerRootX, z: centerRootZ } = getWorldRootGridCoords(x, z, rootSize)
		const maxDepth = Math.round(Math.log2(rootSize / minTileSize))

		for (let rx = -viewRange; rx <= viewRange; rx++) {
			for (let rz = -viewRange; rz <= viewRange; rz++) {
				const rootTileX = centerRootX + rx
				const rootTileZ = centerRootZ + rz
				const rootX = rootTileX * rootSize + rootSize * 0.5
				const rootZ = rootTileZ * rootSize + rootSize * 0.5
				const rootKey = `${rootX},${rootZ}`
				if (!rootsNeeded.has(rootKey)) {
					rootsNeeded.set(rootKey, getRootDescriptorForWorld(rootX, rootZ, rootSize))
				}
				if (!quadtreeRoots.current.has(rootKey)) {
					quadtreeRoots.current.set(rootKey, new QuadtreeNode(rootX, rootZ, rootSize, maxDepth))
				}
			}
		}

		// Only call setActiveRoots when the set of root keys actually changed
		let rootKeysChanged = false
		if (!lastRootKeys.current || lastRootKeys.current.size !== rootsNeeded.size) {
			rootKeysChanged = true
		} else {
			for (const key of rootsNeeded.keys()) {
				if (!lastRootKeys.current.has(key)) {
					rootKeysChanged = true
					break
				}
			}
		}
		if (rootKeysChanged) {
			lastRootKeys.current = new Set(rootsNeeded.keys())
			setActiveRoots(Array.from(rootsNeeded.values()))
		}

		// Evict out-of-range roots
		for (const [key] of quadtreeRoots.current) {
			if (!rootsNeeded.has(key)) quadtreeRoots.current.delete(key)
		}

		// Subdivide/merge all active roots based on camera position
		for (const [, root] of quadtreeRoots.current) {
			root.update(camera.position, lodSplitFactor, lodHysteresis, minTileSize)
		}

		// Collect all leaf nodes across roots for cross-root edge stitching
		const allLeaves = []
		const allNodes = new Map()
		for (const [, root] of quadtreeRoots.current) {
			root.collectLeaves(allLeaves, allNodes)
		}

		const nextTiles = allLeaves.map((node) => ({
			node,
			rootId: getRootIdForWorld(node.centerX, node.centerZ, rootSize),
			rootKey: getRootKeyForWorld(node.centerX, node.centerZ, rootSize),
			edgeStitchInfo: getEdgeStitchInfo(node, allNodes, minTileSize, tileResolution, rootSize),
		}))

		// Update imperative ref immediately so GPU terrain/water instancing sees changes with zero latency
		leafTilesRef.current = nextTiles

		startTransition(() => {
			setLeafTiles((prevTiles) => {
				const prevMap = new Map()
				for (const tile of prevTiles) prevMap.set(tile.node.key, tile)

				let changed = prevTiles.length !== nextTiles.length
				const mergedTiles = nextTiles.map((newTile) => {
					const old = prevMap.get(newTile.node.key)
					if (!old) {
						changed = true
						return newTile
					}
					if (!edgeStitchEqual(old.edgeStitchInfo, newTile.edgeStitchInfo)) {
						changed = true
						return newTile
					}
					return old
				})

				return changed ? mergedTiles : prevTiles
			})
		})
	})

	return { leafTiles, leafTilesRef }
}

export default useQuadtreeLOD
