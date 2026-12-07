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
	getEdgeStitchMask,
	querySubGridBounds,
	getRootIdFromGrid,
	getRootDescriptorForGrid,
	getNestedHorizonRadius,
} from '../utils/terrain/quadtree'

// Adaptive low-end tuning: keeps full infinite horizon (>= 131-262 km) while
// cutting triangle count ~45% when PerformanceMonitor signals degraded FPS.
const DEGRADED_MAX_TIERS = 6
const DEGRADED_SPLIT_CAP = 1.9
const REF_TAN_HALF_FOV = Math.tan((52 * Math.PI) / 360)

const _subBounds = { minH: 0, maxH: 1, hasTrees: false }

/**
 * Camera-driven nested multi-tier quadtree LOD clipmap with 3D AABB SSE
 * and a near-field 512m Detail Tier (4.1m/texel).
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
		const effectiveSplit = performanceDegraded ? Math.min(lodSplitFactor, DEGRADED_SPLIT_CAP) : lodSplitFactor

		const fovRad = ((camera.fov || 52) * Math.PI) / 360
		const fovScale = Math.max(0.5, Math.min(2.5, REF_TAN_HALF_FOV / Math.tan(fovRad)))
		const splitScale = effectiveSplit * fovScale
		effectiveSplitScaleRef.current = splitScale
		horizonRadiusRef.current = getNestedHorizonRadius(rootSize, effectiveTiers)

		const configKey = `${rootSize},${minTileSize}`
		if (lastConfigKey.current !== configKey) {
			quadtreeRoots.current.clear()
			lastUpdatePos.current = { x: null, y: null, z: null }
			lastConfigKey.current = configKey
		}

		const lodKey = `${effectiveTiers},${effectiveSplit},${Math.round(fovScale * 100)},${lodHysteresis},${tileResolution},${performanceDegraded ? 1 : 0}`
		const lodConfigChanged = lastLodKey.current !== lodKey
		if (lodConfigChanged) lastLodKey.current = lodKey

		const boundsUpdated = lastComputeVersion.current !== computeVersion
		if (!lodConfigChanged && currentTime - lastUpdateTime.current < 0.1) return

		const { x, y, z } = camera.position
		if (lastUpdatePos.current.x !== null && !lodConfigChanged && !boundsUpdated) {
			const dx = x - lastUpdatePos.current.x
			const dy = y - lastUpdatePos.current.y
			const dz = z - lastUpdatePos.current.z
			if (dx * dx + dz * dz < minTileSize * minTileSize && dy * dy < minTileSize * minTileSize) return
		}
		lastUpdatePos.current = { x, y, z }
		lastUpdateTime.current = currentTime
		lastComputeVersion.current = computeVersion

		// Build nested 6×6 root rings across all active tiers (strict 3×3 parent alignment)
		const rootsNeeded = new Map()
		const baseDepth = Math.round(Math.log2(rootSize / minTileSize))
		let prevMinX = 0, prevMaxX = 0, prevMinZ = 0, prevMaxZ = 0

		for (let tier = 0; tier < effectiveTiers; tier++) {
			const tierSize = rootSize * Math.pow(2, tier)
			const parentSize = tierSize * 2
			const parentMinX = Math.floor(x / parentSize) - 1
			const parentMinZ = Math.floor(z / parentSize) - 1
			const minGX = parentMinX * 2
			const minGZ = parentMinZ * 2
			const tierLod = baseDepth + tier

			for (let gx = minGX; gx <= minGX + 5; gx++) {
				for (let gz = minGZ; gz <= minGZ + 5; gz++) {
					if (tier > 0 && gx >= prevMinX && gx <= prevMaxX && gz >= prevMinZ && gz <= prevMaxZ) continue
					const desc = getRootDescriptorForGrid(gx, gz, tierSize, tier)
					rootsNeeded.set(desc.key, desc)
					if (!quadtreeRoots.current.has(desc.key)) {
						quadtreeRoots.current.set(desc.key, {
							desc,
							node: new QuadtreeNode(desc.origin[0] + tierSize * 0.5, desc.origin[1] + tierSize * 0.5, tierSize, tierLod),
						})
					}
				}
			}

			prevMinX = parentMinX
			prevMaxX = parentMinX + 2
			prevMinZ = parentMinZ
			prevMaxZ = parentMinZ + 2
		}

		// Near-field 4×4 Detail Tier (512m roots, 4.1m/texel) centered on camera
		const detailHalf = DETAIL_GRID_SIZE >> 1
		const dMinGX = Math.floor(x / DETAIL_ROOT_SIZE) - detailHalf
		const dMinGZ = Math.floor(z / DETAIL_ROOT_SIZE) - detailHalf
		for (let gx = dMinGX; gx < dMinGX + DETAIL_GRID_SIZE; gx++) {
			for (let gz = dMinGZ; gz < dMinGZ + DETAIL_GRID_SIZE; gz++) {
				const desc = getRootDescriptorForGrid(gx, gz, DETAIL_ROOT_SIZE, DETAIL_TIER_ID)
				rootsNeeded.set(desc.key, desc)
			}
		}

		let rootKeysChanged = !lastRootKeys.current || lastRootKeys.current.size !== rootsNeeded.size
		if (!rootKeysChanged) {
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

		for (const key of quadtreeRoots.current.keys()) {
			if (!rootsNeeded.has(key)) quadtreeRoots.current.delete(key)
		}

		const byId = rootEntriesByIdRef?.current
		const outerMinDivisor = performanceDegraded ? 4 : 8
		const conservativeMinY = Math.max(0, waterHeight * 0.65) * terrainHeightScale
		const conservativeMaxY = Math.max(waterHeight + 0.35, 0.72) * terrainHeightScale

		let currentRootEntry = null
		let currentTier = 0

		const queryNodeBounds = (qNode, baseMinSize, out) => {
			let entry = currentRootEntry
			if (currentTier === 0 && byId && qNode.size <= DETAIL_ROOT_SIZE) {
				const dgx = Math.floor(qNode.centerX / DETAIL_ROOT_SIZE)
				const dgz = Math.floor(qNode.centerZ / DETAIL_ROOT_SIZE)
				const detailEntry = byId.get(getRootIdFromGrid(dgx, dgz, DETAIL_TIER_ID))
				if (detailEntry && detailEntry.hasReadback) entry = detailEntry
			}

			const half = qNode.size * 0.5
			if (!querySubGridBounds(entry, qNode.centerX - half, qNode.centerZ - half, qNode.size, SUB_GRID_SIZE, _subBounds)) {
				out.minY = conservativeMinY
				out.maxY = conservativeMaxY
				out.minAllowedSize = baseMinSize
				return
			}

			out.minY = _subBounds.minH * terrainHeightScale
			out.maxY = _subBounds.maxH * terrainHeightScale
			const relief = (_subBounds.maxH - _subBounds.minH) * terrainHeightScale
			if (_subBounds.maxH < waterHeight - 0.004) {
				out.minAllowedSize = Math.max(baseMinSize, 128)
			} else if (!_subBounds.hasTrees && relief < 2.5) {
				out.minAllowedSize = Math.max(baseMinSize, 64)
			} else {
				out.minAllowedSize = baseMinSize
			}
		}

		for (const { desc, node } of quadtreeRoots.current.values()) {
			currentTier = desc.tier
			currentRootEntry = byId ? byId.get(desc.id) : null
			const tierMinSize = desc.tier === 0 ? minTileSize : Math.max(minTileSize, desc.size / outerMinDivisor)
			node.update(camera.position, splitScale, lodHysteresis, tierMinSize, queryNodeBounds)
		}

		const allLeafRecords = []
		const allNodes = new Map()
		const rootLeavesScratch = []
		for (const { desc, node } of quadtreeRoots.current.values()) {
			rootLeavesScratch.length = 0
			node.collectLeaves(rootLeavesScratch, allNodes)
			for (let i = 0; i < rootLeavesScratch.length; i++) {
				allLeafRecords.push({
					node: rootLeavesScratch[i],
					rootId: desc.id,
					rootKey: desc.key,
					rootSize: desc.size,
					tier: desc.tier,
					edgeStitchMask: 0,
				})
			}
		}

		const maxRootSize = rootSize * Math.pow(2, effectiveTiers - 1)
		const nextTier0Tiles = []
		for (let i = 0; i < allLeafRecords.length; i++) {
			const rec = allLeafRecords[i]
			rec.edgeStitchMask = getEdgeStitchMask(rec.node, allNodes, maxRootSize)
			if (rec.tier === 0) nextTier0Tiles.push(rec)
		}

		leafTilesRef.current = allLeafRecords

		// Only update React state when Tier-0 leaf keys actually change (Vegetation ignores edgeStitchMask)
		startTransition(() => {
			setLeafTiles((prevTiles) => {
				if (prevTiles.length === nextTier0Tiles.length) {
					const prevKeys = new Set()
					for (let i = 0; i < prevTiles.length; i++) prevKeys.add(prevTiles[i].node.key)
					let same = true
					for (let i = 0; i < nextTier0Tiles.length; i++) {
						if (!prevKeys.has(nextTier0Tiles[i].node.key)) {
							same = false
							break
						}
					}
					if (same) return prevTiles
				}
				return nextTier0Tiles
			})
		})
	})

	return { leafTiles, leafTilesRef, horizonRadiusRef, effectiveSplitScaleRef }
}

export default useQuadtreeLOD
