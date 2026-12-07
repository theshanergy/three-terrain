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
import { MAX_HORIZON_TIERS, DETAIL_TIER_ID, DETAIL_ROOT_SIZE } from '../config/renderer'
import { getRootIdFromGrid, querySubGridBounds } from '../utils/terrain/quadtree'
import { setHorizonRadius } from '../utils/environment/aerialPerspective'
import Vegetation from './Vegetation'
import Grass from './Grass'
import Wildlife from './Wildlife'

const INITIAL_MAX_TILES = 1024
const WATER_SEGMENTS = 16

const _projScreenMatrix = new Matrix4()
const _frustum = new Frustum()
const _tileBox = new Box3()
const _bounds = { minH: 0, maxH: 1, hasTrees: false }

function createUnitGridBuffers(segments, withSkirts = false) {
	const sampleCount = segments + 1
	const totalVerts = sampleCount * sampleCount + (withSkirts ? sampleCount * 4 : 0)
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

	const totalTris = segments * segments * 2 + (withSkirts ? segments * 4 * 2 : 0)
	const IndexArray = totalVerts > 65535 ? Uint32Array : Uint16Array
	const indices = new IndexArray(totalTris * 3)
	let ii = 0
	for (let j = 0; j < segments; j++) {
		for (let i = 0; i < segments; i++) {
			const a = j * sampleCount + i
			const b = a + 1
			const c = a + sampleCount
			const d = c + 1
			indices[ii++] = a; indices[ii++] = c; indices[ii++] = b
			indices[ii++] = b; indices[ii++] = c; indices[ii++] = d
		}
	}

	if (withSkirts) {
		const addSkirtEdge = (topIndexFn, uFn, vFn, flip) => {
			const baseSkirt = idx
			for (let k = 0; k < sampleCount; k++) {
				positions[idx * 3] = uFn(k)
				positions[idx * 3 + 1] = -1
				positions[idx * 3 + 2] = vFn(k)
				idx++
			}
			for (let k = 0; k < segments; k++) {
				const top0 = topIndexFn(k), top1 = topIndexFn(k + 1)
				const bot0 = baseSkirt + k, bot1 = bot0 + 1
				if (flip) {
					indices[ii++] = top0; indices[ii++] = bot0; indices[ii++] = top1
					indices[ii++] = top1; indices[ii++] = bot0; indices[ii++] = bot1
				} else {
					indices[ii++] = top0; indices[ii++] = top1; indices[ii++] = bot0
					indices[ii++] = top1; indices[ii++] = bot1; indices[ii++] = bot0
				}
			}
		}
		addSkirtEdge((i) => i, (i) => i / segments, () => 0, false)
		addSkirtEdge((i) => segments * sampleCount + i, (i) => i / segments, () => 1, true)
		addSkirtEdge((j) => j * sampleCount, () => 0, (j) => j / segments, true)
		addSkirtEdge((j) => j * sampleCount + segments, () => 1, (j) => j / segments, false)
	}

	return {
		positionAttr: new BufferAttribute(positions, 3),
		indexAttr: new BufferAttribute(indices, 1),
	}
}

function allocInstanceAttrs(geo, capacity, hasEdgeStitch) {
	const tileRect = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage)
	const atlasRect = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage)
	geo.setAttribute('aTileRect', tileRect)
	geo.setAttribute('aAtlasRect', atlasRect)
	if (hasEdgeStitch) {
		geo.setAttribute('aEdgeStitch', new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage))
	}
}

function createInstancedGridGeometry(segments, capacity, withSkirts) {
	const { positionAttr, indexAttr } = createUnitGridBuffers(segments, withSkirts)
	const geo = new InstancedBufferGeometry()
	geo.setAttribute('position', positionAttr)
	geo.setIndex(indexAttr)
	allocInstanceAttrs(geo, capacity, withSkirts)
	geo.instanceCount = 0
	return geo
}

function ensureCapacity(geo, needed, hasEdgeStitch) {
	const curr = geo.attributes.aTileRect.count
	if (needed <= curr) return
	allocInstanceAttrs(geo, Math.max(needed, Math.ceil(curr * 1.5)), hasEdgeStitch)
}

function flushInstanceRange(geo, count, attrNames) {
	geo.instanceCount = count
	if (count <= 0) return
	const range = count * 4
	for (let i = 0; i < attrNames.length; i++) {
		const attr = geo.attributes[attrNames[i]]
		attr.clearUpdateRanges()
		attr.addUpdateRange(0, range)
		attr.needsUpdate = true
	}
}

const TERRAIN_ATTRS = ['aTileRect', 'aAtlasRect', 'aEdgeStitch']
const WATER_ATTRS = ['aTileRect', 'aAtlasRect']

