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
import Vegetation from './Vegetation'
import Grass from './Grass'
import Wildlife from './Wildlife'

// Initial instanced tile capacity — grows automatically if viewRange increases.
const INITIAL_MAX_TILES = 1024
const WATER_SEGMENTS = 16

// Scratch culling objects (zero per-frame allocations)
const _projScreenMatrix = new Matrix4()
const _frustum = new Frustum()
const _tileBox = new Box3()

// Build a shared [0, 1] × [0, 1] unit grid geometry with Y-up front-face winding.
function createUnitGridBuffers(segments) {
	const sampleCount = segments + 1
	const totalVerts = sampleCount * sampleCount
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

	const numTriangles = segments * segments * 2
	const IndexArray = totalVerts > 65535 ? Uint32Array : Uint16Array
	const indices = new IndexArray(numTriangles * 3)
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

	return {
		positionAttr: new BufferAttribute(positions, 3),
		indexAttr: new BufferAttribute(indices, 1),
	}
}

function createInstancedTerrainGeometry(segments, capacity) {
	const { positionAttr, indexAttr } = createUnitGridBuffers(segments)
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
	const { positionAttr, indexAttr } = createUnitGridBuffers(segments)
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

// Compute tight [minH, maxH] for a quadtree tile using its root's 8×8 sub-block height bounds.
function getTileHeightBounds(rootEntry, minX, minZ, tileSize) {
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
 * Terrain — GPU-driven single-draw-call instanced quadtree terrain & water.
 * - All visible terrain tiles render in 1 instanced draw call using the unified Root Atlas.
 * - All visible water tiles render in 1 instanced draw call with per-pixel atlas depth.
 * - Tight per-tile 3D AABB frustum culling runs for both the main camera and water mirror camera.
 */
const Terrain = () => {
	const terrain = useTerrainContext()
	const {
		rootEntries,
		rootEntriesByIdRef,
		heightAtlasTexture,
		normalAtlasTexture,
		detailTexture,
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

	const terrainMaterial = useTerrainMaterial(heightAtlasTexture, normalAtlasTexture, detailTexture)
	const { leafTiles, leafTilesRef } = useQuadtreeLOD(setActiveRoots)

	// Pack frustum-culled terrain instances for any camera (main camera or water reflection mirror camera)
	const cullTerrainForCamera = useCallback((activeCamera) => {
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

		const tileRectArr = terrainGeometry.attributes.aTileRect.array
		const atlasRectArr = terrainGeometry.attributes.aAtlasRect.array
		const edgeStitchArr = terrainGeometry.attributes.aEdgeStitch.array

		let count = 0
		for (let i = 0; i < tiles.length; i++) {
			const tile = tiles[i]
			const rootEntry = byId.get(tile.rootId)
			if (!rootEntry) continue

			const { node, edgeStitchInfo } = tile
			const halfSize = node.size * 0.5
			const minX = node.centerX - halfSize
			const minZ = node.centerZ - halfSize
			const { minH, maxH } = getTileHeightBounds(rootEntry, minX, minZ, node.size)

			// Small vertical pad ensures edge-stitched skirts & coarse approximations never pop at frustum edge
			_tileBox.min.set(minX, minH * terrainHeightScale - 8, minZ)
			_tileBox.max.set(minX + node.size, maxH * terrainHeightScale + 8, minZ + node.size)
			if (!_frustum.intersectsBox(_tileBox)) continue

			const slot = rootEntry.slot
			const invRoot = 1 / rootEntry.size
			const rx0 = (minX - rootEntry.origin[0]) * invRoot
			const rz0 = (minZ - rootEntry.origin[1]) * invRoot
			const rSpan = node.size * invRoot

			const off = count * 4
			tileRectArr[off] = minX
			tileRectArr[off + 1] = minZ
			tileRectArr[off + 2] = node.size
			tileRectArr[off + 3] = 0

			atlasRectArr[off] = slot.atlasUvOriginX + rx0 * slot.atlasUvSpan
			atlasRectArr[off + 1] = slot.atlasUvOriginY + rz0 * slot.atlasUvSpan
			atlasRectArr[off + 2] = rSpan * slot.atlasUvSpan
			atlasRectArr[off + 3] = 0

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
	}, [terrainGeometry, leafTilesRef, rootEntriesByIdRef])

	cullTerrainForCameraRef.current = cullTerrainForCamera

	// Cull main-camera terrain AND water instances each frame BEFORE water reflection runs.
	// Using priority 0 before useWaterMaterial's useFrame (registered after this hook) ensures
	// waterVisibleRef is up-to-date before the reflection pass decides whether to render.
	useFrame(({ camera }) => {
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
		_projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
		_frustum.setFromProjectionMatrix(_projScreenMatrix)

		const tileRectArr = waterGeometry.attributes.aTileRect.array
		const atlasRectArr = waterGeometry.attributes.aAtlasRect.array

		let waterCount = 0
		for (let i = 0; i < tiles.length; i++) {
			const tile = tiles[i]
			const rootEntry = byId.get(tile.rootId)
			// O(1) root-level skip for completely dry roots
			if (!rootEntry || rootEntry.minHeight >= waterHeight) continue

			const { node } = tile
			const halfSize = node.size * 0.5
			const minX = node.centerX - halfSize
			const minZ = node.centerZ - halfSize
			const { minH } = getTileHeightBounds(rootEntry, minX, minZ, node.size)
			if (minH >= waterHeight) continue

			_tileBox.min.set(minX, waterLevel - 6, minZ)
			_tileBox.max.set(minX + node.size, waterLevel + 6, minZ + node.size)
			if (!_frustum.intersectsBox(_tileBox)) continue

			const slot = rootEntry.slot
			const invRoot = 1 / rootEntry.size
			const rx0 = (minX - rootEntry.origin[0]) * invRoot
			const rz0 = (minZ - rootEntry.origin[1]) * invRoot
			const rSpan = node.size * invRoot

			const off = waterCount * 4
			tileRectArr[off] = minX
			tileRectArr[off + 1] = minZ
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

	const readyLeafTiles = useMemo(
		() => leafTiles.filter(({ rootKey }) => rootEntries.has(rootKey)),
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
