import { useRef, useMemo, useEffect } from 'react'
import { useFrame, useLoader } from '@react-three/fiber'
import {
	InstancedBufferGeometry,
	InstancedBufferAttribute,
	BufferAttribute,
	ShaderMaterial,
	TextureLoader,
	RepeatWrapping,
	SRGBColorSpace,
	DoubleSide,
	Vector2,
	Vector3,
	Vector4,
	Frustum,
	Matrix4,
	Box3,
} from 'three'
import { useShallow } from 'zustand/react/shallow'

import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import useCSMMaterial from '../hooks/useCSMMaterial'
import { SUB_GRID_SIZE } from '../hooks/useRootTerrainCache'
import { NO_REFLECTION_LAYER } from '../config/renderer'
import { setColorHex, computeFogDensity, assignLightUniforms } from '../utils/uniforms'
import { hexToFloat3 } from '../utils/math'
import { createSeededRandom } from '../utils/seededRandom'
import simplex from '../utils/simplex'

import atmosphereGlsl from '../shaders/atmosphere.glsl?raw'
import grassVert from '../shaders/grass/grass.vert.glsl?raw'
import grassFrag from '../shaders/grass/grass.frag.glsl?raw'

// Dual-LOD chunked grass constants (32m world-snapped cells)
const CELL_SIZE = 32
const PATCH_RADIUS = 165
const NEAR_RADIUS = 76
const MAX_NEAR_CELLS = 32
const MAX_FAR_CELLS = 64

const NEAR_SEGS = 4
const FAR_SEGS = 2
const BLADES_PER_CELL_NEAR = 5600 // ~5.5 blades/m² lush meadow up close
const BLADES_PER_CELL_FAR = 2200  // ~2.1 blades/m² at distance (wider blades keep full coverage)

const BLADE_WIDTH = 0.13
const BLADE_HEIGHT_MIN = 0.75
const BLADE_HEIGHT_MAX = 1.45

// Scratch objects for zero-allocation per-frame cell culling
const _projScreenMatrix = new Matrix4()
const _frustum = new Frustum()
const _cellBox = new Box3()

const setNoReflectionLayer = (mesh) => {
	if (mesh) mesh.layers.set(NO_REFLECTION_LAYER)
}

// Build single-sided blade geometry repeated across maxCells slots.
// Each instance encodes its cell slot index in offset.z so one instanced draw call
// renders all visible cells in this LOD ring via uCellOrigin/uCellAtlas uniforms.
function buildGrassLodGeometry(segs, bladesPerCell, maxCells, widthScale, seedSalt) {
	const vertsPerBlade = (segs + 1) * 2
	const indicesPerBlade = segs * 6
	const totalBlades = bladesPerCell * maxCells

	const indexBuf = new Uint16Array(indicesPerBlade)
	let vc = 0
	let ii = 0
	for (let s = 0; s < segs; s++) {
		indexBuf[ii++] = vc
		indexBuf[ii++] = vc + 1
		indexBuf[ii++] = vc + 2
		indexBuf[ii++] = vc + 2
		indexBuf[ii++] = vc + 1
		indexBuf[ii++] = vc + 3
		vc += 2
	}

	const vindexBuf = new Float32Array(vertsPerBlade)
	for (let i = 0; i < vertsPerBlade; i++) vindexBuf[i] = i

	// Generate one deterministic tile template and replicate across cell slots
	// (each world cell applies a deterministic dihedral symmetry in the vertex shader).
	const rand = createSeededRandom(1337 + seedSalt)
	const baseOffsets = new Float32Array(bladesPerCell * 4)
	const baseShapes = new Float32Array(bladesPerCell * 4)

	for (let i = 0; i < bladesPerCell; i++) {
		const lx = rand() * CELL_SIZE
		const lz = rand() * CELL_SIZE
		baseOffsets[i * 4 + 0] = lx
		baseOffsets[i * 4 + 1] = lz
		baseOffsets[i * 4 + 2] = 0
		baseOffsets[i * 4 + 3] = rand() * Math.PI * 2

		let noise = Math.abs(simplex(lx * 0.08, lz * 0.08))
		noise = noise * noise * 0.85
		baseShapes[i * 4 + 0] = (BLADE_WIDTH + rand() * BLADE_WIDTH * 0.45) * widthScale
		baseShapes[i * 4 + 1] = BLADE_HEIGHT_MIN + Math.pow(rand(), 2.2) * (BLADE_HEIGHT_MAX - BLADE_HEIGHT_MIN) + noise
		baseShapes[i * 4 + 2] = rand() * 0.36
		baseShapes[i * 4 + 3] = 0.08 + rand() * 0.34
	}

	const offsetBuf = new Float32Array(totalBlades * 4)
	const shapeBuf = new Float32Array(totalBlades * 4)

	for (let c = 0; c < maxCells; c++) {
		const dstStart = c * bladesPerCell * 4
		offsetBuf.set(baseOffsets, dstStart)
		shapeBuf.set(baseShapes, dstStart)
		for (let i = 0; i < bladesPerCell; i++) {
			offsetBuf[dstStart + i * 4 + 2] = c
		}
	}

	const geo = new InstancedBufferGeometry()
	geo.setAttribute('vindex', new BufferAttribute(vindexBuf, 1))
	geo.setAttribute('offset', new InstancedBufferAttribute(offsetBuf, 4))
	geo.setAttribute('shape', new InstancedBufferAttribute(shapeBuf, 4))
	geo.setIndex(new BufferAttribute(indexBuf, 1))
	geo.instanceCount = 0
	return geo
}