function resolveRootEntry(byId, tile) {
	const cx = tile.node.centerX
	const cz = tile.node.centerZ
	if (tile.tier === 0 && tile.node.size <= DETAIL_ROOT_SIZE) {
		const detail = byId.get(getRootIdFromGrid(Math.floor(cx / DETAIL_ROOT_SIZE), Math.floor(cz / DETAIL_ROOT_SIZE), DETAIL_TIER_ID))
		if (detail) return detail
	}
	const direct = byId.get(tile.rootId)
	if (direct) return direct

	let parentTier = tile.tier + 1
	let parentSize = tile.rootSize * 2
	while (parentTier < MAX_HORIZON_TIERS) {
		const candidate = byId.get(getRootIdFromGrid(Math.floor(cx / parentSize), Math.floor(cz / parentSize), parentTier))
		if (candidate) return candidate
		parentTier++
		parentSize *= 2
	}
	return null
}

/**
 * Terrain — GPU-driven single-draw-call instanced multi-tier clipmap terrain & water.
 * Single unified main-camera culling loop packs both terrain and water instances with zero allocations.
 */
const Terrain = () => {
	const {
		rootEntriesRef,
		rootEntriesByIdRef,
		heightAtlasTexture,
		normalAtlasTexture,
		detailTexture,
		macroShadowTexture,
		macroShadowRect,
		computeVersion,
		setActiveRoots,
	} = useTerrainContext()

	const tileResolution = useTerrainStore((s) => s.tileResolution)

	const terrainGeometry = useMemo(() => createInstancedGridGeometry(tileResolution, INITIAL_MAX_TILES, true), [tileResolution])
	const waterGeometry = useMemo(() => createInstancedGridGeometry(WATER_SEGMENTS, INITIAL_MAX_TILES, false), [])

	useEffect(() => () => terrainGeometry.dispose(), [terrainGeometry])
	useEffect(() => () => waterGeometry.dispose(), [waterGeometry])

	const waterMeshRef = useRef(null)
	const waterVisibleRef = useRef(false)
	const cullTerrainForCameraRef = useRef(null)
	const waterMaterialRef = useRef(null)

	const terrainMaterial = useTerrainMaterial(
		heightAtlasTexture,
		normalAtlasTexture,
		detailTexture,
		macroShadowTexture,
		macroShadowRect,
	)
	const { leafTiles, leafTilesRef, horizonRadiusRef, effectiveSplitScaleRef } = useQuadtreeLOD(
		setActiveRoots,
		rootEntriesByIdRef,
		computeVersion,
	)

	// Pack frustum-culled terrain (and optionally water) instances for any camera with zero allocations.
	const cullInstances = useCallback(
		(activeCamera, maxDist = Infinity, includeWater = false) => {
			const tiles = leafTilesRef.current
			const byId = rootEntriesByIdRef.current
			if (!tiles || tiles.length === 0 || byId.size === 0) {
				terrainGeometry.instanceCount = 0
				if (includeWater) {
					waterGeometry.instanceCount = 0
					waterVisibleRef.current = false
				}
				return
			}

			ensureCapacity(terrainGeometry, tiles.length, true)
			const { waterHeight, terrainHeightScale } = useTerrainStore.getState()
			const checkWater = includeWater && waterHeight > 0
			if (checkWater) ensureCapacity(waterGeometry, tiles.length, false)

			_projScreenMatrix.multiplyMatrices(activeCamera.projectionMatrix, activeCamera.matrixWorldInverse)
			_frustum.setFromProjectionMatrix(_projScreenMatrix)

			const hasMaxDist = Number.isFinite(maxDist)
			const maxDistSq = maxDist * maxDist
			const camX = activeCamera.position.x
			const camZ = activeCamera.position.z
			const splitScale = effectiveSplitScaleRef.current
			const waterLevel = waterHeight * terrainHeightScale

			if (terrainMaterial) terrainMaterial.uniforms.uCamPos.value.copy(activeCamera.position)
			if (checkWater && waterMaterialRef.current) waterMaterialRef.current.uniforms.uCamPos.value.copy(activeCamera.position)

			const tTileArr = terrainGeometry.attributes.aTileRect.array
			const tAtlasArr = terrainGeometry.attributes.aAtlasRect.array
			const tEdgeArr = terrainGeometry.attributes.aEdgeStitch.array
			const wTileArr = checkWater ? waterGeometry.attributes.aTileRect.array : null
			const wAtlasArr = checkWater ? waterGeometry.attributes.aAtlasRect.array : null

			let tCount = 0
			let wCount = 0

			for (let i = 0; i < tiles.length; i++) {
				const tile = tiles[i]
				const rootEntry = resolveRootEntry(byId, tile)
				if (!rootEntry) continue

				const { node, edgeStitchMask } = tile
				const halfSize = node.size * 0.5
				if (hasMaxDist) {
					const dx = Math.abs(node.centerX - camX) - halfSize
					const dz = Math.abs(node.centerZ - camZ) - halfSize
					const cx = dx > 0 ? dx : 0
					const cz = dz > 0 ? dz : 0
					if (cx * cx + cz * cz > maxDistSq) continue
				}

				const minX = node.centerX - halfSize
				const minZ = node.centerZ - halfSize
				querySubGridBounds(rootEntry, minX, minZ, node.size, SUB_GRID_SIZE, _bounds)

				const slot = rootEntry.slot
				const invRoot = 1 / rootEntry.size
				const rx0 = (minX - rootEntry.origin[0]) * invRoot
				const rz0 = (minZ - rootEntry.origin[1]) * invRoot
				const rSpan = node.size * invRoot
				const atlasU = slot.atlasUvOriginX + rx0 * slot.atlasUvSpan
				const atlasV = slot.atlasUvOriginY + rz0 * slot.atlasUvSpan
				const atlasSpan = rSpan * slot.atlasUvSpan

				const skirtPad = Math.min(420, Math.max(8, node.size * 0.04))
				_tileBox.min.set(minX, _bounds.minH * terrainHeightScale - skirtPad, minZ)
				_tileBox.max.set(minX + node.size, _bounds.maxH * terrainHeightScale + 12, minZ + node.size)
				if (_frustum.intersectsBox(_tileBox)) {
					let morphStart = 0
					let morphInvSpan = 0
					if (node.size < tile.rootSize) {
						const parentSplitDist = node.size * 2 * splitScale
						morphStart = parentSplitDist * 0.62
						const morphSpan = parentSplitDist * 0.34
						morphInvSpan = morphSpan > 1e-3 ? 1 / morphSpan : 0
					}

					const off = tCount * 4
					tTileArr[off] = minX - camX
					tTileArr[off + 1] = minZ - camZ
					tTileArr[off + 2] = node.size
					tTileArr[off + 3] = morphStart

					tAtlasArr[off] = atlasU
					tAtlasArr[off + 1] = atlasV
					tAtlasArr[off + 2] = atlasSpan
					tAtlasArr[off + 3] = morphInvSpan

					tEdgeArr[off] = edgeStitchMask & 0xff
					tEdgeArr[off + 1] = (edgeStitchMask >> 8) & 0xff
					tEdgeArr[off + 2] = (edgeStitchMask >> 16) & 0xff
					tEdgeArr[off + 3] = (edgeStitchMask >> 24) & 0xff
					tCount++
				}

				if (checkWater && (!rootEntry.hasReadback || _bounds.minH < waterHeight)) {
					_tileBox.min.set(minX, waterLevel - 6, minZ)
					_tileBox.max.set(minX + node.size, waterLevel + 6, minZ + node.size)
					if (_frustum.intersectsBox(_tileBox)) {
						const off = wCount * 4
						wTileArr[off] = minX - camX
						wTileArr[off + 1] = minZ - camZ
						wTileArr[off + 2] = node.size
						wTileArr[off + 3] = 0
						wAtlasArr[off] = atlasU
						wAtlasArr[off + 1] = atlasV
						wAtlasArr[off + 2] = atlasSpan
						wAtlasArr[off + 3] = 0
						wCount++
					}
				}
			}

			flushInstanceRange(terrainGeometry, tCount, TERRAIN_ATTRS)
			if (includeWater) {
				flushInstanceRange(waterGeometry, wCount, WATER_ATTRS)
				waterVisibleRef.current = wCount > 0
			}
		},
		[terrainGeometry, waterGeometry, terrainMaterial, leafTilesRef, rootEntriesByIdRef, effectiveSplitScaleRef],
	)

	cullTerrainForCameraRef.current = (cam, maxDist) => cullInstances(cam, maxDist, false)

	useFrame(({ camera }) => {
		setHorizonRadius(horizonRadiusRef.current)
		cullInstances(camera, Infinity, true)
	})

	const waterMaterial = useWaterMaterial(heightAtlasTexture, {
		waterVisibleRef,
		waterMeshRef,
		cullTerrainForCameraRef,
	})
	waterMaterialRef.current = waterMaterial

	const readyLeafTiles = useMemo(
		() =>
			leafTiles.filter(({ rootKey, tier }) => {
				if (tier !== 0) return false
				const entry = rootEntriesRef.current.get(rootKey)
				return Boolean(entry && entry.hasReadback)
			}),
		[leafTiles, computeVersion, rootEntriesRef],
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
