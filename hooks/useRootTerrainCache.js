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

const ROOTS_PER_FRAME_STARTUP = 8
const ROOTS_PER_FRAME_STEADY = 6
const ROOTS_PER_FRAME_DEGRADED = 3
const READBACKS_PER_FRAME_STEADY = 4
const READBACKS_PER_FRAME_DEGRADED = 2
const MAX_PIXEL_POOL = 32

const INNER_SPANS = ROOT_SLOT_SIZE - 1 - 2 * ROOT_APRON_TEXELS // 125
const APRON_CENTER_OFFSET = ROOT_APRON_TEXELS + 0.5 // 1.5
const ATLAS_INNER_UV_SPAN = INNER_SPANS / ATLAS_SIZE // 125 / 2048

export const SUB_GRID_SIZE = 8

const CONSERVATIVE_MIN_GRID = new Float32Array(SUB_GRID_SIZE * SUB_GRID_SIZE).fill(0.0)
const CONSERVATIVE_MAX_GRID = new Float32Array(SUB_GRID_SIZE * SUB_GRID_SIZE).fill(1.0)
const EMPTY_OCCUPANCY_GRID = new Uint8Array(SUB_GRID_SIZE * SUB_GRID_SIZE)

function createDataTarget(width, height, type, wrap = ClampToEdgeWrapping) {
	const rt = new WebGLRenderTarget(width, height, {
		minFilter: LinearFilter,
		magFilter: LinearFilter,
		wrapS: wrap,
		wrapT: wrap,
		format: RGBAFormat,
		type,
		depthBuffer: false,
		stencilBuffer: false,
	})
	rt.texture.generateMipmaps = false
	return rt
}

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
	const supportsMacroShadow = (gl?.capabilities?.maxTextures ?? 16) >= 20

	const cacheRef = useRef(new Map())
	const cacheByIdRef = useRef(new Map())
	const lastSampledRef = useRef({ id: NaN, entry: null })
	const pixelPoolRef = useRef([])

	const [cacheVersion, setCacheVersion] = useState(0)
	const [coreReady, setCoreReady] = useState(false)
	const coreReadyRef = useRef(false)
	const paramsVersionRef = useRef(0)
	const renderQueueRef = useRef([])
	const queueParamsRef = useRef(null)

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

	const macroShadowRectRef = useRef(new Vector3(0, 0, MACRO_SHADOW_EXTENT))
	const macroHeightStateRef = useRef({ centerX: NaN, centerZ: NaN, paramsVersion: -1, version: 0 })
	const macroShadowStateRef = useRef({ sunDir: new Vector3(NaN, NaN, NaN), heightScale: NaN, heightVersion: -1 })

	const infra = useMemo(() => {
		const heightAtlas = createDataTarget(ATLAS_SIZE, ATLAS_SIZE, FloatType)
		const normalAtlas = createDataTarget(ATLAS_SIZE, ATLAS_SIZE, HalfFloatType)
		const detailRt = createDataTarget(DETAIL_TEXTURE_SIZE, DETAIL_TEXTURE_SIZE, HalfFloatType, RepeatWrapping)
		const macroHeightRt = supportsMacroShadow ? createDataTarget(MACRO_SHADOW_SIZE, MACRO_SHADOW_SIZE, HalfFloatType) : null
		const macroShadowRt = supportsMacroShadow ? createDataTarget(MACRO_SHADOW_SIZE, MACRO_SHADOW_SIZE, UnsignedByteType) : null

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

		const macroShadowMaterial = supportsMacroShadow
			? new ShaderMaterial({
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
			: null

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
	}, [supportsMacroShadow])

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
			pixelPoolRef.current.length = 0
			infra.heightAtlas.dispose()
			infra.normalAtlas.dispose()
			infra.detailRt.dispose()
			infra.macroHeightRt?.dispose()
			infra.macroShadowRt?.dispose()
			infra.mesh.removeFromParent()
			infra.geometry.dispose()
			infra.material.dispose()
			infra.normalMaterial.dispose()
			infra.detailMaterial.dispose()
			infra.macroShadowMaterial?.dispose()
		}
	}, [infra])

	useEffect(() => {
		paramsVersionRef.current += 1
	}, [params, terrainSize])

	const recycleEntry = useCallback((entry) => {
		cacheByIdRef.current.delete(entry.id)
		if (lastSampledRef.current.id === entry.id) {
			lastSampledRef.current.id = NaN
			lastSampledRef.current.entry = null
		}
		if (entry.pixels && pixelPoolRef.current.length < MAX_PIXEL_POOL) {
			pixelPoolRef.current.push(entry.pixels)
			entry.pixels = null
		}
	}, [])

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

	useEffect(() => {
		let changed = false
		const activeKeys = new Set(activeRoots.map((root) => root.key))
		activeKeysRef.current = activeKeys
		const paramsVersion = paramsVersionRef.current
		const seq = ++useSeqRef.current

		for (const [key, entry] of cacheRef.current) {
			if (!activeKeys.has(key) && entry.paramsVersion !== paramsVersion) {
				cacheRef.current.delete(key)
				recycleEntry(entry)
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
			const tier = root.tier ?? 0
			const isReadbackTier = tier === 0 || tier === DETAIL_TIER_ID
			const needsReadback = isReadbackTier && existing && !existing.hasReadback && !pendingTokensRef.current.has(root.key)
			if (existing) existing.lastUsedSeq = seq
			if (
				!existing ||
				existing.paramsVersion !== paramsVersion ||
				existing.size !== root.size ||
				existing.origin[0] !== root.origin[0] ||
				existing.origin[1] !== root.origin[1] ||
				needsReadback
			) {
				const { sampleOrigin, sampleSize, texelWorldSize } = getRootSampleWindow(root.origin, root.size)
				queue.push({ root, sampleOrigin, sampleSize, texelWorldSize })
			}
		}

		const camX = camera.position.x
		const camZ = camera.position.z
		const coreDone = coreReadyRef.current
		const tierPriority = (t) => (t === DETAIL_TIER_ID ? (coreDone ? -1 : 0.5) : t)
		queue.sort((a, b) => {
			const pDiff = tierPriority(a.root.tier ?? 0) - tierPriority(b.root.tier ?? 0)
			if (pDiff !== 0) return pDiff
			const ax = a.root.origin[0] + a.root.size * 0.5 - camX
			const az = a.root.origin[1] + a.root.size * 0.5 - camZ
			const bx = b.root.origin[0] + b.root.size * 0.5 - camX
			const bz = b.root.origin[1] + b.root.size * 0.5 - camZ
			return (ax * ax + az * az) - (bx * bx + bz * bz)
		})

		renderQueueRef.current = queue
		queueParamsRef.current = { params, terrainSize, terrainHeightScale }
		checkCoreReady()

		if (changed) setCacheVersion((version) => version + 1)
	}, [activeRoots, params, terrainSize, terrainHeightScale, camera, checkCoreReady, recycleEntry])

	const allocateAtlasSlot = useCallback((rootKey, currentParamsVersion) => {
		const existingSlot = keyToSlotRef.current.get(rootKey)
		if (existingSlot !== undefined) return existingSlot

		if (freeSlotsRef.current.length > 0) {
			const slotIdx = freeSlotsRef.current.pop()
			keyToSlotRef.current.set(rootKey, slotIdx)
			return slotIdx
		}

		let victimKey = null
		let victimEntry = null
		let victimStale = false
		let oldestSeq = Infinity

		for (const [k, entry] of cacheRef.current) {
			if (activeKeysRef.current.has(k) || pendingTokensRef.current.has(k)) continue
			const isStale = entry.paramsVersion !== currentParamsVersion
			const seq = entry.lastUsedSeq ?? 0
			if ((isStale && !victimStale) || (isStale === victimStale && seq < oldestSeq)) {
				victimStale = isStale
				oldestSeq = seq
				victimKey = k
				victimEntry = entry
			}
		}

		if (victimKey !== null && victimEntry) {
			cacheRef.current.delete(victimKey)
			recycleEntry(victimEntry)
			const slotIdx = keyToSlotRef.current.get(victimKey)
			keyToSlotRef.current.delete(victimKey)
			if (slotIdx !== undefined) {
				keyToSlotRef.current.set(rootKey, slotIdx)
				return slotIdx
			}
		}
		return undefined
	}, [recycleEntry])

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

		const camX = camera.position.x
		const camZ = camera.position.z
		const mh = macroHeightStateRef.current
		const ms = macroShadowStateRef.current
		const mhDx = camX - mh.centerX
		const mhDz = camZ - mh.centerZ
		const needsMacroHeight =
			supportsMacroShadow &&
			(!Number.isFinite(mh.centerX) ||
				mh.paramsVersion !== paramsVersion ||
				mhDx * mhDx + mhDz * mhDz > MACRO_SHADOW_REBUILD_DIST * MACRO_SHADOW_REBUILD_DIST)

		const sunDir = getLighting().lightDirection
		const needsMacroShadow =
			supportsMacroShadow &&
			(needsMacroHeight ||
				ms.heightVersion !== mh.version ||
				ms.heightScale !== heightScale ||
				!Number.isFinite(ms.sunDir.x) ||
				ms.sunDir.dot(sunDir) < 0.99997)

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
				const { root, sampleOrigin, sampleSize, texelWorldSize } = queue[i]
				if (!activeKeysRef.current.has(root.key)) {
					queue.splice(i, 1)
					continue
				}

				const tier = root.tier ?? 0
				const isReadbackTier = tier === 0 || tier === DETAIL_TIER_ID
				if (isReadbackTier && readbacksIssued >= maxReadbacks) {
					i++
					continue
				}

				const slotIndex = allocateAtlasSlot(root.key, paramsVersion)
				if (slotIndex === undefined) break

				queue.splice(i, 1)
				processed++

				const slot = getSlotAtlasMapping(slotIndex)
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

				bakeSlotNormal(slot, texelWorldSize, heightScale)

				const prevEntry = cacheRef.current.get(root.key)
				if (prevEntry && prevEntry.pixels && pixelPoolRef.current.length < MAX_PIXEL_POOL) {
					pixelPoolRef.current.push(prevEntry.pixels)
					prevEntry.pixels = null
				}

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

				if (isReadbackTier) {
					readbacksIssued++
					const pixels = pixelPoolRef.current.pop() ?? new Float32Array(ROOT_SLOT_SIZE * ROOT_SLOT_SIZE * 4)
					const token = (pendingTokensRef.current.get(root.key) ?? 0) + 1
					pendingTokensRef.current.set(root.key, token)

					gl.readRenderTargetPixelsAsync(heightAtlas, slot.pixelX, slot.pixelY, ROOT_SLOT_SIZE, ROOT_SLOT_SIZE, pixels)
						.then(() => {
							if (pendingTokensRef.current.get(root.key) !== token) {
								if (pixelPoolRef.current.length < MAX_PIXEL_POOL) pixelPoolRef.current.push(pixels)
								return
							}
							pendingTokensRef.current.delete(root.key)

							if (unmountedRef.current || keyToSlotRef.current.get(root.key) !== slotIndex) {
								if (pixelPoolRef.current.length < MAX_PIXEL_POOL) pixelPoolRef.current.push(pixels)
								return
							}

							if (!activeKeysRef.current.has(root.key) && paramsVersion !== paramsVersionRef.current) {
								cacheRef.current.delete(root.key)
								cacheByIdRef.current.delete(root.id)
								keyToSlotRef.current.delete(root.key)
								freeSlotsRef.current.push(slotIndex)
								if (pixelPoolRef.current.length < MAX_PIXEL_POOL) pixelPoolRef.current.push(pixels)
								return
							}

							const entry = {
								...gpuEntry,
								pixels,
								hasReadback: true,
								lastUsedSeq: ++useSeqRef.current,
								...analyzeRootPixels(pixels),
							}
							cacheRef.current.set(root.key, entry)
							cacheByIdRef.current.set(root.id, entry)
							if (lastSampledRef.current.id === root.id) lastSampledRef.current.entry = entry
							checkCoreReady()
							setCacheVersion((version) => version + 1)
						})
						.catch(() => {
							if (pendingTokensRef.current.get(root.key) === token) pendingTokensRef.current.delete(root.key)
							if (pixelPoolRef.current.length < MAX_PIXEL_POOL) pixelPoolRef.current.push(pixels)
						})
				}
			}
		}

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
			uniforms.iResolution.value.set(ROOT_SLOT_SIZE, ROOT_SLOT_SIZE, 1)

			macroShadowRectRef.current.set(originX, originZ, MACRO_SHADOW_EXTENT)
			mh.centerX = originX + MACRO_SHADOW_EXTENT * 0.5
			mh.centerZ = originZ + MACRO_SHADOW_EXTENT * 0.5
			mh.paramsVersion = paramsVersion
			mh.version += 1
		}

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

	const getEntryForWorld = useCallback((worldX, worldZ, minCoverSize = 0) => {
		const mru = lastSampledRef.current

		if (minCoverSize <= DETAIL_ROOT_SIZE) {
			const dId = getRootIdFromGrid(Math.floor(worldX / DETAIL_ROOT_SIZE), Math.floor(worldZ / DETAIL_ROOT_SIZE), DETAIL_TIER_ID)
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
		return entry ? sampleRootPixels(entry, worldX, worldZ, channelIndex) : 0
	}, [getEntryForWorld])

	const sampleHeight = useCallback((worldX, worldZ) => sampleChannel(worldX, worldZ, 0), [sampleChannel])

	const scenicCycleIndexRef = useRef(0)

	const findScenicSpot = useCallback((cycle = true) => {
		const { waterHeight, terrainHeightScale: hScale } = useTerrainStore.getState()
		const sunDir = getLighting().lightDirection
		const sunLen = Math.hypot(sunDir.x, sunDir.z) || 1
		const sx = sunDir.x / sunLen
		const sz = sunDir.z / sunLen

		const sampleLoaded = (x, z, ch = 0) => {
			const e = getEntryForWorld(x, z)
			return e ? sampleRootPixels(e, x, z, ch) : null
		}

		const candidates = []
		for (const entry of cacheRef.current.values()) {
			if (entry.tier !== 0 || !entry.hasReadback || !entry.pixels || !activeKeysRef.current.has(entry.key)) continue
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
					const elevAboveWater = centerH - waterHeight
					if (elevAboveWater < 0.010 || elevAboveWater > 0.095) continue

					const hE = sampleLoaded(wx + 32, wz)
					const hW = sampleLoaded(wx - 32, wz)
					const hN = sampleLoaded(wx, wz + 32)
					const hS = sampleLoaded(wx, wz - 32)
					if (hE === null || hW === null || hN === null || hS === null) continue
					if (Math.hypot(hE - hW, hN - hS) * (hScale / 64) > 0.34) continue

					const localGrass = sampleRootPixels(entry, wx, wz, 2)
					const localTree = sampleRootPixels(entry, wx, wz, 3)
					const baseScore =
						(entry.treeGrid[idx] === 1 ? 5.0 : 0) +
						(entry.grassGrid[idx] === 1 ? 1.8 : 0) +
						(minH < waterHeight && maxH > waterHeight + 0.018 ? 2.6 : 0) +
						localGrass * 3.5 +
						Math.max(0, localTree - 0.5) * 8.0 +
						Math.min(maxH - minH, 0.12) * 16.0

					let bestDirScore = -Infinity
					let bestYaw = 0
					let bestPitch = -0.105
					const camNormH = centerH + 64 / hScale

					for (let a = 0; a < 16; a++) {
						const angle = (a * Math.PI * 2) / 16
						const dx = -Math.sin(angle)
						const dz = -Math.cos(angle)

						const near1 = sampleLoaded(wx + dx * 100, wz + dz * 100)
						const near2 = sampleLoaded(wx + dx * 240, wz + dz * 240)
						const mid1 = sampleLoaded(wx + dx * 600, wz + dz * 600)
						const mid2 = sampleLoaded(wx + dx * 1250, wz + dz * 1250)
						if (near1 === null || near2 === null || mid1 === null || mid2 === null) continue
						if (near1 > camNormH - 0.004 || near2 > camNormH - 0.002 || mid1 > camNormH + 0.012) continue

						const fgTree1 = sampleLoaded(wx + dx * 120, wz + dz * 120, 3) ?? 0
						const fgTree2 = sampleLoaded(wx + dx * 250, wz + dz * 250, 3) ?? 0
						const fgGrass = sampleLoaded(wx + dx * 160, wz + dz * 160, 2) ?? 0
						const fgForestScore =
							Math.max(0, fgTree1 - 0.50) * 11.0 +
							Math.max(0, fgTree2 - 0.50) * 9.0 +
							fgGrass * 3.0

						let farPeakH = waterHeight
						const f1 = sampleLoaded(wx + dx * 2100, wz + dz * 2100)
						const f2 = sampleLoaded(wx + dx * 3200, wz + dz * 3200)
						const f3 = sampleLoaded(wx + dx * 4400, wz + dz * 4400)
						if (f1 !== null && f1 > farPeakH) farPeakH = f1
						if (f2 !== null && f2 > farPeakH) farPeakH = f2
						if (f3 !== null && f3 > farPeakH) farPeakH = f3

						const peakProminence = Math.max(0, farPeakH - waterHeight - 0.055)
						const crossLight = 1.0 - Math.abs(dx * sx + dz * sz - 0.35) * 0.85
						const dirScore =
							fgForestScore +
							Math.max(0, centerH - near2) * 18.0 +
							((mid1 < waterHeight ? 1 : 0) + (mid2 < waterHeight ? 1 : 0)) * 5.8 +
							peakProminence * 36.0 +
							crossLight * 2.2

						if (dirScore > bestDirScore) {
							bestDirScore = dirScore
							bestYaw = angle
							bestPitch = peakProminence > 0.07 ? -0.085 : -0.11
						}
					}

					if (bestDirScore <= -100) continue
					candidates.push({
						score: baseScore + bestDirScore,
						x: wx,
						y: Math.max(centerH, waterHeight) * hScale + 64,
						z: wz,
						yaw: bestYaw,
						pitch: bestPitch,
					})
				}
			}
		}

		if (candidates.length === 0) return null
		candidates.sort((a, b) => b.score - a.score)

		const distinct = []
		for (const c of candidates) {
			if (distinct.every((k) => (c.x - k.x) ** 2 + (c.z - k.z) ** 2 >= 700 * 700)) {
				distinct.push(c)
				if (distinct.length >= 8) break
			}
		}

		const pickIdx = cycle ? scenicCycleIndexRef.current % distinct.length : 0
		scenicCycleIndexRef.current = (pickIdx + 1) % distinct.length
		return distinct[pickIdx]
	}, [getEntryForWorld])

	return {
		rootEntriesRef: cacheRef,
		rootEntriesByIdRef: cacheByIdRef,
		heightAtlasTexture: infra.heightAtlas.texture,
		normalAtlasTexture: infra.normalAtlas.texture,
		detailTexture: infra.detailRt.texture,
		macroShadowTexture: infra.macroShadowRt?.texture ?? null,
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
