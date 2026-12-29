import { useMemo, useRef, useEffect, useCallback } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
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
import { disposeWithContext } from '../utils/contextRecovery'
import { prepareTiles } from '../utils/terrain/tileWindows'
import { DETAIL_BLEND_START, DETAIL_BLEND_END } from '../config/renderer'
import { reliefRange } from '../utils/terrain/quadtree'
import { setHorizonRadius } from '../utils/environment/aerialPerspective'
import GroundDetail from './GroundDetail'
import Understory from './Understory'
import Vegetation from './Vegetation'
import Grass from './Grass'
import Wildlife from './Wildlife'

const INITIAL_MAX_TILES = 1024
const WATER_SEGMENTS = 16

const _projScreenMatrix = new Matrix4()
const _frustum = new Frustum()
const _tileBox = new Box3()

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
	geo.setAttribute('aParentRect', new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage))
	geo.setAttribute('aBasin', new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage))
	if (hasEdgeStitch) {
		geo.setAttribute('aSecondBasin', new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage))
		geo.setAttribute('aLevels', new InstancedBufferAttribute(new Float32Array(capacity * 2), 2).setUsage(DynamicDrawUsage))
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
	// Release old attribute buffers and the cached instance count on resize.
	geo.dispose()
	allocInstanceAttrs(geo, Math.max(needed, Math.ceil(curr * 1.5)), hasEdgeStitch)
}

function flushInstanceRange(geo, count, attrNames) {
	geo.instanceCount = count
	if (count <= 0) return
	for (let i = 0; i < attrNames.length; i++) {
		const attr = geo.attributes[attrNames[i]]
		attr.clearUpdateRanges()
		attr.addUpdateRange(0, count * attr.itemSize)
		attr.needsUpdate = true
	}
}

const TERRAIN_ATTRS = ['aTileRect', 'aAtlasRect', 'aParentRect', 'aEdgeStitch', 'aBasin', 'aSecondBasin', 'aLevels']
const WATER_ATTRS = ['aTileRect', 'aAtlasRect', 'aParentRect', 'aBasin']

function basinBounds(array, offset, b) {
	array[offset] = b.minX
	array[offset + 1] = b.minZ
	array[offset + 2] = b.maxX
	array[offset + 3] = b.maxZ
}

/**
 * Terrain — GPU-driven single-draw-call instanced multi-tier clipmap terrain & water.
 * Single unified main-camera culling loop packs both terrain and water instances with zero allocations.
 */
