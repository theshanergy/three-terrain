import { useMemo, useRef, useEffect, useCallback } from 'react'
import { useFrame } from '@react-three/fiber'
import {
	InstancedBufferGeometry,
	InstancedBufferAttribute,
	BufferAttribute,
	DynamicDrawUsage,
	Frustum,
	Matrix4,
	Box3,
} from 'three'

import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import useQuadtreeLOD from '../hooks/useQuadtreeLOD'
import useTerrainMaterial from '../hooks/useTerrainMaterial'
import useWaterMaterial from '../hooks/useWaterMaterial'
import { SUB_GRID_SIZE } from '../hooks/useRootTerrainCache'
import {
	MAX_HORIZON_TIERS,
	DETAIL_TIER_ID,
	DETAIL_ROOT_SIZE,
} from '../config/renderer'
import { getRootIdFromGrid } from '../utils/terrain/quadtree'
import { setHorizonRadius } from '../utils/environment/aerialPerspective'
import Vegetation from './Vegetation'
import Grass from './Grass'
import Wildlife from './Wildlife'

// Initial instanced tile capacity — grows automatically if needed.
const INITIAL_MAX_TILES = 1024
const WATER_SEGMENTS = 16

// Scratch culling objects (zero per-frame allocations)
const _projScreenMatrix = new Matrix4()
const _frustum = new Frustum()
const _tileBox = new Box3()

// Build a shared [0, 1] × [0, 1] unit grid geometry with Y-up front-face winding.
// When `withSkirts` is true, appends a 1-vertex outward-facing downward skirt around
// all four edges (marked via position.y = -1) so multi-tier clipmap seams never crack.
function createUnitGridBuffers(segments, withSkirts = false) {
	const sampleCount = segments + 1
	const gridVerts = sampleCount * sampleCount
	const skirtVerts = withSkirts ? sampleCount * 4 : 0
	const totalVerts = gridVerts + skirtVerts
	const positions = new Float32Array(totalVerts * 3)

	let idx = 0
	for (let j = 0; j < sampleCount; j++) {
		const v = j / segments
		for (let i = 0; i < sampleCount; i++) {
			positions[idx * 3] = i / segments
			positions[idx * 3 + 1] = 0
			positions[idx * 3 + 2] = v
			idx++
		}
	}

	const gridTris = segments * segments * 2
	const skirtTris = withSkirts ? segments * 4 * 2 : 0
	const IndexArray = totalVerts > 65535 ? Uint32Array : Uint16Array
	const indices = new IndexArray((gridTris + skirtTris) * 3)
	let ii = 0
	for (let j = 0; j < segments; j++) {
		for (let i = 0; i < segments; i++) {
			const a = j * sampleCount + i
			const b = a + 1
			const c = a + sampleCount
			const d = c + 1
			indices[ii++] = a
			indices[ii++] = c
			indices[ii++] = b
			indices[ii++] = b
			indices[ii++] = c
			indices[ii++] = d
		}
	}

	if (withSkirts) {
		// Helper to emit a skirt strip along one edge with outward CCW winding
		const addSkirtEdge = (topIndexFn, uFn, vFn, flipWinding) => {
			const baseSkirt = idx
			for (let k = 0; k < sampleCount; k++) {
				positions[idx * 3] = uFn(k)
				positions[idx * 3 + 1] = -1
				positions[idx * 3 + 2] = vFn(k)
				idx++
			}
			for (let k = 0; k < segments; k++) {
				const top0 = topIndexFn(k)
				const top1 = topIndexFn(k + 1)
				const bot0 = baseSkirt + k
				const bot1 = baseSkirt + k + 1
				if (flipWinding) {
					indices[ii++] = top0
					indices[ii++] = bot0
					indices[ii++] = top1
					indices[ii++] = top1
					indices[ii++] = bot0
					indices[ii++] = bot1
				} else {
					indices[ii++] = top0
					indices[ii++] = top1
					indices[ii++] = bot0
					indices[ii++] = top1
					indices[ii++] = bot1
					indices[ii++] = bot0
				}
			}
		}

		// South edge (j = 0, v = 0, outward -Z): (top0, top1, bot0)
		addSkirtEdge((i) => i, (i) => i / segments, () => 0, false)
		// North edge (j = segments, v = 1, outward +Z): (top0, bot0, top1)
		addSkirtEdge((i) => segments * sampleCount + i, (i) => i / segments, () => 1, true)
		// West edge (i = 0, u = 0, outward -X): (top0, bot0, top1)
		addSkirtEdge((j) => j * sampleCount, () => 0, (j) => j / segments, true)
		// East edge (i = segments, u = 1, outward +X): (top0, top1, bot0)
		addSkirtEdge((j) => j * sampleCount + segments, () => 1, (j) => j / segments, false)
	}

	return {
		positionAttr: new BufferAttribute(positions, 3),
		indexAttr: new BufferAttribute(indices, 1),
	}
}

