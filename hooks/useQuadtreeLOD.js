import { useState, useRef, startTransition } from 'react'
import { useFrame } from '@react-three/fiber'

import useTerrainStore from '../store/terrainStore'
import { MAX_HORIZON_TIERS } from '../config/renderer'
import {
	QuadtreeNode,
	getEdgeStitchInfo,
	edgeStitchEqual,
	getRootDescriptorForGrid,
	getNestedHorizonRadius,
} from '../utils/terrain/quadtree'

// Adaptive low-end tuning: keeps full infinite horizon (>= 131-262 km) while
// cutting triangle count ~45% when PerformanceMonitor signals degraded FPS.
const DEGRADED_MAX_TIERS = 6
const DEGRADED_SPLIT_CAP = 1.9

/**
 * Camera-driven nested multi-tier quadtree LOD clipmap.
 *
 * Layout:
 * - Tier 0: 6×6 grid of base roots (2048m → 36 roots, min radius 4.1 km)
 *   aligned to the 3×3 Tier-1 parent block centered on the camera.
 * - Tier k (k = 1..tiers-1): 6×6 grid of size (rootSize * 2^k) minus the 3×3
 *   inner cutout covered by Tier k-1 (27 roots per tier).
 *
 * Guarantees:
 * - Every tier boundary has 1-2 full ring cells of buffer on all 4 sides
 *   (strictly <= 2:1 size ratio between adjacent roots across tiers).
 * - Guaranteed minimum coverage radius of 2 * rootSize * 2^(tiers-1) in every
 *   cardinal direction (262 km at 7 tiers, 131 km at 6 tiers).
 * - Only Tier-0 leaves are pushed to React state (`leafTiles`) for Vegetation,
 *   while all tiers render in 1 instanced draw call via `leafTilesRef`.
 */