function createGrassMaterial(segs, maxCells, { bladeTexture, heightAtlasTexture, normalAtlasTexture, detailTexture, state }) {
	const vertSrc = grassVert
		.replace('%%BLADE_SEGS%%', segs.toFixed(1))
		.replace('%%MAX_CELLS%%', String(maxCells))
		.replace('%%CELL_SIZE%%', CELL_SIZE.toFixed(1))
		.replace('%%PATCH_RADIUS%%', PATCH_RADIUS.toFixed(1))
	const fragSrc = grassFrag.replace('%%ATMOSPHERE%%', atmosphereGlsl)

	const cellOrigins = []
	const cellAtlases = []
	for (let i = 0; i < maxCells; i++) {
		cellOrigins.push(new Vector4(0, 0, CELL_SIZE, 0))
		cellAtlases.push(new Vector4(0, 0, 0, 0))
	}

	const uniforms = {
		sunColor: { value: hexToFloat3(state.sunColor) },
		sunDirection: { value: state.sunDirection.clone() },
		skyColor: { value: hexToFloat3(state.skyColorZenith) },
		time: { value: 0.0 },
		map: { value: bladeTexture },
		uHeightmapAtlas: { value: heightAtlasTexture },
		uNormalAtlas: { value: normalAtlasTexture },
		uDetailNoise: { value: detailTexture },
		uTerrainSize: { value: state.terrainSize },
		uTerrainHeightScale: { value: state.terrainHeightScale },
		uWaterLevel: { value: state.waterHeight * state.terrainHeightScale },
		drawPos: { value: [0.0, 0.0] },
		fogColor: { value: hexToFloat3(state.skyColorHorizon) },
		fogDensity: { value: computeFogDensity(state.viewRange, state.rootSize) },
		grassFogFar: { value: PATCH_RADIUS },
		grassColor: { value: hexToFloat3(state.grassColor) },
		windIntensity: { value: state.grassWindIntensity },
		uGrassHeightRange: { value: new Vector2(0.359, 0.3615) },
		uGrassSlopeRange: { value: new Vector3(0.28, 0.06, 0.08) },
		uCellOrigin: { value: cellOrigins },
		uCellAtlas: { value: cellAtlases },
	}

	assignLightUniforms(uniforms)

	return new ShaderMaterial({
		uniforms,
		vertexShader: vertSrc,
		fragmentShader: fragSrc,
		side: DoubleSide,
		transparent: true,
		depthWrite: true,
		lights: true,
	})
}

function extractGrassLayerThresholds(layers) {
	let hFrom = 0.375, hTo = 0.415
	let sFrom = 0.28, sTo = 0.035, sNoise = 0.1
	const grassLayer = layers.find((l) => l.vegetation?.some((v) => v.type === 'grass'))
	if (grassLayer?.blend) {
		for (const cond of grassLayer.blend) {
			if (cond.input === 'height' && cond.range) {
				hFrom = cond.range[0]
				hTo = cond.range[1]
			} else if (cond.input === 'slope' && cond.range) {
				sFrom = cond.range[0]
				sTo = cond.range[1]
				sNoise = cond.noise ?? 0
			}
		}
	}
	return { hFrom, hTo, sFrom, sTo, sNoise }
}