function createInstancedTerrainGeometry(segments, capacity) {
	const { positionAttr, indexAttr } = createUnitGridBuffers(segments, true)
	const geo = new InstancedBufferGeometry()
	geo.setAttribute('position', positionAttr)
	geo.setIndex(indexAttr)

	const tileRectAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
	const atlasRectAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
	const edgeStitchAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
	tileRectAttr.setUsage(DynamicDrawUsage)
	atlasRectAttr.setUsage(DynamicDrawUsage)
	edgeStitchAttr.setUsage(DynamicDrawUsage)

	geo.setAttribute('aTileRect', tileRectAttr)
	geo.setAttribute('aAtlasRect', atlasRectAttr)
	geo.setAttribute('aEdgeStitch', edgeStitchAttr)
	geo.instanceCount = 0
	return geo
}

function createInstancedWaterGeometry(segments, capacity) {
	const { positionAttr, indexAttr } = createUnitGridBuffers(segments, false)
	const geo = new InstancedBufferGeometry()
	geo.setAttribute('position', positionAttr)
	geo.setIndex(indexAttr)

	const tileRectAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
	const atlasRectAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
	tileRectAttr.setUsage(DynamicDrawUsage)
	atlasRectAttr.setUsage(DynamicDrawUsage)

	geo.setAttribute('aTileRect', tileRectAttr)
	geo.setAttribute('aAtlasRect', atlasRectAttr)
	geo.instanceCount = 0
	return geo
}

function ensureCapacity(geo, needed, hasEdgeStitch) {
	const curr = geo.attributes.aTileRect.count
	if (needed <= curr) return
	const nextCap = Math.max(needed, Math.ceil(curr * 1.5))

	const tileRect = new InstancedBufferAttribute(new Float32Array(nextCap * 4), 4)
	const atlasRect = new InstancedBufferAttribute(new Float32Array(nextCap * 4), 4)
	tileRect.setUsage(DynamicDrawUsage)
	atlasRect.setUsage(DynamicDrawUsage)
	geo.setAttribute('aTileRect', tileRect)
	geo.setAttribute('aAtlasRect', atlasRect)

	if (hasEdgeStitch) {
		const edgeStitch = new InstancedBufferAttribute(new Float32Array(nextCap * 4), 4)
		edgeStitch.setUsage(DynamicDrawUsage)
		geo.setAttribute('aEdgeStitch', edgeStitch)
	}
}

// Resolve a tile's owning root entry:
// - For Tier-0 tiles <= 512m, prefer the high-resolution 512m Detail Tier (4.1m/texel) if loaded.
// - Otherwise use the tile's direct root, falling back to any coarser ancestor tier still warm
//   in the LRU atlas cache so tier shifts during fast flight never show holes.
function resolveRootEntry(byId, tile) {
	const cx = tile.node.centerX
	const cz = tile.node.centerZ

	if (tile.tier === 0 && tile.node.size <= DETAIL_ROOT_SIZE) {
		const dgx = Math.floor(cx / DETAIL_ROOT_SIZE)
		const dgz = Math.floor(cz / DETAIL_ROOT_SIZE)
		const detail = byId.get(getRootIdFromGrid(dgx, dgz, DETAIL_TIER_ID))
		if (detail) return detail
	}

	const direct = byId.get(tile.rootId)
	if (direct) return direct

	let parentTier = tile.tier + 1
	let parentSize = tile.rootSize * 2
	while (parentTier < MAX_HORIZON_TIERS) {
		const pgx = Math.floor(cx / parentSize)
		const pgz = Math.floor(cz / parentSize)
		const candidate = byId.get(getRootIdFromGrid(pgx, pgz, parentTier))
		if (candidate) return candidate
		parentTier++
		parentSize *= 2
	}
	return null
}

