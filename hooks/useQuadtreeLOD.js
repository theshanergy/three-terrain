import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'

import useTerrainStore from '../store/terrainStore'
import {
	MAX_HORIZON_TIERS,
	DETAIL_TIER_ID,
	DETAIL_ROOT_SIZE,
} from '../config/renderer'
import { clipmapRoots, transitionRoots, resident } from '../utils/terrain/clipmap'
import { SUB_GRID_SIZE } from '../utils/terrain/rootBounds'
import {
	QuadtreeNode,
	getEdgeStitchMask,
	querySubGridBounds,
	getRootIdFromGrid,
	getNestedHorizonRadius,
} from '../utils/terrain/quadtree'

// Adaptive low-end tuning: keeps a horizon of at least 122 km while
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
	const leafTilesRef = useRef([])
	const horizonRadiusRef = useRef(getNestedHorizonRadius(2048, MAX_HORIZON_TIERS))
	const effectiveSplitScaleRef = useRef(2.5)
	const quadtreeRoots = useRef(new Map())
	const lastUpdatePos = useRef({ x: null, y: null, z: null })
	const lastUpdateTime = useRef(0)
	const lastConfigKey = useRef(null)
	const lastLodKey = useRef(null)
	const windowRef = useRef(null)
	const pending = useRef(null)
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
			windowRef.current = pending.current = null
			lastUpdatePos.current = { x: null, y: null, z: null }
			lastConfigKey.current = configKey
		}

		const lodKey = `${effectiveTiers},${effectiveSplit},${Math.round(fovScale * 100)},${lodHysteresis},${tileResolution},${performanceDegraded ? 1 : 0}`
		const lodConfigChanged = lastLodKey.current !== lodKey
		if (lodConfigChanged) lastLodKey.current = lodKey

		const boundsUpdated = lastComputeVersion.current !== computeVersion
		if (!pending.current && !lodConfigChanged && currentTime - lastUpdateTime.current < 0.1) return

		const { x, y, z } = camera.position
		if (!pending.current && lastUpdatePos.current.x !== null && !lodConfigChanged && !boundsUpdated) {
			const dx = x - lastUpdatePos.current.x
			const dy = y - lastUpdatePos.current.y
			const dz = z - lastUpdatePos.current.z
			if (dx * dx + dz * dz < minTileSize * minTileSize && dy * dy < minTileSize * minTileSize) return
		}
		lastUpdatePos.current = { x, y, z }
		lastUpdateTime.current = currentTime
		lastComputeVersion.current = computeVersion

		const byId = rootEntriesByIdRef.current
		const stride = Math.min(DETAIL_ROOT_SIZE, rootSize / 8)
		const key = `${Math.floor(x / stride)},${Math.floor(z / stride)},${effectiveTiers}`
		if (pending.current || windowRef.current?.key !== key) {
			const waiting = pending.current?.key === key
			const roots = waiting ? pending.current.roots : clipmapRoots(x, z, rootSize, effectiveTiers)
			const current = windowRef.current?.roots
			if (current && !resident(roots, byId)) {
				if (waiting) return
				const together = transitionRoots(current, roots)
				if (together) {
					pending.current = { key, roots }
					setActiveRoots(Array.from(together.values()))
					return
				}
			}
			const changed = Boolean(pending.current) || !current || current.size !== roots.size ||
				Array.from(roots.keys()).some(k => !current.has(k))
			if (changed) {
				setActiveRoots(Array.from(roots.values()))
				const baseDepth = Math.round(Math.log2(rootSize / minTileSize))
				const trees = quadtreeRoots.current
				for (const old of trees.keys()) if (!roots.has(old)) trees.delete(old)
				for (const desc of roots.values()) {
					if (desc.tier === DETAIL_TIER_ID || trees.has(desc.key)) continue
					const half = desc.size * 0.5
					trees.set(desc.key, {
						desc,
						node: new QuadtreeNode(desc.origin[0] + half, desc.origin[1] + half, desc.size, baseDepth + desc.tier),
					})
				}
			}
			windowRef.current = { key, roots }
			pending.current = null
		}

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
			// Ground scans, stems and the viewer use the native two-metre
			// triangles here. Retain them on flat land and quiet beaches too.
			if (currentTier === 0 && qNode.getDistanceSq(camera.position, out.minY, out.maxY) < 94 * 94 &&
				_subBounds.maxH >= waterHeight - 0.001) {
				out.minAllowedSize = baseMinSize
			} else if (_subBounds.maxH < waterHeight - 0.004) {
				out.minAllowedSize = Math.max(baseMinSize, 128)
			} else if (relief < 1.1 && !_subBounds.hasTrees) {
				out.minAllowedSize = Math.max(baseMinSize, 128)
			} else if (relief < 7.0 || (performanceDegraded && relief < 20.0)) {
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
		for (let i = 0; i < allLeafRecords.length; i++) {
			const rec = allLeafRecords[i]
			rec.edgeStitchMask = getEdgeStitchMask(rec.node, allNodes, maxRootSize)
			const dx = rec.node.centerX - x
			const dz = rec.node.centerZ - z
			rec.distanceSq = dx * dx + dz * dz
		}

		// Fill depth with the nearest slopes first. Both cameras have
		// the same horizontal origin, even when reflecting in the sea.
		allLeafRecords.sort((a, b) => a.distanceSq - b.distanceSq)
		leafTilesRef.current = allLeafRecords
	})

	return { leafTilesRef, horizonRadiusRef, effectiveSplitScaleRef }
}

export default useQuadtreeLOD