const Terrain = () => {
	const {
		rootEntriesByIdRef,
		atlasRevisionRef,
		heightAtlasTexture,
		normalAtlasTexture,
		detailTexture,
		macroShadowTexture,
		macroHeightTexture,
		macroShadowRect,
		computeVersion,
		setActiveRoots,
	} = useTerrainContext()

	const tileResolution = useTerrainStore((s) => s.tileResolution)

	const terrainGeometry = useMemo(() => createInstancedGridGeometry(tileResolution, INITIAL_MAX_TILES, true), [tileResolution])
	const mirrorGeometry = useMemo(() => createInstancedGridGeometry(tileResolution, INITIAL_MAX_TILES, true), [tileResolution])
	const waterGeometry = useMemo(() => createInstancedGridGeometry(WATER_SEGMENTS, INITIAL_MAX_TILES, false), [])

	useEffect(() => () => terrainGeometry.dispose(), [terrainGeometry])
	// Between reflection draws the mirror grid is detached from the main scene.
	const gl = useThree(state => state.gl)
	useEffect(() => disposeWithContext(gl, mirrorGeometry), [gl, mirrorGeometry])
	useEffect(() => () => waterGeometry.dispose(), [waterGeometry])

	const terrainMeshRef = useRef(null)
	const prepared = useRef({ tiles: null, revision: -1, viewerY: 0 })
	const waterMeshRef = useRef(null)
	const nearestWaterRef = useRef({ distance: Infinity, level: 0 })
	const cullTerrainForCameraRef = useRef(null)
	const waterMaterialRef = useRef(null)

	const terrainMaterial = useTerrainMaterial(
		heightAtlasTexture,
		normalAtlasTexture,
		detailTexture,
		macroShadowTexture,
		macroShadowRect,
	)
	const { leafTilesRef, horizonRadiusRef, effectiveSplitScaleRef } = useQuadtreeLOD(
		setActiveRoots,
		rootEntriesByIdRef,
		computeVersion,
	)

	// Pack frustum-culled terrain (and optionally water) instances for any camera with zero allocations.
	const cullInstances = useCallback(
		(activeCamera, maxDist = Infinity, includeWater = false) => {
			const geometry = includeWater ? terrainGeometry : mirrorGeometry
			const tiles = leafTilesRef.current
			const byId = rootEntriesByIdRef.current
			if (!tiles || tiles.length === 0 || byId.size === 0) {
				geometry.instanceCount = 0
				if (includeWater) {
					waterGeometry.instanceCount = 0
					nearestWaterRef.current.distance = Infinity
				}
				return
			}

			ensureCapacity(geometry, tiles.length, true)
			if (prepared.current.tiles !== tiles || prepared.current.revision !== atlasRevisionRef.current) {
				prepareTiles(tiles, byId)
				prepared.current.tiles = tiles
				prepared.current.revision = atlasRevisionRef.current
			}
			const { waterHeight, terrainHeightScale } = useTerrainStore.getState()
			const checkWater = includeWater && waterHeight > 0
			// At most two separate basins and the ocean can meet in a tile.
			if (checkWater) ensureCapacity(waterGeometry, 3 * tiles.length, false)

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

			const tTileArr = geometry.attributes.aTileRect.array
			const tAtlasArr = geometry.attributes.aAtlasRect.array
			const tParentArr = geometry.attributes.aParentRect.array
			const tEdgeArr = geometry.attributes.aEdgeStitch.array
			const tLevels = geometry.attributes.aLevels.array
			const tBasin = geometry.attributes.aBasin.array
			const tSecondBasin = geometry.attributes.aSecondBasin.array
			const wTileArr = checkWater ? waterGeometry.attributes.aTileRect.array : null
			const wAtlasArr = checkWater ? waterGeometry.attributes.aAtlasRect.array : null
			const wParentArr = checkWater ? waterGeometry.attributes.aParentRect.array : null
			const wBasin = checkWater ? waterGeometry.attributes.aBasin.array : null
			// Use the same detail blend in the reflected and primary views.
			if (includeWater) prepared.current.viewerY = activeCamera.position.y
			const viewerY = prepared.current.viewerY

			let tCount = 0
			let wCount = 0
			let nearestWaterSq = Infinity
			let bestScore = Infinity
			let bestPlane = waterLevel
			const lastPlane = nearestWaterRef.current.level

			for (let i = 0; i < tiles.length; i++) {
				const tile = tiles[i]
				if (!tile.ready) continue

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
				const { lake, secondLake } = tile
				let { minH, maxH, atlasU, atlasV, atlasSpan } = tile
				let parentSpan = 0
				if (tile.parentSpan) {
					const dx = Math.abs(node.centerX - camX)
					const dz = Math.abs(node.centerZ - camZ)
					const nearX = Math.max(0, dx - halfSize)
					const nearZ = Math.max(0, dz - halfSize)
					const farX = dx + halfSize
					const farZ = dz + halfSize
					const y0 = Math.max(waterLevel, minH * terrainHeightScale) - viewerY
					const y1 = Math.max(waterLevel, maxH * terrainHeightScale) - viewerY
					const nearY = Math.max(0, y0, -y1)
					const farY = Math.max(-y0, y1)
					// Only tiles intersecting the transition need two atlas reads.
					if (nearX * nearX + nearZ * nearZ + nearY * nearY >= DETAIL_BLEND_END ** 2) {
						atlasU = tile.parentU
						atlasV = tile.parentV
						atlasSpan = tile.parentSpan
						minH = tile.parentMin
						maxH = tile.parentMax
					} else if (farX * farX + farZ * farZ + farY * farY > DETAIL_BLEND_START ** 2) {
						parentSpan = tile.parentSpan
						minH = Math.min(minH, tile.parentMin)
						maxH = Math.max(maxH, tile.parentMax)
					}
				}
				const skirtPad = Math.min(420, Math.max(8, node.size * 0.04))
				_tileBox.min.set(minX, minH * terrainHeightScale - skirtPad, minZ)
				_tileBox.max.set(minX + node.size, maxH * terrainHeightScale + 12, minZ + node.size)
				if (_frustum.intersectsBox(_tileBox)) {
					let morphStart = 0
					let morphInvSpan = 0
					if (node.size < tile.rootSize) {
						const parentSplitDist = reliefRange(node.size * 2, splitScale)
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
					tParentArr[off] = tile.parentU
					tParentArr[off + 1] = tile.parentV
					tParentArr[off + 2] = parentSpan
					tParentArr[off + 3] = viewerY

					tEdgeArr[off] = edgeStitchMask & 0xff
					tEdgeArr[off + 1] = (edgeStitchMask >> 8) & 0xff
					tEdgeArr[off + 2] = (edgeStitchMask >> 16) & 0xff
					tEdgeArr[off + 3] = (edgeStitchMask >> 24) & 0xff
					tLevels[tCount * 2] = lake ? lake.level * terrainHeightScale : 0
					tLevels[tCount * 2 + 1] = secondLake ? secondLake.level * terrainHeightScale : 0
					if (lake) basinBounds(tBasin, off, lake)
					if (secondLake) basinBounds(tSecondBasin, off, secondLake)
					tCount++
				}

				if (!checkWater) continue
				const bodies = secondLake ? 3 : lake ? 2 : 1
				for (let j = 0; j < bodies; ++j) {
					const basin = j === 0 ? null : j === 1 ? lake : secondLake
					if (minH >= (basin ? basin.level : waterHeight)) continue
					const level = basin ? basin.level * terrainHeightScale : waterLevel
					const x0 = basin ? Math.max(basin.minX, minX) : minX
					const z0 = basin ? Math.max(basin.minZ, minZ) : minZ
					const x1 = basin ? Math.min(basin.maxX, minX + node.size) : minX + node.size
					const z1 = basin ? Math.min(basin.maxZ, minZ + node.size) : minZ + node.size
					_tileBox.min.set(x0, level - 6, z0)
					_tileBox.max.set(x1, level + 6, z1)
					if (_frustum.intersectsBox(_tileBox)) {
						const off = wCount * 4
						wTileArr[off] = minX - camX
						wTileArr[off + 1] = minZ - camZ
						wTileArr[off + 2] = node.size
						wTileArr[off + 3] = level
						wAtlasArr[off] = atlasU
						wAtlasArr[off + 1] = atlasV
						wAtlasArr[off + 2] = atlasSpan
						// Pale glacial flour under high headwalls, clear water in
						// smaller forest ponds. Zero denotes the open ocean.
						wAtlasArr[off + 3] = basin
							? Math.min(1, 0.07 + Math.max(0, basin.level - waterHeight + 0.54 * basin.relief - 0.094) * 8.2)
							: 0
						if (basin) basinBounds(wBasin, off, basin)
						wParentArr[off] = tile.parentU
						wParentArr[off + 1] = tile.parentV
						wParentArr[off + 2] = parentSpan
						wParentArr[off + 3] = viewerY
						// One planar mirror for the most prominent visible water.
						// Hysteresis prevents toggling between adjacent tarns.
						const dx = Math.max(0, x0 - camX, camX - x1)
						const dz = Math.max(0, z0 - camZ, camZ - z1)
						const rangeSq = dx * dx + dz * dz + (viewerY - level) ** 2
						const score = rangeSq * (lastPlane === level ? 0.74 : 1)
						if (viewerY > level && score < bestScore) {
							bestScore = score
							nearestWaterSq = rangeSq
							bestPlane = level
						}
						wCount++
					}
				}
			}

			flushInstanceRange(geometry, tCount, TERRAIN_ATTRS)
			if (includeWater) {
				flushInstanceRange(waterGeometry, wCount, WATER_ATTRS)
				nearestWaterRef.current.distance = Math.sqrt(nearestWaterSq)
				nearestWaterRef.current.level = bestPlane
			}
		},
		[terrainGeometry, mirrorGeometry, waterGeometry, terrainMaterial, leafTilesRef, rootEntriesByIdRef, atlasRevisionRef, effectiveSplitScaleRef],
	)

	// Keep the main camera's uploaded instances intact across the mirror draw.
	cullTerrainForCameraRef.current = (cam, maxDist) => {
		const mesh = terrainMeshRef.current
		if (!mesh) return
		if (maxDist !== undefined) {
			mesh.geometry = mirrorGeometry
			cullInstances(cam, maxDist, false)
		} else {
			mesh.geometry = terrainGeometry
			terrainMaterial.uniforms.uCamPos.value.copy(cam.position)
		}
	}

	useFrame(({ camera }) => {
		setHorizonRadius(horizonRadiusRef.current)
		cullInstances(camera, Infinity, true)
	})

	const waterMaterial = useWaterMaterial(heightAtlasTexture, {
		normalAtlasTexture,
		macroHeightTexture,
		macroShadowTexture,
		macroShadowRect,
		nearestWaterRef,
		waterMeshRef,
		cullTerrainForCameraRef,
	})
	waterMaterialRef.current = waterMaterial

	return (
		<group name='Terrain'>
			{terrainMaterial && (
				<mesh
					ref={terrainMeshRef}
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
			<Vegetation />
			<GroundDetail />
			<Understory />
			<Grass />
			<Wildlife />
		</group>
	)
}

export default Terrain