// Compute tight [minH, maxH] for a quadtree tile using its root's 8×8 sub-block height bounds.
function getTileHeightBounds(rootEntry, minX, minZ, tileSize) {
	if (!rootEntry.hasReadback) {
		return { minH: rootEntry.minHeight, maxH: rootEntry.maxHeight }
	}
	const blockWorld = rootEntry.size / SUB_GRID_SIZE
	const bx0 = Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((minX - rootEntry.origin[0]) / blockWorld)))
	const bz0 = Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((minZ - rootEntry.origin[1]) / blockWorld)))
	const bx1 = Math.max(bx0, Math.min(SUB_GRID_SIZE - 1, Math.floor((minX + tileSize - 0.001 - rootEntry.origin[0]) / blockWorld)))
	const bz1 = Math.max(bz0, Math.min(SUB_GRID_SIZE - 1, Math.floor((minZ + tileSize - 0.001 - rootEntry.origin[1]) / blockWorld)))

	const minGrid = rootEntry.minHeightGrid
	const maxGrid = rootEntry.maxHeightGrid
	let minH = Infinity
	let maxH = -Infinity
	for (let bz = bz0; bz <= bz1; bz++) {
		const row = bz * SUB_GRID_SIZE
		for (let bx = bx0; bx <= bx1; bx++) {
			const idx = row + bx
			if (minGrid[idx] < minH) minH = minGrid[idx]
			if (maxGrid[idx] > maxH) maxH = maxGrid[idx]
		}
	}
	if (!Number.isFinite(minH)) {
		return { minH: rootEntry.minHeight, maxH: rootEntry.maxHeight }
	}
	return { minH, maxH }
}

/**
 * Terrain — GPU-driven single-draw-call instanced multi-tier clipmap terrain & water.
 * - All visible terrain tiles across all horizon tiers render in 1 instanced draw call.
 * - All visible water tiles render in 1 instanced draw call with per-pixel atlas depth.
 * - Tight per-tile 3D AABB frustum culling runs for both the main camera and distance-capped water mirror camera.
 */
