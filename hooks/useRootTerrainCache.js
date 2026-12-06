import { useMemo, useEffect, useState, useCallback, useRef } from 'react'
import { useThree, useFrame } from '@react-three/fiber'
import { useShallow } from 'zustand/react/shallow'
import {
	WebGLRenderTarget,
	ShaderMaterial,
	FloatType,
	HalfFloatType,
	LinearFilter,
	RepeatWrapping,
	ClampToEdgeWrapping,
	RGBAFormat,
	Vector3,
	Vector4,
} from 'three'

import useTerrainStore from '../store/terrainStore'
import {
	DETAIL_TEXTURE_SIZE,
	ROOT_SLOT_SIZE,
	ROOT_APRON_TEXELS,
	ATLAS_GRID_SIZE,
	ATLAS_SIZE,
	ATLAS_MAX_SLOTS,
} from '../config/renderer'
import { getRootIdFromGrid, getWorldRootGridCoords } from '../utils/terrain/quadtree'
import {
	selectErosionParams,
	syncErosionUniforms,
	createQuadRenderer,
	quadVert,
	buildShader,
	samplePixelBilinear,
} from '../utils/terrain/erosionShared'
import detailFrag from '../shaders/erosion/detail.frag.glsl?raw'
import normalFrag from '../shaders/erosion/normal.frag.glsl?raw'

// Batch sizes: burst faster during initial load before core terrain is ready,
// then stream smoothly during steady flight so frames never hitch.
const ROOTS_PER_FRAME_STARTUP = 8
const ROOTS_PER_FRAME_STEADY = 4

// Each 128×128 slot reserves a 1-texel apron on each side:
// interior texels [1 .. 126] span [0 .. rootSize] across (128 - 3 = 125) intervals.
const INNER_SPANS = ROOT_SLOT_SIZE - 1 - 2 * ROOT_APRON_TEXELS // 125
const APRON_CENTER_OFFSET = ROOT_APRON_TEXELS + 0.5 // 1.5
const ATLAS_INNER_UV_SPAN = INNER_SPANS / ATLAS_SIZE // 125 / 2048

// 8×8 sub-block metadata per root (each sub-block covers rootSize / 8 = 256m)
export const SUB_GRID_SIZE = 8

function getRootSampleWindow(rootOrigin, rootSize) {
	const texelWorldSize = rootSize / INNER_SPANS
	return {
		texelWorldSize,
		sampleOrigin: [
			rootOrigin[0] - APRON_CENTER_OFFSET * texelWorldSize,
			rootOrigin[1] - APRON_CENTER_OFFSET * texelWorldSize,
		],
		sampleSize: ROOT_SLOT_SIZE * texelWorldSize,
	}
}

function getSlotAtlasMapping(slotIndex) {
	const slotX = slotIndex % ATLAS_GRID_SIZE
	const slotY = Math.floor(slotIndex / ATLAS_GRID_SIZE)
	const pixelX = slotX * ROOT_SLOT_SIZE
	const pixelY = slotY * ROOT_SLOT_SIZE
	return {
		slotIndex,
		slotX,
		slotY,
		pixelX,
		pixelY,
		atlasUvOriginX: (pixelX + APRON_CENTER_OFFSET) / ATLAS_SIZE,
		atlasUvOriginY: (pixelY + APRON_CENTER_OFFSET) / ATLAS_SIZE,
		atlasUvSpan: ATLAS_INNER_UV_SPAN,
		uvBounds: [
			(pixelX + 0.5) / ATLAS_SIZE,
			(pixelY + 0.5) / ATLAS_SIZE,
			(pixelX + ROOT_SLOT_SIZE - 0.5) / ATLAS_SIZE,
			(pixelY + ROOT_SLOT_SIZE - 0.5) / ATLAS_SIZE,
		],
	}
}

