import { useState, useRef, startTransition } from 'react'
import { useFrame } from '@react-three/fiber'

import useTerrainStore from '../store/terrainStore'
import {
	MAX_HORIZON_TIERS,
	DETAIL_TIER_ID,
	DETAIL_ROOT_SIZE,
	DETAIL_GRID_SIZE,
} from '../config/renderer'
import { SUB_GRID_SIZE } from './useRootTerrainCache'
import {
	QuadtreeNode,
	getEdgeStitchInfo,
	edgeStitchEqual,
	getRootIdFromGrid,
	getRootDescriptorForGrid,
	getNestedHorizonRadius,
} from '../utils/terrain/quadtree'

// Adaptive low-end tuning: keeps full infinite horizon (>= 131-262 km) while
// cutting triangle count ~45% when PerformanceMonitor signals degraded FPS.
const DEGRADED_MAX_TIERS = 6
const DEGRADED_SPLIT_CAP = 1.9
const REF_TAN_HALF_FOV = Math.tan((52 * Math.PI) / 360)

/**
 * Camera-driven nested multi-tier quadtree LOD clipmap with 3D AABB SSE
 * and a near-field 512m Detail Tier (4.1m/texel).
 *
 * Layout:
 * - Detail Tier (DETAIL_TIER_ID): 4×4 grid of 512m roots centered on camera
 *   (16 atlas slots, data-only overlay providing 4× sharper near-camera height/normals).
 * - Tier 0: 6×6 grid of base roots (2048m → 36 roots, min radius 4.1 km)
 *   aligned to the 3×3 Tier-1 parent block centered on the camera.
 * - Tier k (k = 1..tiers-1): 6×6 grid of size (rootSize * 2^k) minus the 3×3
 *   inner cutout covered by Tier k-1 (27 roots per tier).
 *
 * Guarantees:
 * - True 3D AABB distance with FOV scaling + roughness/underwater geometric error cutoff.
 * - Uniform per-level split thresholds so CDLOD vertex geomorphing stays 100% crack-free.
 * - Every tier boundary has 1-2 full ring cells of buffer on all 4 sides
 *   (strictly <= 2:1 size ratio between adjacent roots across tiers).
 * - Guaranteed minimum coverage radius of 2 * rootSize * 2^(tiers-1) in every
 *   cardinal direction (262 km at 7 tiers, 131 km at 6 tiers).
 * - Only Tier-0 leaves are pushed to React state (`leafTiles`) for Vegetation,
 *   while all tiers render in 1 instanced draw call via `leafTilesRef`.
 */