const Terrain = () => {
	const terrain = useTerrainContext()
	const {
		rootEntries,
		rootEntriesByIdRef,
		heightAtlasTexture,
		normalAtlasTexture,
		detailTexture,
		macroShadowTexture,
		macroShadowRect,
		computeVersion,
		setActiveRoots,
	} = terrain

	const tileResolution = useTerrainStore((s) => s.tileResolution)

	const terrainGeometry = useMemo(
		() => createInstancedTerrainGeometry(tileResolution, INITIAL_MAX_TILES),
		[tileResolution]
	)
	const waterGeometry = useMemo(
		() => createInstancedWaterGeometry(WATER_SEGMENTS, INITIAL_MAX_TILES),
		[]
	)

	useEffect(() => () => terrainGeometry.dispose(), [terrainGeometry])
	useEffect(() => () => waterGeometry.dispose(), [waterGeometry])

	const waterMeshRef = useRef(null)
	const waterVisibleRef = useRef(false)
	const cullTerrainForCameraRef = useRef(null)

	const terrainMaterial = useTerrainMaterial(
		heightAtlasTexture,
		normalAtlasTexture,
		detailTexture,
		macroShadowTexture,
		macroShadowRect
	)
	const { leafTiles, leafTilesRef, horizonRadiusRef, effectiveSplitScaleRef } = useQuadtreeLOD(
		setActiveRoots,
		rootEntriesByIdRef,
		computeVersion
	)

	// Pack frustum-culled terrain instances for any camera (main camera or water reflection mirror camera).
	// Computes camera-relative (RTE) tile origins in float64 + exact CDLOD morph bands per instance.
	// Optional `maxDist` skips distant horizon tiles during secondary passes (planar water reflection).
	const cullTerrainForCamera = useCallback((activeCamera, maxDist = Infinity) => {
		const tiles = leafTilesRef.current
		const byId = rootEntriesByIdRef.current
		if (!tiles || tiles.length === 0 || byId.size === 0) {
			terrainGeometry.instanceCount = 0
			return
		}

		ensureCapacity(terrainGeometry, tiles.length, true)

		const { terrainHeightScale } = useTerrainStore.getState()
		_projScreenMatrix.multiplyMatrices(activeCamera.projectionMatrix, activeCamera.matrixWorldInverse)
		_frustum.setFromProjectionMatrix(_projScreenMatrix)

		const hasMaxDist = Number.isFinite(maxDist)
		const camX = activeCamera.position.x
		const camZ = activeCamera.position.z
		const splitScale = effectiveSplitScaleRef.current

		if (terrainMaterial) {
			terrainMaterial.uniforms.uCamPos.value.copy(activeCamera.position)
		}

		const tileRectArr = terrainGeometry.attributes.aTileRect.array
		const atlasRectArr = terrainGeometry.attributes.aAtlasRect.array
		const edgeStitchArr = terrainGeometry.attributes.aEdgeStitch.array

		let count = 0
		for (let i = 0; i < tiles.length; i++) {
			const tile = tiles[i]
			const rootEntry = resolveRootEntry(byId, tile)
			if (!rootEntry) continue

			const { node, edgeStitchInfo } = tile
			const halfSize = node.size * 0.5
			if (hasMaxDist) {
				const dx = Math.abs(node.centerX - camX) - halfSize
				const dz = Math.abs(node.centerZ - camZ) - halfSize
				const cx = dx > 0 ? dx : 0
				const cz = dz > 0 ? dz : 0
				if (cx * cx + cz * cz > maxDist * maxDist) continue
			}

			const minX = node.centerX - halfSize
			const minZ = node.centerZ - halfSize
			const { minH, maxH } = getTileHeightBounds(rootEntry, minX, minZ, node.size)

			// Pad vertically to encompass downward skirts & coarse approximations at frustum edges
			const skirtPad = Math.min(420, Math.max(8, node.size * 0.04))
			_tileBox.min.set(minX, minH * terrainHeightScale - skirtPad, minZ)
			_tileBox.max.set(minX + node.size, maxH * terrainHeightScale + 12, minZ + node.size)
			if (!_frustum.intersectsBox(_tileBox)) continue

			const slot = rootEntry.slot
			const invRoot = 1 / rootEntry.size
			const rx0 = (minX - rootEntry.origin[0]) * invRoot
			const rz0 = (minZ - rootEntry.origin[1]) * invRoot
			const rSpan = node.size * invRoot

			// CDLOD continuous vertex morph range matching the parent node's 3D AABB split distance.
			// Unsubdivided tier roots (node.size >= tile.rootSize) keep morphInvSpan = 0 (no morph).
			let morphStart = 0
			let morphInvSpan = 0
			if (node.size < tile.rootSize) {
				const parentSplitDist = node.size * 2 * splitScale
				morphStart = parentSplitDist * 0.62
				const morphSpan = parentSplitDist * 0.34
				morphInvSpan = morphSpan > 1e-3 ? 1 / morphSpan : 0
			}

			const off = count * 4
			tileRectArr[off] = minX - camX
			tileRectArr[off + 1] = minZ - camZ
			tileRectArr[off + 2] = node.size
			tileRectArr[off + 3] = morphStart

			atlasRectArr[off] = slot.atlasUvOriginX + rx0 * slot.atlasUvSpan
			atlasRectArr[off + 1] = slot.atlasUvOriginY + rz0 * slot.atlasUvSpan
			atlasRectArr[off + 2] = rSpan * slot.atlasUvSpan
			atlasRectArr[off + 3] = morphInvSpan

			edgeStitchArr[off] = edgeStitchInfo.northRatio
			edgeStitchArr[off + 1] = edgeStitchInfo.southRatio
			edgeStitchArr[off + 2] = edgeStitchInfo.eastRatio
			edgeStitchArr[off + 3] = edgeStitchInfo.westRatio

			count++
		}

		terrainGeometry.instanceCount = count
		if (count > 0) {
			const range = count * 4
			const aTile = terrainGeometry.attributes.aTileRect
			const aAtlas = terrainGeometry.attributes.aAtlasRect
			const aEdge = terrainGeometry.attributes.aEdgeStitch
			aTile.clearUpdateRanges()
			aTile.addUpdateRange(0, range)
			aTile.needsUpdate = true
			aAtlas.clearUpdateRanges()
			aAtlas.addUpdateRange(0, range)
			aAtlas.needsUpdate = true
			aEdge.clearUpdateRanges()
			aEdge.addUpdateRange(0, range)
			aEdge.needsUpdate = true
		}
	}, [terrainGeometry, terrainMaterial, leafTilesRef, rootEntriesByIdRef, effectiveSplitScaleRef])

	cullTerrainForCameraRef.current = cullTerrainForCamera

	const waterMaterialRef = useRef(null)

	// Cull main-camera terrain AND water instances each frame BEFORE water reflection runs.
	// Using priority 0 before useWaterMaterial's useFrame (registered after this hook) ensures
	// waterVisibleRef is up-to-date before the reflection pass decides whether to render.
	useFrame(({ camera }) => {
		setHorizonRadius(horizonRadiusRef.current)
		cullTerrainForCamera(camera)

		const tiles = leafTilesRef.current
		const byId = rootEntriesByIdRef.current
		const { waterHeight, terrainHeightScale } = useTerrainStore.getState()
		if (!tiles || tiles.length === 0 || byId.size === 0 || waterHeight <= 0) {
			waterGeometry.instanceCount = 0
			waterVisibleRef.current = false
			return
		}

		ensureCapacity(waterGeometry, tiles.length, false)

		const waterLevel = waterHeight * terrainHeightScale
		const camX = camera.position.x
		const camZ = camera.position.z
		if (waterMaterialRef.current) {
			waterMaterialRef.current.uniforms.uCamPos.value.copy(camera.position)
		}
		_projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
		_frustum.setFromProjectionMatrix(_projScreenMatrix)

		const tileRectArr = waterGeometry.attributes.aTileRect.array
		const atlasRectArr = waterGeometry.attributes.aAtlasRect.array

		let waterCount = 0
		for (let i = 0; i < tiles.length; i++) {
			const tile = tiles[i]
			const rootEntry = resolveRootEntry(byId, tile)
			// O(1) root-level skip for completely dry roots (readbacks have exact minHeight)
			if (!rootEntry || (rootEntry.hasReadback && rootEntry.minHeight >= waterHeight)) continue

			const { node } = tile
			const halfSize = node.size * 0.5
			const minX = node.centerX - halfSize
			const minZ = node.centerZ - halfSize
			if (rootEntry.hasReadback) {
				const { minH } = getTileHeightBounds(rootEntry, minX, minZ, node.size)
				if (minH >= waterHeight) continue
			}

			_tileBox.min.set(minX, waterLevel - 6, minZ)
			_tileBox.max.set(minX + node.size, waterLevel + 6, minZ + node.size)
			if (!_frustum.intersectsBox(_tileBox)) continue

			const slot = rootEntry.slot
			const invRoot = 1 / rootEntry.size
			const rx0 = (minX - rootEntry.origin[0]) * invRoot
			const rz0 = (minZ - rootEntry.origin[1]) * invRoot
			const rSpan = node.size * invRoot

			const off = waterCount * 4
			tileRectArr[off] = minX - camX
			tileRectArr[off + 1] = minZ - camZ
			tileRectArr[off + 2] = node.size
			tileRectArr[off + 3] = 0

			atlasRectArr[off] = slot.atlasUvOriginX + rx0 * slot.atlasUvSpan
			atlasRectArr[off + 1] = slot.atlasUvOriginY + rz0 * slot.atlasUvSpan
			atlasRectArr[off + 2] = rSpan * slot.atlasUvSpan
			atlasRectArr[off + 3] = 0

			waterCount++
		}

		waterGeometry.instanceCount = waterCount
		waterVisibleRef.current = waterCount > 0
		if (waterCount > 0) {
			const range = waterCount * 4
			const aTile = waterGeometry.attributes.aTileRect
			const aAtlas = waterGeometry.attributes.aAtlasRect
			aTile.clearUpdateRanges()
			aTile.addUpdateRange(0, range)
			aTile.needsUpdate = true
			aAtlas.clearUpdateRanges()
			aAtlas.addUpdateRange(0, range)
			aAtlas.needsUpdate = true
		}
	})

	// Registered AFTER main culling useFrame so waterVisibleRef is always current!
	const waterMaterial = useWaterMaterial(heightAtlasTexture, {
		waterVisibleRef,
		waterMeshRef,
		cullTerrainForCameraRef,
	})
	waterMaterialRef.current = waterMaterial

	// Only Tier-0 leaves whose root has completed CPU readback are forwarded to Vegetation
	const readyLeafTiles = useMemo(
		() =>
			leafTiles.filter(({ rootKey, tier }) => {
				if (tier !== 0) return false
				const entry = rootEntries.get(rootKey)
				return Boolean(entry && entry.hasReadback)
			}),
		[leafTiles, rootEntries]
	)

	return (
		<group name='Terrain'>
			{terrainMaterial && (
				<mesh
					name='TerrainSurface'
					geometry={terrainGeometry}
					material={terrainMaterial}
					frustumCulled={false}
					receiveShadow
				/>
			)}
			{waterMaterial && (
				<mesh
					ref={waterMeshRef}
					name='WaterSurface'
					geometry={waterGeometry}
					material={waterMaterial}
					frustumCulled={false}
					renderOrder={5}
				/>
			)}
			<Vegetation leafTiles={readyLeafTiles} />
			<Grass />
			<Wildlife />
		</group>
	)
}

export default Terrain
