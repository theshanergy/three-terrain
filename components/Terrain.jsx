import { useState, useRef, startTransition } from 'react'
import { useFrame } from '@react-three/fiber'

import useTerrainStore from '../store/terrainStore'
import { useTerrainContext } from '../context/TerrainContext'
import { QuadtreeNode, getEdgeStitchInfo } from '../utils/terrain/quadtree'
import useTerrainMaterial from '../hooks/useTerrainMaterial'
import useWaterMaterial from '../hooks/useWaterMaterial'
import TerrainTile from './TerrainTile'

/**
 * Terrain - Camera-driven infinite LOD terrain using a grid of quadtree roots.
 * As the camera moves, root chunks are created/removed around it (viewRange).
 * Each root is a QuadtreeNode that subdivides based on camera distance (lodSplitFactor).
 * Materials are created once and shared across all TerrainTile instances.
 * Heights tile seamlessly by using modulo UV sampling (see useErosionCompute).
 */
const Terrain = () => {
	const terrain = useTerrainContext()
	const { heightmapTexture, detailTexture } = terrain

	const terrainMaterial = useTerrainMaterial(heightmapTexture, detailTexture)
	const waterMaterial = useWaterMaterial()

	const [leafTiles, setLeafTiles] = useState([])
	const quadtreeRoots = useRef(new Map())
	const lastUpdatePos = useRef({ x: null, z: null })
	const lastUpdateTime = useRef(0)
	const lastConfigKey = useRef(null)

	useFrame(({ camera, clock }) => {
		const { rootSize, minTileSize, tileResolution, lodSplitFactor, lodHysteresis, viewRange } = useTerrainStore.getState()
		const currentTime = clock.getElapsedTime()

		// Reset all roots when key config changes (preset switch, etc.)
		const configKey = `${rootSize},${minTileSize}`
		if (lastConfigKey.current !== configKey) {
			quadtreeRoots.current.clear()
			lastUpdatePos.current = { x: null, z: null }
			lastConfigKey.current = configKey
		}

		// Throttle to ~10 updates/sec
		if (currentTime - lastUpdateTime.current < 0.1) return

		// Skip if camera hasn't moved more than one minTileSize in XZ
		const { x, z } = camera.position
		const isFirst = lastUpdatePos.current.x === null
		if (!isFirst) {
			const dx = x - lastUpdatePos.current.x
			const dz = z - lastUpdatePos.current.z
			if (dx * dx + dz * dz < minTileSize * minTileSize) return
		}
		lastUpdatePos.current = { x, z }
		lastUpdateTime.current = currentTime

		// Determine which root chunks are needed around the camera
		const rootsNeeded = new Set()
		const centerRootX = Math.floor(camera.position.x / rootSize)
		const centerRootZ = Math.floor(camera.position.z / rootSize)
		const maxDepth = Math.round(Math.log2(rootSize / minTileSize))

		for (let rx = -viewRange; rx <= viewRange; rx++) {
			for (let rz = -viewRange; rz <= viewRange; rz++) {
				const rootTileX = centerRootX + rx
				const rootTileZ = centerRootZ + rz
				const rootX = rootTileX * rootSize + rootSize / 2
				const rootZ = rootTileZ * rootSize + rootSize / 2
				const rootKey = `${rootX},${rootZ}`
				rootsNeeded.add(rootKey)

				if (!quadtreeRoots.current.has(rootKey)) {
					quadtreeRoots.current.set(rootKey, new QuadtreeNode(rootX, rootZ, rootSize, maxDepth))
				}
			}
		}

		// Remove roots that are out of range
		for (const [key] of quadtreeRoots.current) {
			if (!rootsNeeded.has(key)) quadtreeRoots.current.delete(key)
		}

		// Update (subdivide/merge) all active roots based on camera position
		for (const [, root] of quadtreeRoots.current) {
			root.update(camera.position, lodSplitFactor, lodHysteresis, minTileSize)
		}

		// Collect all leaves from all roots into a shared node map for cross-root stitching
		const allLeaves = []
		const allNodes = new Map()
		for (const [, root] of quadtreeRoots.current) {
			root.collectLeaves(allLeaves, allNodes)
		}

		const nextTiles = allLeaves.map((node) => ({
			node,
			edgeStitchInfo: getEdgeStitchInfo(node, allNodes, minTileSize, tileResolution, rootSize),
		}))

		startTransition(() => {
			setLeafTiles((prevTiles) => {
				if (prevTiles.length !== nextTiles.length) return nextTiles

				const prevMap = new Map()
				for (const tile of prevTiles) prevMap.set(tile.node.key, tile)

				for (const newTile of nextTiles) {
					const old = prevMap.get(newTile.node.key)
					if (!old) return nextTiles
					const o = old.edgeStitchInfo
					const n = newTile.edgeStitchInfo
					if (
						o.north.needsStitch !== n.north.needsStitch ||
						o.south.needsStitch !== n.south.needsStitch ||
						o.east.needsStitch !== n.east.needsStitch ||
						o.west.needsStitch !== n.west.needsStitch ||
						o.north.neighborStep !== n.north.neighborStep ||
						o.south.neighborStep !== n.south.neighborStep ||
						o.east.neighborStep !== n.east.neighborStep ||
						o.west.neighborStep !== n.west.neighborStep
					) return nextTiles
				}

				return prevTiles
			})
		})
	})

	return (
		<group name='Terrain'>
			{leafTiles.map(({ node, edgeStitchInfo }) => (
				<TerrainTile
					key={node.key}
					node={node}
					edgeStitchInfo={edgeStitchInfo}
					terrainMaterial={terrainMaterial}
					waterMaterial={waterMaterial}
				/>
			))}
		</group>
	)
}

export default Terrain