const useQuadtreeLOD = (setActiveRoots) => {
	const [leafTiles, setLeafTiles] = useState([])
	const leafTilesRef = useRef([])
	const horizonRadiusRef = useRef(getNestedHorizonRadius(2048, MAX_HORIZON_TIERS))
	const quadtreeRoots = useRef(new Map())
	const lastUpdatePos = useRef({ x: null, y: null, z: null })
	const lastUpdateTime = useRef(0)
	const lastConfigKey = useRef(null)
	const lastLodKey = useRef(null)
	const lastRootKeys = useRef(null)

	useFrame(({ camera, clock }) => {
		const {
			rootSize,
			minTileSize,
			tileResolution,
			lodSplitFactor,
			lodHysteresis,
			viewRange,
			waterHeight,
			terrainHeightScale,
			performanceDegraded,
		} = useTerrainStore.getState()
		const currentTime = clock.getElapsedTime()

		const effectiveTiers = Math.max(
			1,
			Math.min(performanceDegraded ? DEGRADED_MAX_TIERS : MAX_HORIZON_TIERS, Math.floor(viewRange))
		)
		const effectiveSplit = performanceDegraded
			? Math.min(lodSplitFactor, DEGRADED_SPLIT_CAP)
			: lodSplitFactor

		horizonRadiusRef.current = getNestedHorizonRadius(rootSize, effectiveTiers)

		// Reset all roots when structural tiling config changes
		const configKey = `${rootSize},${minTileSize}`
		if (lastConfigKey.current !== configKey) {
			quadtreeRoots.current.clear()
			lastUpdatePos.current = { x: null, y: null, z: null }
			lastConfigKey.current = configKey
		}

		// Force immediate rebuild if viewRange / splitFactor / hysteresis / resolution / degraded mode changed
		const lodKey = `${effectiveTiers},${effectiveSplit},${lodHysteresis},${tileResolution},${performanceDegraded ? 1 : 0}`
		const lodConfigChanged = lastLodKey.current !== lodKey
		if (lodConfigChanged) {
			lastLodKey.current = lodKey
		}

		// Throttle steady camera updates to ~10 updates/sec (skip throttle if LOD config changed)
		if (!lodConfigChanged && currentTime - lastUpdateTime.current < 0.1) return

		const { x, y, z } = camera.position
		const isFirst = lastUpdatePos.current.x === null
		if (!isFirst && !lodConfigChanged) {
			const dx = x - lastUpdatePos.current.x
			const dy = y - lastUpdatePos.current.y
			const dz = z - lastUpdatePos.current.z
			if (dx * dx + dz * dz < minTileSize * minTileSize && dy * dy < (minTileSize * 2) * (minTileSize * 2)) {
				return
			}
		}
		lastUpdatePos.current = { x, y, z }
		lastUpdateTime.current = currentTime

		// Build nested 6×6 root rings across all active tiers (strict 3×3 parent alignment)
		const rootsNeeded = new Map()
		const baseDepth = Math.round(Math.log2(rootSize / minTileSize))
		let prevCutoutMinX = 0
		let prevCutoutMaxX = 0
		let prevCutoutMinZ = 0
		let prevCutoutMaxZ = 0

		for (let tier = 0; tier < effectiveTiers; tier++) {
			const tierSize = rootSize * Math.pow(2, tier)
			const parentSize = tierSize * 2
			const parentCenterX = Math.floor(x / parentSize)
			const parentCenterZ = Math.floor(z / parentSize)

			// 3×3 block in parent coordinates === 6×6 block in this tier's coordinates
			const parentMinX = parentCenterX - 1
			const parentMinZ = parentCenterZ - 1
			const minGX = parentMinX * 2
			const maxGX = minGX + 5
			const minGZ = parentMinZ * 2
			const maxGZ = minGZ + 5

			const tierLod = baseDepth + tier

			for (let gx = minGX; gx <= maxGX; gx++) {
				for (let gz = minGZ; gz <= maxGZ; gz++) {
					// Skip the 3×3 interior already covered by Tier (tier - 1)
					if (
						tier > 0 &&
						gx >= prevCutoutMinX &&
						gx <= prevCutoutMaxX &&
						gz >= prevCutoutMinZ &&
						gz <= prevCutoutMaxZ
					) {
						continue
					}

					const desc = getRootDescriptorForGrid(gx, gz, tierSize, tier)
					rootsNeeded.set(desc.key, desc)

					if (!quadtreeRoots.current.has(desc.key)) {
						const centerX = desc.origin[0] + tierSize * 0.5
						const centerZ = desc.origin[1] + tierSize * 0.5
						quadtreeRoots.current.set(desc.key, {
							desc,
							node: new QuadtreeNode(centerX, centerZ, tierSize, tierLod),
						})
					}
				}
			}

			// Next tier's 3×3 cutout is this tier's exact outer bounding box in parent coords
			prevCutoutMinX = parentMinX
			prevCutoutMaxX = parentMinX + 2
			prevCutoutMinZ = parentMinZ
			prevCutoutMaxZ = parentMinZ + 2
		}

		// Only call setActiveRoots when the set of active root keys actually changed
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

		// Evict out-of-range quadtree roots
		for (const [key] of quadtreeRoots.current) {
			if (!rootsNeeded.has(key)) quadtreeRoots.current.delete(key)
		}

		// Damped altitude bias so high-altitude flight coarsens ground far beneath the aircraft
		const waterLevel = waterHeight * terrainHeightScale
		const altAboveSea = Math.max(0, y - waterLevel)
		const altBias = altAboveSea > 400 ? (altAboveSea - 400) * 0.55 : 0
		const altBiasSq = altBias * altBias

		// Subdivide/merge all active roots; outer tiers cap subdivision at Nyquist-matched S_k / 4
		// (or S_k / 2 on degraded devices) so vertices never oversample the heightmap texels.
		const outerMinDivisor = performanceDegraded ? 2 : 4
		for (const [, entry] of quadtreeRoots.current) {
			const { desc, node } = entry
			const tierMinSize = desc.tier === 0 ? minTileSize : Math.max(minTileSize, desc.size / outerMinDivisor)
			node.update(camera.position, effectiveSplit, lodHysteresis, tierMinSize, altBiasSq)
		}

		// Collect all leaf nodes across all tiers for seamless cross-tier edge stitching
		const allLeafRecords = []
		const allNodes = new Map()
		const rootLeavesScratch = []
		for (const [, entry] of quadtreeRoots.current) {
			const { desc, node } = entry
			rootLeavesScratch.length = 0
			node.collectLeaves(rootLeavesScratch, allNodes)
			for (let i = 0; i < rootLeavesScratch.length; i++) {
				allLeafRecords.push({
					node: rootLeavesScratch[i],
					rootId: desc.id,
					rootKey: desc.key,
					rootSize: desc.size,
					tier: desc.tier,
				})
			}
		}

		const maxRootSize = rootSize * Math.pow(2, effectiveTiers - 1)
		const nextTiles = allLeafRecords.map((rec) => ({
			node: rec.node,
			rootId: rec.rootId,
			rootKey: rec.rootKey,
			rootSize: rec.rootSize,
			tier: rec.tier,
			edgeStitchInfo: getEdgeStitchInfo(rec.node, allNodes, minTileSize, tileResolution, maxRootSize),
		}))

		// Update imperative ref immediately so GPU terrain/water instancing sees changes with zero latency
		leafTilesRef.current = nextTiles

		// Only Tier-0 leaves are needed in React state (Vegetation never spawns on distant horizon tiers)
		const nextTier0Tiles = nextTiles.filter((t) => t.tier === 0)

		startTransition(() => {
			setLeafTiles((prevTiles) => {
				const prevMap = new Map()
				for (const tile of prevTiles) prevMap.set(tile.node.key, tile)

				let changed = prevTiles.length !== nextTier0Tiles.length
				const mergedTiles = nextTier0Tiles.map((newTile) => {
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

	return { leafTiles, leafTilesRef, horizonRadiusRef }
}

export default useQuadtreeLOD