// Single-pass scan over the interior texels of a readback root to build
// tight Y bounds and 8×8 sub-block occupancy masks for frustum, water, grass, and tree culling.
function analyzeRootPixels(pixels) {
	const minHeightGrid = new Float32Array(SUB_GRID_SIZE * SUB_GRID_SIZE).fill(Infinity)
	const maxHeightGrid = new Float32Array(SUB_GRID_SIZE * SUB_GRID_SIZE).fill(-Infinity)
	const treeGrid = new Uint8Array(SUB_GRID_SIZE * SUB_GRID_SIZE)
	const grassGrid = new Uint8Array(SUB_GRID_SIZE * SUB_GRID_SIZE)

	let minHeight = Infinity
	let maxHeight = -Infinity
	let maxGrass = 0
	let maxTrees = 0

	const start = ROOT_APRON_TEXELS
	const end = ROOT_SLOT_SIZE - ROOT_APRON_TEXELS
	const invInner = SUB_GRID_SIZE / (end - start)

	for (let y = start; y < end; y++) {
		const by = Math.min(SUB_GRID_SIZE - 1, Math.floor((y - start) * invInner))
		const rowOffset = y * ROOT_SLOT_SIZE
		const blockRow = by * SUB_GRID_SIZE

		for (let x = start; x < end; x++) {
			const bx = Math.min(SUB_GRID_SIZE - 1, Math.floor((x - start) * invInner))
			const bIdx = blockRow + bx
			const pIdx = (rowOffset + x) * 4

			const h = pixels[pIdx]
			const grass = pixels[pIdx + 2]
			const trees = pixels[pIdx + 3]

			if (h < minHeight) minHeight = h
			if (h > maxHeight) maxHeight = h
			if (h < minHeightGrid[bIdx]) minHeightGrid[bIdx] = h
			if (h > maxHeightGrid[bIdx]) maxHeightGrid[bIdx] = h

			if (grass > maxGrass) maxGrass = grass
			if (grass > 0.01) grassGrid[bIdx] = 1

			if (trees > maxTrees) maxTrees = trees
			// Raw trees channel is mapped via (trees * 0.5 + 0.5); values > 0.48
			// conservatively cover any positive tree suitability even if blend threshold is lowered.
			if (trees > 0.48) treeGrid[bIdx] = 1
		}
	}

	return {
		minHeight,
		maxHeight,
		maxGrass,
		maxTrees,
		hasGrass: maxGrass > 0.01,
		hasTrees: maxTrees > 0.48,
		minHeightGrid,
		maxHeightGrid,
		treeGrid,
		grassGrid,
	}
}

function sampleRootPixels(entry, worldX, worldZ, channelIndex) {
	return samplePixelBilinear(entry.pixels, ROOT_SLOT_SIZE, entry.sampleOrigin, entry.sampleSize, worldX, worldZ, channelIndex)
}

