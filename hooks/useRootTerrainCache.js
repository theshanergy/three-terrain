import { useMemo, useEffect, useState, useCallback, useRef } from 'react'
import { useThree, useFrame } from '@react-three/fiber'
import { useShallow } from 'zustand/react/shallow'
import {
	WebGLRenderTarget,
	ShaderMaterial,
	FloatType,
	HalfFloatType,
	UnsignedByteType,
	LinearFilter,
	RepeatWrapping,
	ClampToEdgeWrapping,
	RGBAFormat,
	Vector3,
	Vector4,
} from 'three'

import useTerrainStore from '../store/terrainStore'
import { getLighting } from '../store/environmentStore'
import {
	DETAIL_TEXTURE_SIZE,
	ROOT_SLOT_SIZE,
	ROOT_APRON_TEXELS,
	ATLAS_GRID_SIZE,
	ATLAS_SIZE,
	ATLAS_MAX_SLOTS,
	DETAIL_TIER_ID,
	DETAIL_ROOT_SIZE,
	MACRO_SHADOW_SIZE,
	MACRO_SHADOW_EXTENT,
	MACRO_SHADOW_REBUILD_DIST,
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
import macroShadowFrag from '../shaders/erosion/macroShadow.frag.glsl?raw'

// Batch sizes: burst faster during initial load before core terrain is ready,
// then stream smoothly during steady flight so frames never hitch.
// Outer horizon tiers (tier > 0) are GPU-only (zero readback) and bake in <0.2ms each.
const ROOTS_PER_FRAME_STARTUP = 8
const ROOTS_PER_FRAME_STEADY = 6
const ROOTS_PER_FRAME_DEGRADED = 3
const READBACKS_PER_FRAME_STEADY = 4
const READBACKS_PER_FRAME_DEGRADED = 2

// Each 128×128 slot reserves a 1-texel apron on each side:
// interior texels [1 .. 126] span [0 .. rootSize] across (128 - 3 = 125) intervals.
const INNER_SPANS = ROOT_SLOT_SIZE - 1 - 2 * ROOT_APRON_TEXELS // 125
const APRON_CENTER_OFFSET = ROOT_APRON_TEXELS + 0.5 // 1.5
const ATLAS_INNER_UV_SPAN = INNER_SPANS / ATLAS_SIZE // 125 / 2048

// 8×8 sub-block metadata per root (each sub-block covers rootSize / 8 = 256m on Tier 0)
export const SUB_GRID_SIZE = 8

// Shared conservative sub-grid bounds for GPU-only horizon tiers (tier > 0) and
// Tier-0 slots during the 1-2 frames before their async CPU readback finishes.
const CONSERVATIVE_MIN_GRID = new Float32Array(SUB_GRID_SIZE * SUB_GRID_SIZE).fill(0.0)
const CONSERVATIVE_MAX_GRID = new Float32Array(SUB_GRID_SIZE * SUB_GRID_SIZE).fill(1.0)
const EMPTY_OCCUPANCY_GRID = new Uint8Array(SUB_GRID_SIZE * SUB_GRID_SIZE)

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
	const useSeqRef = useRef(0)
	const unmountedRef = useRef(false)

	// Shared world-space rect (originX, originZ, extent) for the seamless macro terrain self-shadow map
	const macroShadowRectRef = useRef(new Vector3(0, 0, MACRO_SHADOW_EXTENT))
	const macroHeightStateRef = useRef({ centerX: NaN, centerZ: NaN, paramsVersion: -1, version: 0 })
	const macroShadowStateRef = useRef({ sunDir: new Vector3(NaN, NaN, NaN), heightScale: NaN, heightVersion: -1 })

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

		// Continuous camera-centered macro heightfield + soft horizon self-shadow map (16 km × 16 km)
		const macroHeightRt = new WebGLRenderTarget(MACRO_SHADOW_SIZE, MACRO_SHADOW_SIZE, {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: ClampToEdgeWrapping,
			wrapT: ClampToEdgeWrapping,
			format: RGBAFormat,
			type: HalfFloatType,
			depthBuffer: false,
			stencilBuffer: false,
		})
		macroHeightRt.texture.generateMipmaps = false

		const macroShadowRt = new WebGLRenderTarget(MACRO_SHADOW_SIZE, MACRO_SHADOW_SIZE, {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: ClampToEdgeWrapping,
			wrapT: ClampToEdgeWrapping,
			format: RGBAFormat,
			type: UnsignedByteType,
			depthBuffer: false,
			stencilBuffer: false,
		})
		macroShadowRt.texture.generateMipmaps = false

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

		const macroShadowMaterial = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: macroShadowFrag,
			uniforms: {
				uMacroHeight: { value: macroHeightRt.texture },
				uSunDirection: { value: new Vector3(0.78, 0.27, 0.56) },
				uHeightScale: { value: 4096.0 },
				uExtent: { value: MACRO_SHADOW_EXTENT },
				uMapSize: { value: MACRO_SHADOW_SIZE },
			},
			depthTest: false,
			depthWrite: false,
		})

		return {
			heightAtlas,
			normalAtlas,
			detailRt,
			macroHeightRt,
			macroShadowRt,
			normalMaterial,
			detailMaterial,
			macroShadowMaterial,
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
			infra.macroHeightRt.dispose()
			infra.macroShadowRt.dispose()
			infra.mesh.removeFromParent()
			infra.geometry.dispose()
			infra.material.dispose()
			infra.normalMaterial.dispose()
			infra.detailMaterial.dispose()
			infra.macroShadowMaterial.dispose()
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

	// Check if the immediate 3×3 Tier-0 roots around camera have CPU readback ready (for smooth Loader reveal)
	const checkCoreReady = useCallback(() => {
		if (coreReadyRef.current) return
		const { x: cx, z: cz } = getWorldRootGridCoords(camera.position.x, camera.position.z, rootSize)
		for (let dx = -1; dx <= 1; dx++) {
			for (let dz = -1; dz <= 1; dz++) {
				const entry = cacheByIdRef.current.get(getRootIdFromGrid(cx + dx, cz + dz, 0))
				if (!entry || !entry.hasReadback) return
			}
		}
		coreReadyRef.current = true
		setCoreReady(true)
	}, [camera, rootSize])

	// Reconcile active roots against the LRU atlas cache and enqueue missing/stale roots nearest-first.
	// Inactive roots stay warm in spare atlas slots so boundary oscillations & parent-tier fallbacks
	// have zero re-bakes and zero visual holes during fast flight.
	useEffect(() => {
		let changed = false
		const activeKeys = new Set(activeRoots.map((root) => root.key))
		activeKeysRef.current = activeKeys
		const paramsVersion = paramsVersionRef.current
		const seq = ++useSeqRef.current

		// Purge inactive entries from older paramsVersions immediately (e.g. seed/erosion change)
		for (const [key, entry] of cacheRef.current) {
			if (!activeKeys.has(key) && entry.paramsVersion !== paramsVersion) {
				cacheRef.current.delete(key)
				cacheByIdRef.current.delete(entry.id)
				if (lastSampledRef.current.id === entry.id) {
					lastSampledRef.current.id = NaN
					lastSampledRef.current.entry = null
				}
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
			const tier = root.tier ?? 0
			const isReadbackTier = tier === 0 || tier === DETAIL_TIER_ID
			const needsReadback = isReadbackTier && existing && !existing.hasReadback && !pendingTokensRef.current.has(root.key)
			const needsRender =
				!existing ||
				existing.paramsVersion !== paramsVersion ||
				existing.size !== root.size ||
				existing.origin[0] !== root.origin[0] ||
				existing.origin[1] !== root.origin[1] ||
				needsReadback

			if (existing) {
				existing.lastUsedSeq = seq
			}
			if (needsRender) {
				queue.push({ root, sampleOrigin, sampleSize, texelWorldSize })
			}
		}

		// Sort nearest-first: before coreReady prioritize Tier-0 core so initial reveal is instant;
		// during steady flight prioritize the 512m Detail Tier first for immediate 4.1m/texel sharpening.
		const camX = camera.position.x
		const camZ = camera.position.z
		const coreDone = coreReadyRef.current
		const tierPriority = (t) => {
			if (t === DETAIL_TIER_ID) return coreDone ? -1 : 0.5
			return t
		}
		queue.sort((a, b) => {
			const pA = tierPriority(a.root.tier ?? 0)
			const pB = tierPriority(b.root.tier ?? 0)
			if (pA !== pB) return pA - pB
			const ax = a.root.origin[0] + a.root.size * 0.5 - camX
			const az = a.root.origin[1] + a.root.size * 0.5 - camZ
			const bx = b.root.origin[0] + b.root.size * 0.5 - camX
			const bz = b.root.origin[1] + b.root.size * 0.5 - camZ
			return (ax * ax + az * az) - (bx * bx + bz * bz)
		})

		renderQueueRef.current = queue
		queueParamsRef.current = { params, terrainSize, terrainHeightScale }
		checkCoreReady()

		if (changed) {
			setCacheVersion((version) => version + 1)
		}
	}, [activeRoots, params, terrainSize, terrainHeightScale, camera, checkCoreReady])

	// Allocate a slot from free list or evict the least-recently-used inactive atlas slot
	const allocateAtlasSlot = useCallback((rootKey, currentParamsVersion) => {
		const existingSlot = keyToSlotRef.current.get(rootKey)
		if (existingSlot !== undefined) return existingSlot

		if (freeSlotsRef.current.length > 0) {
			const slotIdx = freeSlotsRef.current.pop()
			keyToSlotRef.current.set(rootKey, slotIdx)
			return slotIdx
		}

		// Find oldest inactive entry not locked by an in-flight readback
		let victimKey = null
		let victimEntry = null
		let victimStale = false
		let oldestSeq = Infinity

		for (const [k, entry] of cacheRef.current) {
			if (activeKeysRef.current.has(k) || pendingTokensRef.current.has(k)) continue
			const isStale = entry.paramsVersion !== currentParamsVersion
			if (isStale && !victimStale) {
				victimStale = true
				victimKey = k
				victimEntry = entry
				oldestSeq = entry.lastUsedSeq ?? 0
				continue
			}
			if (isStale === victimStale) {
				const seq = entry.lastUsedSeq ?? 0
				if (seq < oldestSeq) {
					oldestSeq = seq
					victimKey = k
					victimEntry = entry
				}
			}
		}

		if (victimKey !== null && victimEntry) {
			cacheRef.current.delete(victimKey)
			cacheByIdRef.current.delete(victimEntry.id)
			if (lastSampledRef.current.id === victimEntry.id) {
				lastSampledRef.current.id = NaN
				lastSampledRef.current.entry = null
			}
			const slotIdx = keyToSlotRef.current.get(victimKey)
			keyToSlotRef.current.delete(victimKey)
			if (slotIdx !== undefined) {
				keyToSlotRef.current.set(rootKey, slotIdx)
				return slotIdx
			}
		}

		return undefined
	}, [])

	// Process a batch of queued roots per frame into the unified atlas, and lazily update
	// the seamless 16 km camera-centered macro terrain self-shadow map when camera/sun shifts.
	useFrame(() => {
		const queue = renderQueueRef.current
		const storeState = useTerrainStore.getState()
		const { terrainHeightScale: heightScale, performanceDegraded } = storeState
		const paramsVersion = paramsVersionRef.current

		const {
			heightAtlas,
			macroHeightRt,
			macroShadowRt,
			macroShadowMaterial,
			material,
			scene,
			camera: quadCam,
			mesh,
		} = infra
		const uniforms = material.uniforms

		// Determine if lazy macro terrain self-shadow map needs height or raymarch refresh
		const camX = camera.position.x
		const camZ = camera.position.z
		const mh = macroHeightStateRef.current
		const ms = macroShadowStateRef.current
		const mhDx = camX - mh.centerX
		const mhDz = camZ - mh.centerZ
		const needsMacroHeight =
			!Number.isFinite(mh.centerX) ||
			mh.paramsVersion !== paramsVersion ||
			mhDx * mhDx + mhDz * mhDz > MACRO_SHADOW_REBUILD_DIST * MACRO_SHADOW_REBUILD_DIST

		const sunDir = getLighting().lightDirection
		const needsMacroShadow =
			needsMacroHeight ||
			ms.heightVersion !== mh.version ||
			ms.heightScale !== heightScale ||
			!Number.isFinite(ms.sunDir.x) ||
			ms.sunDir.dot(sunDir) < 0.99997

		if (queue.length === 0 && !needsMacroHeight && !needsMacroShadow) return

		const prevAutoClear = gl.autoClear
		const prevTarget = gl.getRenderTarget()
		gl.autoClear = false

		if (queue.length > 0) {
			const maxPerFrame = !coreReadyRef.current
				? ROOTS_PER_FRAME_STARTUP
				: performanceDegraded
					? ROOTS_PER_FRAME_DEGRADED
					: ROOTS_PER_FRAME_STEADY
			const maxReadbacks = !coreReadyRef.current
				? ROOTS_PER_FRAME_STARTUP
				: performanceDegraded
					? READBACKS_PER_FRAME_DEGRADED
					: READBACKS_PER_FRAME_STEADY

			const qp = queueParamsRef.current
			syncErosionUniforms(uniforms, qp.params)
			uniforms.u_terrainSize.value = qp.terrainSize
			uniforms.iResolution.value.set(ROOT_SLOT_SIZE, ROOT_SLOT_SIZE, 1)

			let processed = 0
			let readbacksIssued = 0
			let i = 0
			while (i < queue.length && processed < maxPerFrame) {
				const item = queue[i]
				const { root, sampleOrigin, sampleSize, texelWorldSize } = item
				if (!activeKeysRef.current.has(root.key)) {
					queue.splice(i, 1)
					continue
				}

				const tier = root.tier ?? 0
				const isReadbackTier = tier === 0 || tier === DETAIL_TIER_ID
				if (isReadbackTier && readbacksIssued >= maxReadbacks) {
					// Defer remaining readbacks to next frame while still allowing lightweight GPU-only horizon tiers
					i++
					continue
				}

				const slotIndex = allocateAtlasSlot(root.key, paramsVersion)
				if (slotIndex === undefined) {
					// All slots temporarily busy with active/in-flight roots — retry next frame
					break
				}

				queue.splice(i, 1)
				processed++

				const slot = getSlotAtlasMapping(slotIndex)

				// Pass 1: Render erosion heightfield into this root's 128×128 atlas slot
				uniforms.u_coverageOrigin.value.set(sampleOrigin[0], sampleOrigin[1])
				uniforms.u_coverageSize.value = sampleSize
				uniforms.u_slotPixelOrigin.value.set(slot.pixelX, slot.pixelY)
				uniforms.u_texelWorldSize.value = texelWorldSize

				heightAtlas.viewport.set(slot.pixelX, slot.pixelY, ROOT_SLOT_SIZE, ROOT_SLOT_SIZE)
				heightAtlas.scissor.set(slot.pixelX, slot.pixelY, ROOT_SLOT_SIZE, ROOT_SLOT_SIZE)
				heightAtlas.scissorTest = true

				mesh.material = material
				gl.setRenderTarget(heightAtlas)
				gl.render(scene, quadCam)

				// Pass 2: Bake central-difference normals + slope into companion normalAtlas slot
				bakeSlotNormal(slot, texelWorldSize, heightScale)

				// Register GPU entry IMMEDIATELY so TerrainSurface & WaterSurface can draw this slot
				// on the exact same frame with zero waiting for async CPU readbacks!
				const gpuEntry = {
					id: root.id,
					tier,
					gridX: root.gridX,
					gridZ: root.gridZ,
					key: root.key,
					slot,
					origin: [root.origin[0], root.origin[1]],
					size: root.size,
					sampleOrigin,
					sampleSize,
					texelWorldSize,
					pixels: null,
					hasReadback: false,
					paramsVersion,
					lastUsedSeq: ++useSeqRef.current,
					minHeight: 0.0,
					maxHeight: 1.0,
					maxGrass: 0,
					maxTrees: 0,
					hasGrass: false,
					hasTrees: false,
					minHeightGrid: CONSERVATIVE_MIN_GRID,
					maxHeightGrid: CONSERVATIVE_MAX_GRID,
					treeGrid: EMPTY_OCCUPANCY_GRID,
					grassGrid: EMPTY_OCCUPANCY_GRID,
				}

				cacheRef.current.set(root.key, gpuEntry)
				cacheByIdRef.current.set(root.id, gpuEntry)

				// Tier-0 and near-field Detail Tier (512m) perform async CPU readbacks for collision,
				// grass, trees, and tight 3D AABB SSE bounds. Outer horizon tiers stay 100% GPU-resident.
				if (isReadbackTier) {
					readbacksIssued++
					const pixels = new Float32Array(ROOT_SLOT_SIZE * ROOT_SLOT_SIZE * 4)
					const token = (pendingTokensRef.current.get(root.key) ?? 0) + 1
					pendingTokensRef.current.set(root.key, token)

					gl.readRenderTargetPixelsAsync(heightAtlas, slot.pixelX, slot.pixelY, ROOT_SLOT_SIZE, ROOT_SLOT_SIZE, pixels)
						.then(() => {
							if (pendingTokensRef.current.get(root.key) !== token) return
							pendingTokensRef.current.delete(root.key)

							if (unmountedRef.current) return
							if (keyToSlotRef.current.get(root.key) !== slotIndex) return

							if (!activeKeysRef.current.has(root.key) && paramsVersion !== paramsVersionRef.current) {
								cacheRef.current.delete(root.key)
								cacheByIdRef.current.delete(root.id)
								keyToSlotRef.current.delete(root.key)
								freeSlotsRef.current.push(slotIndex)
								return
							}

							const stats = analyzeRootPixels(pixels)
							const entry = {
								...gpuEntry,
								pixels,
								hasReadback: true,
								lastUsedSeq: ++useSeqRef.current,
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
							}
						})
				}
			}
		}

		// Lazy continuous 16 km macro heightfield pass (~0.25ms, only every 1.5 km or param change)
		if (needsMacroHeight) {
			const texelWorld = MACRO_SHADOW_EXTENT / MACRO_SHADOW_SIZE
			const originX = Math.floor((camX - MACRO_SHADOW_EXTENT * 0.5) / texelWorld) * texelWorld
			const originZ = Math.floor((camZ - MACRO_SHADOW_EXTENT * 0.5) / texelWorld) * texelWorld

			syncErosionUniforms(uniforms, selectErosionParams(storeState))
			uniforms.u_terrainSize.value = storeState.terrainSize
			uniforms.iResolution.value.set(MACRO_SHADOW_SIZE, MACRO_SHADOW_SIZE, 1)
			uniforms.u_coverageOrigin.value.set(originX, originZ)
			uniforms.u_coverageSize.value = MACRO_SHADOW_EXTENT
			uniforms.u_slotPixelOrigin.value.set(0, 0)
			uniforms.u_texelWorldSize.value = texelWorld

			mesh.material = material
			gl.setRenderTarget(macroHeightRt)
			gl.render(scene, quadCam)

			// Restore slot resolution for subsequent atlas bakes
			uniforms.iResolution.value.set(ROOT_SLOT_SIZE, ROOT_SLOT_SIZE, 1)

			macroShadowRectRef.current.set(originX, originZ, MACRO_SHADOW_EXTENT)
			mh.centerX = originX + MACRO_SHADOW_EXTENT * 0.5
			mh.centerZ = originZ + MACRO_SHADOW_EXTENT * 0.5
			mh.paramsVersion = paramsVersion
			mh.version += 1
		}

		// Lazy soft horizon-cone self-shadow raymarch pass (~0.15ms, only on height/sun change)
		if (needsMacroShadow) {
			const su = macroShadowMaterial.uniforms
			su.uSunDirection.value.copy(sunDir)
			su.uHeightScale.value = heightScale

			mesh.material = macroShadowMaterial
			gl.setRenderTarget(macroShadowRt)
			gl.render(scene, quadCam)

			ms.sunDir.copy(sunDir)
			ms.heightScale = heightScale
			ms.heightVersion = mh.version
		}

		gl.setRenderTarget(prevTarget)
		gl.autoClear = prevAutoClear
	})

	// Zero-allocation root lookup preferring the 512m Detail Tier (4.1m/texel) for point queries
	// and <=512m tiles, with seamless fallback to Tier-0 (2048m) + apron boundary lookup.
	const getEntryForWorld = useCallback((worldX, worldZ, minCoverSize = 0) => {
		const mru = lastSampledRef.current

		if (minCoverSize <= DETAIL_ROOT_SIZE) {
			const dgx = Math.floor(worldX / DETAIL_ROOT_SIZE)
			const dgz = Math.floor(worldZ / DETAIL_ROOT_SIZE)
			const dId = getRootIdFromGrid(dgx, dgz, DETAIL_TIER_ID)
			if (mru.id === dId && mru.entry && mru.entry.hasReadback) return mru.entry

			const detailEntry = cacheByIdRef.current.get(dId)
			if (detailEntry && detailEntry.hasReadback && detailEntry.pixels) {
				mru.id = dId
				mru.entry = detailEntry
				return detailEntry
			}
		}

		const gridX = Math.floor(worldX / rootSize)
		const gridZ = Math.floor(worldZ / rootSize)
		const id = getRootIdFromGrid(gridX, gridZ, 0)

		if (mru.id === id && mru.entry && mru.entry.hasReadback) return mru.entry

		let entry = cacheByIdRef.current.get(id)
		if (entry && entry.hasReadback && entry.pixels) {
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
			entry = cacheByIdRef.current.get(getRootIdFromGrid(gridX + dx, gridZ, 0))
			if (entry && entry.hasReadback && entry.pixels) return entry
		}
		if (dz !== 0) {
			entry = cacheByIdRef.current.get(getRootIdFromGrid(gridX, gridZ + dz, 0))
			if (entry && entry.hasReadback && entry.pixels) return entry
		}
		if (dx !== 0 && dz !== 0) {
			entry = cacheByIdRef.current.get(getRootIdFromGrid(gridX + dx, gridZ + dz, 0))
			if (entry && entry.hasReadback && entry.pixels) return entry
		}
		return null
	}, [rootSize])

	const sampleChannel = useCallback((worldX, worldZ, channelIndex) => {
		const entry = getEntryForWorld(worldX, worldZ)
		if (!entry) return 0
		return sampleRootPixels(entry, worldX, worldZ, channelIndex)
	}, [getEntryForWorld])

	const sampleHeight = useCallback((worldX, worldZ) => sampleChannel(worldX, worldZ, 0), [sampleChannel])

	const scenicCycleIndexRef = useRef(0)

	// Cinematographer vista finder: scans loaded roots on CPU (< 1ms) to discover
	// dramatic layered overlooks (lush forested ridge foreground → coastal bay/valley
	// midground → snow-streaked alpine peaks on the horizon, cross-lit by the sun).
	// Strictly validates loaded terrain along sightlines so unloaded roots are never
	// mistaken for water, and verifies local clearance so the lens never faces a cliff.
	const findScenicSpot = useCallback((cycle = true) => {
		const { waterHeight, terrainHeightScale: hScale, sunDirection } = useTerrainStore.getState()
		const sunDirX = sunDirection?.x ?? 0.78
		const sunDirZ = sunDirection?.z ?? 0.56
		const sunLen = Math.hypot(sunDirX, sunDirZ) || 1
		const sx = sunDirX / sunLen
		const sz = sunDirZ / sunLen

		const sampleLoadedChannel = (x, z, ch) => {
			const e = getEntryForWorld(x, z)
			if (!e) return null
			return sampleRootPixels(e, x, z, ch)
		}
		const sampleLoadedHeight = (x, z) => sampleLoadedChannel(x, z, 0)

		const candidates = []

		for (const entry of cacheRef.current.values()) {
			if (entry.tier !== 0 || !entry.hasReadback || !entry.pixels || !activeKeysRef.current.has(entry.key)) {
				continue
			}
			const blockWorld = entry.size / SUB_GRID_SIZE
			for (let by = 0; by < SUB_GRID_SIZE; by++) {
				for (let bx = 0; bx < SUB_GRID_SIZE; bx++) {
					const idx = by * SUB_GRID_SIZE + bx
					const minH = entry.minHeightGrid[idx]
					const maxH = entry.maxHeightGrid[idx]
					if (!Number.isFinite(minH) || maxH <= waterHeight + 0.016) continue

					const wx = entry.origin[0] + (bx + 0.5) * blockWorld
					const wz = entry.origin[1] + (by + 0.5) * blockWorld
					const centerH = sampleRootPixels(entry, wx, wz, 0)

					// Favor scenic overlooks across flatland forests, coastal coves, dunes, and alpine foothills
					const elevAboveWater = centerH - waterHeight
					if (elevAboveWater < 0.010 || elevAboveWater > 0.095) continue

					// Reject steep cliff walls right under the camera position
					const hE = sampleLoadedHeight(wx + 32, wz)
					const hW = sampleLoadedHeight(wx - 32, wz)
					const hN = sampleLoadedHeight(wx, wz + 32)
					const hS = sampleLoadedHeight(wx, wz - 32)
					if (hE === null || hW === null || hN === null || hS === null) continue
					const localGrad = Math.hypot(hE - hW, hN - hS) * (hScale / 64)
					if (localGrad > 0.34) continue

					const relief = Math.min(maxH - minH, 0.12)
					const hasCoast = minH < waterHeight && maxH > waterHeight + 0.018
					const hasForest = entry.treeGrid[idx] === 1
					const hasGreen = entry.grassGrid[idx] === 1

					// Verify real local lushness when forested, while still allowing
					// dramatic pure-desert dune/mesa and coastal overlooks when a
					// macro-biome contains no trees at all.
					const localGrass = sampleRootPixels(entry, wx, wz, 2)
					const localTree = sampleRootPixels(entry, wx, wz, 3)

					const baseScore =
						(hasForest ? 5.0 : 0) +
						(hasGreen ? 1.8 : 0) +
						(hasCoast ? 2.6 : 0) +
						localGrass * 3.5 +
						Math.max(0, localTree - 0.5) * 8.0 +
						relief * 16.0

					// Evaluate 16 viewing azimuths strictly across loaded terrain
					let bestDirScore = -Infinity
					let bestYaw = 0
					let bestPitch = -0.105

					const camNormH = centerH + 64 / hScale

					for (let a = 0; a < 16; a++) {
						const angle = (a * Math.PI * 2) / 16
						const dx = -Math.sin(angle)
						const dz = -Math.cos(angle)

						// Near & mid sightline samples MUST be loaded and strictly below camera eye height
						const near1 = sampleLoadedHeight(wx + dx * 100, wz + dz * 100)
						const near2 = sampleLoadedHeight(wx + dx * 240, wz + dz * 240)
						const mid1 = sampleLoadedHeight(wx + dx * 600, wz + dz * 600)
						const mid2 = sampleLoadedHeight(wx + dx * 1250, wz + dz * 1250)
						if (near1 === null || near2 === null || mid1 === null || mid2 === null) continue

						// Reject any direction blocked by rising terrain in front of the camera
						if (near1 > camNormH - 0.004 || near2 > camNormH - 0.002 || mid1 > camNormH + 0.012) continue

						// Strongly reward actual foreground pine trees & lush meadow right in front of the lens!
						const fgTree1 = sampleLoadedChannel(wx + dx * 120, wz + dz * 120, 3) ?? 0
						const fgTree2 = sampleLoadedChannel(wx + dx * 250, wz + dz * 250, 3) ?? 0
						const fgGrass = sampleLoadedChannel(wx + dx * 160, wz + dz * 160, 2) ?? 0
						const fgForestScore =
							Math.max(0, fgTree1 - 0.50) * 11.0 +
							Math.max(0, fgTree2 - 0.50) * 9.0 +
							fgGrass * 3.0

						const far1 = sampleLoadedHeight(wx + dx * 2100, wz + dz * 2100)
						const far2 = sampleLoadedHeight(wx + dx * 3200, wz + dz * 3200)
						const far3 = sampleLoadedHeight(wx + dx * 4400, wz + dz * 4400)

						const dropNear = Math.max(0, centerH - near2)
						const midWater = (mid1 < waterHeight ? 1.0 : 0.0) + (mid2 < waterHeight ? 1.0 : 0.0)
						const farSamples = [far1, far2, far3].filter((v) => v !== null)
						const farPeakH = farSamples.length > 0 ? Math.max(...farSamples) : waterHeight
						const peakProminence = Math.max(0, farPeakH - waterHeight - 0.055)

						// Cross-light / golden-rim angle bonus (sweet spot: 25°–105° from sun)
						const sunDot = dx * sx + dz * sz
						const crossLight = 1.0 - Math.abs(sunDot - 0.35) * 0.85

						const dirScore =
							fgForestScore +
							dropNear * 18.0 +
							midWater * 5.8 +
							peakProminence * 36.0 +
							crossLight * 2.2

						if (dirScore > bestDirScore) {
							bestDirScore = dirScore
							bestYaw = angle
							bestPitch = peakProminence > 0.07 ? -0.085 : -0.11
						}
					}

					if (bestDirScore <= -100) continue
					const totalScore = baseScore + bestDirScore
					const groundY = Math.max(centerH, waterHeight) * hScale
					candidates.push({
						score: totalScore,
						x: wx,
						y: groundY + 64,
						z: wz,
						yaw: bestYaw,
						pitch: bestPitch,
					})
				}
			}
		}

		if (candidates.length === 0) return null
		candidates.sort((a, b) => b.score - a.score)

		// Deduplicate into spatially distinct overlooks (>= 700m apart)
		const distinct = []
		for (const c of candidates) {
			let tooClose = false
			for (const kept of distinct) {
				const dx = c.x - kept.x
				const dz = c.z - kept.z
				if (dx * dx + dz * dz < 700 * 700) {
					tooClose = true
					break
				}
			}
			if (!tooClose) {
				distinct.push(c)
				if (distinct.length >= 8) break
			}
		}

		const pickIdx = cycle ? scenicCycleIndexRef.current % distinct.length : 0
		scenicCycleIndexRef.current = (pickIdx + 1) % distinct.length
		return distinct[pickIdx]
	}, [getEntryForWorld])

	const rootEntries = useMemo(() => new Map(cacheRef.current), [cacheVersion])

	return {
		rootEntries,
		rootEntriesRef: cacheRef,
		rootEntriesByIdRef: cacheByIdRef,
		heightAtlasTexture: infra.heightAtlas.texture,
		normalAtlasTexture: infra.normalAtlas.texture,
		detailTexture: infra.detailRt.texture,
		macroShadowTexture: infra.macroShadowRt.texture,
		macroShadowRect: macroShadowRectRef.current,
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