const useQuadtreeLOD = (setActiveRoots, rootEntriesByIdRef, computeVersion = 0) => {
	const [leafTiles, setLeafTiles] = useState([])
	const leafTilesRef = useRef([])
	const horizonRadiusRef = useRef(getNestedHorizonRadius(2048, MAX_HORIZON_TIERS))
	const effectiveSplitScaleRef = useRef(2.5)
	const quadtreeRoots = useRef(new Map())
	const lastUpdatePos = useRef({ x: null, y: null, z: null })
	const lastUpdateTime = useRef(0)
	const lastConfigKey = useRef(null)
	const lastLodKey = useRef(null)
	const lastRootKeys = useRef(null)
	const lastComputeVersion = useRef(-1)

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

		// FOV-invariant screen-space projection scaling (normalized to default 52° FOV)
		const fovRad = ((camera.fov || 52) * Math.PI) / 360
		const fovScale = Math.max(0.5, Math.min(2.5, REF_TAN_HALF_FOV / Math.tan(fovRad)))
		const splitScale = effectiveSplit * fovScale
		effectiveSplitScaleRef.current = splitScale

		horizonRadiusRef.current = getNestedHorizonRadius(rootSize, effectiveTiers)

		// Reset all roots when structural tiling config changes
		const configKey = `${rootSize},${minTileSize}`
		if (lastConfigKey.current !== configKey) {
			quadtreeRoots.current.clear()
			lastUpdatePos.current = { x: null, y: null, z: null }
			lastConfigKey.current = configKey
		}

		// Force immediate rebuild if LOD params, FOV, or degraded mode changed
		const lodKey = `${effectiveTiers},${effectiveSplit},${Math.round(fovScale * 100)},${lodHysteresis},${tileResolution},${performanceDegraded ? 1 : 0}`
		const lodConfigChanged = lastLodKey.current !== lodKey
		if (lodConfigChanged) {
			lastLodKey.current = lodKey
		}

		// Also refresh SSE bounds when new readbacks arrive (throttled to steady update rate)
		const boundsUpdated = lastComputeVersion.current !== computeVersion

		// Throttle steady camera updates to ~10 updates/sec (skip throttle if LOD config changed)
		if (!lodConfigChanged && currentTime - lastUpdateTime.current < 0.1) return

		const { x, y, z } = camera.position
		const isFirst = lastUpdatePos.current.x === null
		if (!isFirst && !lodConfigChanged && !boundsUpdated) {
			const dx = x - lastUpdatePos.current.x
			const dy = y - lastUpdatePos.current.y
			const dz = z - lastUpdatePos.current.z
			if (dx * dx + dz * dz < minTileSize * minTileSize && dy * dy < minTileSize * minTileSize) {
				return
			}
		}
		lastUpdatePos.current = { x, y, z }
		lastUpdateTime.current = currentTime
		lastComputeVersion.current = computeVersion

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

		// Emit near-field 4×4 Detail Tier (512m roots, 4.1m/texel) centered on camera.
		// Data-only atlas overlay — Tier-0 quadtree leaves <= 512m bind directly to these slots.
		const detailHalf = DETAIL_GRID_SIZE >> 1
		const dMinGX = Math.floor(x / DETAIL_ROOT_SIZE) - detailHalf
		const dMinGZ = Math.floor(z / DETAIL_ROOT_SIZE) - detailHalf
		for (let gx = dMinGX; gx < dMinGX + DETAIL_GRID_SIZE; gx++) {
			for (let gz = dMinGZ; gz < dMinGZ + DETAIL_GRID_SIZE; gz++) {
				const desc = getRootDescriptorForGrid(gx, gz, DETAIL_ROOT_SIZE, DETAIL_TIER_ID)
				rootsNeeded.set(desc.key, desc)
			}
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

		// Subdivide/merge all active roots using true 3D AABB distance + roughness/underwater SSE.
		// Outer tiers cap subdivision at Nyquist-matched S_k / 8 (or S_k / 4 degraded) for 16×16 tiles
		// so finest outer vertex spacing (S_k / 128) matches the 128×128 atlas texel grid.
		const byId = rootEntriesByIdRef?.current
		const outerMinDivisor = performanceDegraded ? 4 : 8
		const conservativeMinY = Math.max(0, waterHeight * 0.65) * terrainHeightScale
		const conservativeMaxY = Math.max(waterHeight + 0.35, 0.72) * terrainHeightScale

		let currentRootEntry = null
		let currentTier = 0

		const queryNodeBounds = (qNode, baseMinSize, out) => {
			// For Tier-0 nodes <= 512m, prefer the 512m Detail Tier's 4× finer 8×8 sub-block grid if loaded
			let entry = currentRootEntry
			if (currentTier === 0 && byId && qNode.size <= DETAIL_ROOT_SIZE) {
				const dgx = Math.floor(qNode.centerX / DETAIL_ROOT_SIZE)
				const dgz = Math.floor(qNode.centerZ / DETAIL_ROOT_SIZE)
				const detailEntry = byId.get(getRootIdFromGrid(dgx, dgz, DETAIL_TIER_ID))
				if (detailEntry && detailEntry.hasReadback) {
					entry = detailEntry
				}
			}

			if (!entry || !entry.hasReadback) {
				out.minY = conservativeMinY
				out.maxY = conservativeMaxY
				out.minAllowedSize = baseMinSize
				return
			}

			const half = qNode.size * 0.5
			const minX = qNode.centerX - half
			const minZ = qNode.centerZ - half
			const blockWorld = entry.size / SUB_GRID_SIZE
			const bx0 = Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((minX - entry.origin[0]) / blockWorld)))
			const bz0 = Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((minZ - entry.origin[1]) / blockWorld)))
			const bx1 = Math.max(bx0, Math.min(SUB_GRID_SIZE - 1, Math.floor((minX + qNode.size - 0.001 - entry.origin[0]) / blockWorld)))
			const bz1 = Math.max(bz0, Math.min(SUB_GRID_SIZE - 1, Math.floor((minZ + qNode.size - 0.001 - entry.origin[1]) / blockWorld)))

			const minGrid = entry.minHeightGrid
			const maxGrid = entry.maxHeightGrid
			const treeGrid = entry.treeGrid
			let minH = Infinity
			let maxH = -Infinity
			let hasTrees = false

			for (let bz = bz0; bz <= bz1; bz++) {
				const row = bz * SUB_GRID_SIZE
				for (let bx = bx0; bx <= bx1; bx++) {
					const idx = row + bx
					if (minGrid[idx] < minH) minH = minGrid[idx]
					if (maxGrid[idx] > maxH) maxH = maxGrid[idx]
					if (treeGrid[idx] === 1) hasTrees = true
				}
			}

			if (!Number.isFinite(minH)) {
				out.minY = conservativeMinY
				out.maxY = conservativeMaxY
				out.minAllowedSize = baseMinSize
				return
			}

			out.minY = minH * terrainHeightScale
			out.maxY = maxH * terrainHeightScale

			// Roughness-weighted geometric error cutoff:
			// - Deeply submerged ocean floor doesn't need 32m/64m mesh density.
			// - Nearly flat, treeless plains (< 2.5m relief) stop at 64m (4m vertex spacing, sub-pixel error).
			// - Forested tiles preserve full 32m/64m/128m hierarchy so near 3D tree LODs stay intact.
			const relief = (maxH - minH) * terrainHeightScale
			if (maxH < waterHeight - 0.004) {
				out.minAllowedSize = Math.max(baseMinSize, 128)
			} else if (!hasTrees && relief < 2.5) {
				out.minAllowedSize = Math.max(baseMinSize, 64)
			} else {
				out.minAllowedSize = baseMinSize
			}
		}

		for (const [, entry] of quadtreeRoots.current) {
			const { desc, node } = entry
			currentTier = desc.tier
			currentRootEntry = byId ? byId.get(desc.id) : null
			const tierMinSize = desc.tier === 0 ? minTileSize : Math.max(minTileSize, desc.size / outerMinDivisor)
			node.update(camera.position, splitScale, lodHysteresis, tierMinSize, queryNodeBounds)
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

	return { leafTiles, leafTilesRef, horizonRadiusRef, effectiveSplitScaleRef }
}

export default useQuadtreeLOD