const useRootTerrainCache = (activeRoots) => {
	const { gl, camera } = useThree()
	const params = useTerrainStore(useShallow(selectErosionParams))
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const terrainHeightScale = useTerrainStore((state) => state.terrainHeightScale)
	const rootSize = useTerrainStore((state) => state.rootSize)

	// Dual index: string key Map (for React/Terrain consumers) + integer ID Map (zero-alloc hot queries)
	const cacheRef = useRef(new Map())
	const cacheByIdRef = useRef(new Map())
	const lastSampledRef = useRef({ id: NaN, entry: null })

	const [cacheVersion, setCacheVersion] = useState(0)
	const [coreReady, setCoreReady] = useState(false)
	const coreReadyRef = useRef(false)
	const paramsVersionRef = useRef(0)
	const renderQueueRef = useRef([])
	const queueParamsRef = useRef(null)

	// Slot allocator for the 16×16 = 256 atlas slots
	const freeSlotsRef = useRef(null)
	if (!freeSlotsRef.current) {
		const slots = []
		for (let i = ATLAS_MAX_SLOTS - 1; i >= 0; i--) slots.push(i)
		freeSlotsRef.current = slots
	}
	const keyToSlotRef = useRef(new Map())
	const pendingTokensRef = useRef(new Map())
	const activeKeysRef = useRef(new Set())
	const unmountedRef = useRef(false)

	// Pooled GPU atlas render targets + compute materials (allocated ONCE)
	const infra = useMemo(() => {
		const heightAtlas = new WebGLRenderTarget(ATLAS_SIZE, ATLAS_SIZE, {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: ClampToEdgeWrapping,
			wrapT: ClampToEdgeWrapping,
			format: RGBAFormat,
			type: FloatType,
			depthBuffer: false,
			stencilBuffer: false,
		})
		heightAtlas.texture.generateMipmaps = false

		const normalAtlas = new WebGLRenderTarget(ATLAS_SIZE, ATLAS_SIZE, {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: ClampToEdgeWrapping,
			wrapT: ClampToEdgeWrapping,
			format: RGBAFormat,
			type: HalfFloatType,
			depthBuffer: false,
			stencilBuffer: false,
		})
		normalAtlas.texture.generateMipmaps = false

		const detailRt = new WebGLRenderTarget(DETAIL_TEXTURE_SIZE, DETAIL_TEXTURE_SIZE, {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: RepeatWrapping,
			wrapT: RepeatWrapping,
			format: RGBAFormat,
			type: FloatType,
			depthBuffer: false,
			stencilBuffer: false,
		})
		detailRt.texture.generateMipmaps = false

		const quad = createQuadRenderer(ROOT_SLOT_SIZE)

		const normalMaterial = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: normalFrag,
			uniforms: {
				uHeightmap: { value: heightAtlas.texture },
				uHeightScale: { value: 1.0 },
				uTexelWorldSize: { value: 16.0 },
				uAtlasSize: { value: ATLAS_SIZE },
				uSlotUvBounds: { value: new Vector4(0, 0, 1, 1) },
			},
			depthTest: false,
			depthWrite: false,
		})

		const detailMaterial = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: buildShader(detailFrag),
			uniforms: {
				iResolution: { value: new Vector3(DETAIL_TEXTURE_SIZE, DETAIL_TEXTURE_SIZE, 1) },
			},
			depthTest: false,
			depthWrite: false,
		})

		return {
			heightAtlas,
			normalAtlas,
			detailRt,
			normalMaterial,
			detailMaterial,
			...quad,
		}
	}, [])

	// Render static tiling detail noise once
	const detailRenderedRef = useRef(false)
	useEffect(() => {
		if (detailRenderedRef.current) return
		const { detailRt, detailMaterial, scene, camera: quadCam, mesh } = infra
		const prevTarget = gl.getRenderTarget()
		mesh.material = detailMaterial
		gl.setRenderTarget(detailRt)
		gl.render(scene, quadCam)
		gl.setRenderTarget(prevTarget)
		detailRenderedRef.current = true
	}, [gl, infra])

	// Cleanup GPU resources on unmount
	useEffect(() => {
		unmountedRef.current = false
		return () => {
			unmountedRef.current = true
			cacheRef.current.clear()
			cacheByIdRef.current.clear()
			keyToSlotRef.current.clear()
			infra.heightAtlas.dispose()
			infra.normalAtlas.dispose()
			infra.detailRt.dispose()
			infra.mesh.removeFromParent()
			infra.geometry.dispose()
			infra.material.dispose()
			infra.normalMaterial.dispose()
			infra.detailMaterial.dispose()
		}
	}, [infra])

	useEffect(() => {
		paramsVersionRef.current += 1
	}, [params, terrainSize])

	// Helper: bake normals for a single slot into normalAtlas
	const bakeSlotNormal = useCallback((slot, texelWorldSize, heightScale) => {
		const { normalAtlas, normalMaterial, scene, camera: quadCam, mesh } = infra
		const u = normalMaterial.uniforms
		u.uHeightScale.value = heightScale
		u.uTexelWorldSize.value = texelWorldSize
		u.uSlotUvBounds.value.set(slot.uvBounds[0], slot.uvBounds[1], slot.uvBounds[2], slot.uvBounds[3])

		normalAtlas.viewport.set(slot.pixelX, slot.pixelY, ROOT_SLOT_SIZE, ROOT_SLOT_SIZE)
		normalAtlas.scissor.set(slot.pixelX, slot.pixelY, ROOT_SLOT_SIZE, ROOT_SLOT_SIZE)
		normalAtlas.scissorTest = true

		mesh.material = normalMaterial
		gl.setRenderTarget(normalAtlas)
		gl.render(scene, quadCam)
	}, [gl, infra])

	// Re-bake only the lightweight normal atlas when terrainHeightScale changes
	const prevHeightScaleRef = useRef(terrainHeightScale)
	useEffect(() => {
		if (prevHeightScaleRef.current === terrainHeightScale) return
		prevHeightScaleRef.current = terrainHeightScale
		if (cacheRef.current.size === 0) return

		const prevAutoClear = gl.autoClear
		const prevTarget = gl.getRenderTarget()
		gl.autoClear = false

		for (const entry of cacheRef.current.values()) {
			bakeSlotNormal(entry.slot, entry.texelWorldSize, terrainHeightScale)
		}

		gl.setRenderTarget(prevTarget)
		gl.autoClear = prevAutoClear
	}, [terrainHeightScale, gl, bakeSlotNormal])

	// Evict out-of-range roots and enqueue missing/stale roots sorted nearest-first
	useEffect(() => {
		let changed = false
		const activeKeys = new Set(activeRoots.map((root) => root.key))
		activeKeysRef.current = activeKeys
		const paramsVersion = paramsVersionRef.current

		for (const [key, entry] of cacheRef.current) {
			if (!activeKeys.has(key)) {
				cacheRef.current.delete(key)
				cacheByIdRef.current.delete(entry.id)
				if (lastSampledRef.current.id === entry.id) {
					lastSampledRef.current.id = NaN
					lastSampledRef.current.entry = null
				}
				// Release slot immediately if no readback is currently in-flight for this key
				if (!pendingTokensRef.current.has(key)) {
					const slotIdx = keyToSlotRef.current.get(key)
					if (slotIdx !== undefined) {
						keyToSlotRef.current.delete(key)
						freeSlotsRef.current.push(slotIdx)
					}
				}
				changed = true
			}
		}

		const queue = []
		for (const root of activeRoots) {
			const existing = cacheRef.current.get(root.key)
			const { sampleOrigin, sampleSize, texelWorldSize } = getRootSampleWindow(root.origin, root.size)
			const needsRender =
				!existing ||
				existing.paramsVersion !== paramsVersion ||
				existing.size !== root.size ||
				existing.origin[0] !== root.origin[0] ||
				existing.origin[1] !== root.origin[1]

			if (needsRender) {
				queue.push({ root, sampleOrigin, sampleSize, texelWorldSize })
			}
		}

		// Sort nearest-first so close terrain builds immediately
		const camX = camera.position.x
		const camZ = camera.position.z
		queue.sort((a, b) => {
			const ax = a.root.origin[0] + a.root.size * 0.5 - camX
			const az = a.root.origin[1] + a.root.size * 0.5 - camZ
			const bx = b.root.origin[0] + b.root.size * 0.5 - camX
			const bz = b.root.origin[1] + b.root.size * 0.5 - camZ
			return (ax * ax + az * az) - (bx * bx + bz * bz)
		})

		renderQueueRef.current = queue
		queueParamsRef.current = { params, terrainSize, terrainHeightScale }

		if (changed) {
			setCacheVersion((version) => version + 1)
		}
	}, [activeRoots, params, terrainSize, terrainHeightScale, camera])

	// Check if the immediate 3×3 roots around camera are cached (for smooth Loader reveal)
	const checkCoreReady = useCallback(() => {
		if (coreReadyRef.current) return
		const { x: cx, z: cz } = getWorldRootGridCoords(camera.position.x, camera.position.z, rootSize)
		for (let dx = -1; dx <= 1; dx++) {
			for (let dz = -1; dz <= 1; dz++) {
				if (!cacheByIdRef.current.has(getRootIdFromGrid(cx + dx, cz + dz))) return
			}
		}
		coreReadyRef.current = true
		setCoreReady(true)
	}, [camera, rootSize])

	// Process a batch of queued roots per frame into the unified atlas
	useFrame(() => {
		const queue = renderQueueRef.current
		if (queue.length === 0) return

		const maxPerFrame = coreReadyRef.current ? ROOTS_PER_FRAME_STEADY : ROOTS_PER_FRAME_STARTUP
		const batch = queue.splice(0, maxPerFrame)
		const qp = queueParamsRef.current
		const paramsVersion = paramsVersionRef.current
		const heightScale = useTerrainStore.getState().terrainHeightScale

		const { heightAtlas, material, scene, camera: quadCam, mesh } = infra
		const uniforms = material.uniforms
		syncErosionUniforms(uniforms, qp.params)
		uniforms.u_terrainSize.value = qp.terrainSize

		const prevAutoClear = gl.autoClear
		const prevTarget = gl.getRenderTarget()
		gl.autoClear = false

		for (const { root, sampleOrigin, sampleSize, texelWorldSize } of batch) {
			if (!activeKeysRef.current.has(root.key)) continue

			// Reuse existing slot for this root key, or allocate a free atlas slot
			let slotIndex = keyToSlotRef.current.get(root.key)
			if (slotIndex === undefined) {
				if (freeSlotsRef.current.length === 0) continue
				slotIndex = freeSlotsRef.current.pop()
				keyToSlotRef.current.set(root.key, slotIndex)
			}
			const slot = getSlotAtlasMapping(slotIndex)

			// Pass 1: Render erosion heightfield into this root's 128×128 atlas slot
			uniforms.u_coverageOrigin.value.set(sampleOrigin[0], sampleOrigin[1])
			uniforms.u_coverageSize.value = sampleSize
			uniforms.u_slotPixelOrigin.value.set(slot.pixelX, slot.pixelY)

			heightAtlas.viewport.set(slot.pixelX, slot.pixelY, ROOT_SLOT_SIZE, ROOT_SLOT_SIZE)
			heightAtlas.scissor.set(slot.pixelX, slot.pixelY, ROOT_SLOT_SIZE, ROOT_SLOT_SIZE)
			heightAtlas.scissorTest = true

			mesh.material = material
			gl.setRenderTarget(heightAtlas)
			gl.render(scene, quadCam)

			// Pass 2: Bake central-difference normals + slope into companion normalAtlas slot
			bakeSlotNormal(slot, texelWorldSize, heightScale)

			// Async GPU readback (PBO + fence) of just this 128×128 sub-rect
			const pixels = new Float32Array(ROOT_SLOT_SIZE * ROOT_SLOT_SIZE * 4)
			const token = (pendingTokensRef.current.get(root.key) ?? 0) + 1
			pendingTokensRef.current.set(root.key, token)

			gl.readRenderTargetPixelsAsync(heightAtlas, slot.pixelX, slot.pixelY, ROOT_SLOT_SIZE, ROOT_SLOT_SIZE, pixels)
				.then(() => {
					if (pendingTokensRef.current.get(root.key) !== token) return
					pendingTokensRef.current.delete(root.key)

					if (unmountedRef.current || !activeKeysRef.current.has(root.key)) {
						// Return slot now that readback is done
						if (keyToSlotRef.current.get(root.key) === slotIndex) {
							keyToSlotRef.current.delete(root.key)
							freeSlotsRef.current.push(slotIndex)
						}
						return
					}

					const stats = analyzeRootPixels(pixels)
					const entry = {
						id: root.id,
						gridX: root.gridX,
						gridZ: root.gridZ,
						key: root.key,
						slot,
						origin: [root.origin[0], root.origin[1]],
						size: root.size,
						sampleOrigin,
						sampleSize,
						texelWorldSize,
						pixels,
						paramsVersion,
						...stats,
					}

					cacheRef.current.set(root.key, entry)
					cacheByIdRef.current.set(root.id, entry)
					if (lastSampledRef.current.id === root.id) {
						lastSampledRef.current.entry = entry
					}
					checkCoreReady()
					setCacheVersion((version) => version + 1)
				})
				.catch(() => {
					if (pendingTokensRef.current.get(root.key) === token) {
						pendingTokensRef.current.delete(root.key)
						if (!activeKeysRef.current.has(root.key) && keyToSlotRef.current.get(root.key) === slotIndex) {
							keyToSlotRef.current.delete(root.key)
							freeSlotsRef.current.push(slotIndex)
						}
					}
				})
		}

		gl.setRenderTarget(prevTarget)
		gl.autoClear = prevAutoClear
	})

	// Zero-allocation root lookup with 1-entry MRU cache + apron boundary fallback
	const getEntryForWorld = useCallback((worldX, worldZ) => {
		const gridX = Math.floor(worldX / rootSize)
		const gridZ = Math.floor(worldZ / rootSize)
		const id = getRootIdFromGrid(gridX, gridZ)

		const mru = lastSampledRef.current
		if (mru.id === id && mru.entry) return mru.entry

		let entry = cacheByIdRef.current.get(id)
		if (entry) {
			mru.id = id
			mru.entry = entry
			return entry
		}

		// Apron fallback for boundary queries while a neighbor root is still streaming
		const apronWorld = (rootSize / INNER_SPANS) * APRON_CENTER_OFFSET
		const localX = worldX - gridX * rootSize
		const localZ = worldZ - gridZ * rootSize
		const dx = localX <= apronWorld ? -1 : localX >= rootSize - apronWorld ? 1 : 0
		const dz = localZ <= apronWorld ? -1 : localZ >= rootSize - apronWorld ? 1 : 0

		if (dx !== 0) {
			entry = cacheByIdRef.current.get(getRootIdFromGrid(gridX + dx, gridZ))
			if (entry) return entry
		}
		if (dz !== 0) {
			entry = cacheByIdRef.current.get(getRootIdFromGrid(gridX, gridZ + dz))
			if (entry) return entry
		}
		if (dx !== 0 && dz !== 0) {
			entry = cacheByIdRef.current.get(getRootIdFromGrid(gridX + dx, gridZ + dz))
			if (entry) return entry
		}
		return null
	}, [rootSize])

	const sampleChannel = useCallback((worldX, worldZ, channelIndex) => {
		const entry = getEntryForWorld(worldX, worldZ)
		if (!entry) return 0
		return sampleRootPixels(entry, worldX, worldZ, channelIndex)
	}, [getEntryForWorld])

	const sampleHeight = useCallback((worldX, worldZ) => sampleChannel(worldX, worldZ, 0), [sampleChannel])

	// Scan loaded roots on CPU (< 0.5ms) to find a lush, open coastal/foothill overlook
	// and aim the camera downhill toward open water/valley so it never faces a mountain wall.
	const findScenicSpot = useCallback(() => {
		const { waterHeight, terrainHeightScale: hScale } = useTerrainStore.getState()
		let bestScore = -Infinity
		let bestSpot = null

		for (const entry of cacheRef.current.values()) {
			const blockWorld = entry.size / SUB_GRID_SIZE
			for (let by = 0; by < SUB_GRID_SIZE; by++) {
				for (let bx = 0; bx < SUB_GRID_SIZE; bx++) {
					const idx = by * SUB_GRID_SIZE + bx
					const minH = entry.minHeightGrid[idx]
					const maxH = entry.maxHeightGrid[idx]
					if (!Number.isFinite(minH) || maxH <= waterHeight + 0.015) continue

					const wx = entry.origin[0] + (bx + 0.5) * blockWorld
					const wz = entry.origin[1] + (by + 0.5) * blockWorld
					const centerH = sampleRootPixels(entry, wx, wz, 0)

					// Favor mid-elevation foothills & forest-coastal overlooks (not sheer alpine walls)
					const elevAboveWater = centerH - waterHeight
					if (elevAboveWater < 0.012 || elevAboveWater > 0.14) continue

					const relief = Math.min(maxH - minH, 0.12)
					const hasCoast = minH < waterHeight && maxH > waterHeight + 0.02
					const hasForest = entry.treeGrid[idx] === 1
					const hasGreen = entry.grassGrid[idx] === 1

					const score =
						(hasForest ? 2.2 : 0) +
						(hasGreen ? 1.4 : 0) +
						(hasCoast ? 1.6 : 0) +
						relief * 10.0

					if (score > bestScore) {
						bestScore = score
						const groundY = Math.max(centerH, waterHeight) * hScale

						// Sample 8 directions 450m out and face the most open (lowest-elevation) vista
						let lowestDirH = Infinity
						let bestYaw = 0
						for (let a = 0; a < 8; a++) {
							const angle = (a * Math.PI) / 4
							const dx = -Math.sin(angle)
							const dz = -Math.cos(angle)
							const farH = sampleChannel(wx + dx * 450, wz + dz * 450, 0)
							if (farH < lowestDirH) {
								lowestDirH = farH
								bestYaw = angle
							}
						}

						bestSpot = { x: wx, y: groundY + 45, z: wz, yaw: bestYaw, pitch: -0.18 }
					}
				}
			}
		}

		return bestSpot
	}, [sampleChannel])

	const rootEntries = useMemo(() => new Map(cacheRef.current), [cacheVersion])

	return {
		rootEntries,
		rootEntriesRef: cacheRef,
		rootEntriesByIdRef: cacheByIdRef,
		heightAtlasTexture: infra.heightAtlas.texture,
		normalAtlasTexture: infra.normalAtlas.texture,
		detailTexture: infra.detailRt.texture,
		sampleHeight,
		sampleChannel,
		getEntryForWorld,
		findScenicSpot,
		coreReady,
		computeVersion: cacheVersion,
		paramsVersion: paramsVersionRef.current,
	}
}

export default useRootTerrainCache