const Grass = () => {
	const terrain = useTerrainContext()
	const { heightAtlasTexture, normalAtlasTexture, detailTexture, getEntryForWorld } = terrain

	const {
		grassColor,
		grassWindIntensity,
		grassEnabled,
		sunColor,
		sunDirection,
		skyColorZenith,
		skyColorHorizon,
		viewRange,
		rootSize,
		terrainSize,
		terrainHeightScale,
		waterHeight,
		terrainLayers,
	} = useTerrainStore(
		useShallow((s) => ({
			grassColor: s.grassColor,
			grassWindIntensity: s.grassWindIntensity,
			grassEnabled: s.vegetationEnabled && s.grassEnabled,
			sunColor: s.sunColor,
			sunDirection: s.sunDirection,
			skyColorZenith: s.skyColorZenith,
			skyColorHorizon: s.skyColorHorizon,
			viewRange: s.viewRange,
			rootSize: s.rootSize,
			terrainSize: s.terrainSize,
			terrainHeightScale: s.terrainHeightScale,
			waterHeight: s.waterHeight,
			terrainLayers: s.terrainLayers,
		}))
	)

	const bladeTexture = useLoader(TextureLoader, '/assets/images/ground/grass_blade.jpg')
	useEffect(() => {
		bladeTexture.wrapS = bladeTexture.wrapT = RepeatWrapping
		bladeTexture.colorSpace = SRGBColorSpace
		bladeTexture.needsUpdate = true
	}, [bladeTexture])

	const lods = useMemo(() => {
		if (!heightAtlasTexture || !normalAtlasTexture || !detailTexture) return null
		const state = useTerrainStore.getState()
		const nearGeo = buildGrassLodGeometry(NEAR_SEGS, BLADES_PER_CELL_NEAR, MAX_NEAR_CELLS, 1.0, 0)
		const farGeo = buildGrassLodGeometry(FAR_SEGS, BLADES_PER_CELL_FAR, MAX_FAR_CELLS, 1.45, 7919)
		const nearMat = createGrassMaterial(NEAR_SEGS, MAX_NEAR_CELLS, {
			bladeTexture,
			heightAtlasTexture,
			normalAtlasTexture,
			detailTexture,
			state,
		})
		const farMat = createGrassMaterial(FAR_SEGS, MAX_FAR_CELLS, {
			bladeTexture,
			heightAtlasTexture,
			normalAtlasTexture,
			detailTexture,
			state,
		})
		return { nearGeo, farGeo, nearMat, farMat, materials: [nearMat, farMat] }
	}, [bladeTexture, heightAtlasTexture, normalAtlasTexture, detailTexture])

	useEffect(() => {
		return () => {
			if (!lods) return
			lods.nearGeo.dispose()
			lods.farGeo.dispose()
			lods.nearMat.dispose()
			lods.farMat.dispose()
		}
	}, [lods])

	// Live uniform sync for grass color, wind, lighting, fog, and grass layer blend thresholds
	useEffect(() => {
		if (!lods) return
		const { hFrom, hTo, sFrom, sTo, sNoise } = extractGrassLayerThresholds(terrainLayers)
		const fogDensity = computeFogDensity(viewRange, rootSize)
		for (const mat of lods.materials) {
			const u = mat.uniforms
			u.windIntensity.value = grassWindIntensity
			u.uTerrainSize.value = terrainSize
			u.uTerrainHeightScale.value = terrainHeightScale
			u.uWaterLevel.value = waterHeight * terrainHeightScale
			u.sunDirection.value.copy(sunDirection)
			setColorHex(u.sunColor, sunColor)
			setColorHex(u.skyColor, skyColorZenith)
			setColorHex(u.grassColor, grassColor)
			setColorHex(u.fogColor, skyColorHorizon)
			u.fogDensity.value = fogDensity
			u.uGrassHeightRange.value.set(hFrom, hTo)
			u.uGrassSlopeRange.value.set(sFrom, sTo, sNoise)
		}
	}, [lods, grassColor, grassWindIntensity, sunColor, sunDirection, skyColorZenith, skyColorHorizon, viewRange, rootSize, terrainSize, terrainHeightScale, waterHeight, terrainLayers])

	useCSMMaterial(lods?.materials ?? null)

	// Per-frame cell frustum + biome culling (typically ~15-30 active cells; 0 cells over ocean/desert/alpine!)
	useFrame(({ camera, clock }) => {
		if (!lods || !grassEnabled) return

		const { waterHeight, terrainHeightScale: hScale } = useTerrainStore.getState()
		const camX = camera.position.x
		const camY = camera.position.y
		const camZ = camera.position.z
		const elapsed = clock.getElapsedTime()

		const nearU = lods.nearMat.uniforms
		const farU = lods.farMat.uniforms
		nearU.time.value = elapsed
		farU.time.value = elapsed
		nearU.drawPos.value[0] = camX
		nearU.drawPos.value[1] = camZ
		farU.drawPos.value[0] = camX
		farU.drawPos.value[1] = camZ

		// Skip all grass cells if camera is high in the sky beyond grass visibility range
		const groundUnderCam = terrain.sampleHeight(camX, camZ) * hScale
		if (camY - Math.max(groundUnderCam, waterHeight * hScale) > PATCH_RADIUS + 40) {
			lods.nearGeo.instanceCount = 0
			lods.farGeo.instanceCount = 0
			return
		}

		_projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
		_frustum.setFromProjectionMatrix(_projScreenMatrix)

		const centerCellX = Math.floor(camX / CELL_SIZE)
		const centerCellZ = Math.floor(camZ / CELL_SIZE)
		const cellRadius = Math.ceil(PATCH_RADIUS / CELL_SIZE)
		const maxDistSq = (PATCH_RADIUS + CELL_SIZE * 0.75) * (PATCH_RADIUS + CELL_SIZE * 0.75)
		const nearDistSq = NEAR_RADIUS * NEAR_RADIUS

		let nearCount = 0
		let farCount = 0

		for (let dz = -cellRadius; dz <= cellRadius; dz++) {
			const cz = centerCellZ + dz
			const cellMinZ = cz * CELL_SIZE
			const cellCenterZ = cellMinZ + CELL_SIZE * 0.5
			const offZ = cellCenterZ - camZ

			for (let dx = -cellRadius; dx <= cellRadius; dx++) {
				const cx = centerCellX + dx
				const cellMinX = cx * CELL_SIZE
				const cellCenterX = cellMinX + CELL_SIZE * 0.5
				const offX = cellCenterX - camX

				const distSq = offX * offX + offZ * offZ
				if (distSq > maxDistSq) continue

				// Lookup owning root entry (zero allocation MRU-cached lookup)
				const rootEntry = getEntryForWorld(cellCenterX, cellCenterZ)
				if (!rootEntry || !rootEntry.hasGrass) continue

				// Sub-block occupancy check (O(1) skip for ocean/desert/alpine 256m blocks)
				const blockWorld = rootEntry.size / SUB_GRID_SIZE
				const bx = Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((cellCenterX - rootEntry.origin[0]) / blockWorld)))
				const bz = Math.max(0, Math.min(SUB_GRID_SIZE - 1, Math.floor((cellCenterZ - rootEntry.origin[1]) / blockWorld)))
				const bIdx = bz * SUB_GRID_SIZE + bx
				if (!rootEntry.grassGrid[bIdx]) continue

				const blockMaxH = rootEntry.maxHeightGrid[bIdx]
				if (blockMaxH <= waterHeight) continue
				const blockMinH = rootEntry.minHeightGrid[bIdx]

				// Frustum test against this 32m cell's AABB
				_cellBox.min.set(cellMinX, blockMinH * hScale - 2, cellMinZ)
				_cellBox.max.set(cellMinX + CELL_SIZE, blockMaxH * hScale + 8, cellMinZ + CELL_SIZE)
				if (!_frustum.intersectsBox(_cellBox)) continue

				// Deterministic dihedral symmetry 0..7 per world cell
				const sym = (((cx * 73856093) ^ (cz * 19349663)) & 7)
				const slot = rootEntry.slot
				const invRoot = 1 / rootEntry.size
				const rx0 = (cellMinX - rootEntry.origin[0]) * invRoot
				const rz0 = (cellMinZ - rootEntry.origin[1]) * invRoot
				const rSpan = CELL_SIZE * invRoot

				const atlasU = slot.atlasUvOriginX + rx0 * slot.atlasUvSpan
				const atlasV = slot.atlasUvOriginY + rz0 * slot.atlasUvSpan
				const atlasSpan = rSpan * slot.atlasUvSpan

				if (distSq <= nearDistSq && nearCount < MAX_NEAR_CELLS) {
					nearU.uCellOrigin.value[nearCount].set(cellMinX, cellMinZ, CELL_SIZE, sym)
					nearU.uCellAtlas.value[nearCount].set(atlasU, atlasV, atlasSpan, 0)
					nearCount++
				} else if (farCount < MAX_FAR_CELLS) {
					farU.uCellOrigin.value[farCount].set(cellMinX, cellMinZ, CELL_SIZE, sym)
					farU.uCellAtlas.value[farCount].set(atlasU, atlasV, atlasSpan, 0)
					farCount++
				}
			}
		}

		lods.nearGeo.instanceCount = nearCount * BLADES_PER_CELL_NEAR
		lods.farGeo.instanceCount = farCount * BLADES_PER_CELL_FAR
	})

	if (!lods || !grassEnabled) return null

	return (
		<group name='Grass'>
			<mesh
				ref={setNoReflectionLayer}
				geometry={lods.nearGeo}
				material={lods.nearMat}
				frustumCulled={false}
				renderOrder={10}
				receiveShadow
			/>
			<mesh
				ref={setNoReflectionLayer}
				geometry={lods.farGeo}
				material={lods.farMat}
				frustumCulled={false}
				renderOrder={10}
				receiveShadow
			/>
		</group>
	)
}

export default Grass
