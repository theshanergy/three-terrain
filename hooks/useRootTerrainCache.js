import { useMemo, useEffect, useState, useCallback, useRef } from 'react'
import { useThree, useFrame } from '@react-three/fiber'
import { useShallow } from 'zustand/react/shallow'
import {
	WebGLRenderTarget,
	FloatType,
	LinearFilter,
	ClampToEdgeWrapping,
	RGBAFormat,
} from 'three'

import useTerrainStore from '../store/terrainStore'
import { ROOT_BLEND_MAP_SIZE } from '../config/renderer'
import { getRootKeyForWorld } from '../utils/terrain/quadtree'
import { selectErosionParams, syncErosionUniforms, createQuadRenderer, samplePixelBilinear } from '../utils/terrain/erosionShared'

// Max root tiles to render + readback per frame to avoid blocking the main thread.
const ROOTS_PER_FRAME = 4

function createRootTarget() {
	const target = new WebGLRenderTarget(ROOT_BLEND_MAP_SIZE, ROOT_BLEND_MAP_SIZE, {
		minFilter: LinearFilter,
		magFilter: LinearFilter,
		wrapS: ClampToEdgeWrapping,
		wrapT: ClampToEdgeWrapping,
		format: RGBAFormat,
		type: FloatType,
	})
	target.texture.generateMipmaps = false
	return target
}

function getRootSampleWindow(rootOrigin, rootSize) {
	const texelWorldSize = rootSize / (ROOT_BLEND_MAP_SIZE - 1)
	return {
		sampleOrigin: [rootOrigin[0] - texelWorldSize * 0.5, rootOrigin[1] - texelWorldSize * 0.5],
		sampleSize: rootSize + texelWorldSize,
	}
}

function sampleRootPixels(entry, worldX, worldZ, channelIndex) {
	return samplePixelBilinear(entry.pixels, ROOT_BLEND_MAP_SIZE, entry.sampleOrigin, entry.sampleSize, worldX, worldZ, channelIndex)
}

const useRootTerrainCache = (activeRoots) => {
	const { gl, camera } = useThree()
	const params = useTerrainStore(useShallow(selectErosionParams))
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const rootSize = useTerrainStore((state) => state.rootSize)
	const cacheRef = useRef(new Map())
	const [cacheVersion, setCacheVersion] = useState(0)
	const paramsVersionRef = useRef(0)
	const renderQueueRef = useRef([])
	const queueParamsRef = useRef(null)
	// Async readback bookkeeping: latest token per key (stale resolves are
	// dropped), the active key set (evicted keys dispose their orphaned
	// targets on resolve) and an unmount flag.
	const pendingTokensRef = useRef(new Map())
	const activeKeysRef = useRef(new Set())
	const unmountedRef = useRef(false)

	const infra = useMemo(() => createQuadRenderer(ROOT_BLEND_MAP_SIZE), [])

	useEffect(() => {
		return () => {
			unmountedRef.current = true
			for (const entry of cacheRef.current.values()) {
				entry.target.dispose()
			}
			cacheRef.current.clear()
			infra.mesh.removeFromParent()
			infra.geometry.dispose()
			infra.material.dispose()
		}
	}, [infra])

	useEffect(() => {
		paramsVersionRef.current += 1
	}, [params, terrainSize])

	// When activeRoots or params change, evict stale entries and rebuild the render queue
	// sorted by distance from camera so nearby terrain builds first.
	useEffect(() => {
		let changed = false
		const activeKeys = new Set(activeRoots.map((root) => root.key))
		activeKeysRef.current = activeKeys
		const paramsVersion = paramsVersionRef.current

		for (const [key, entry] of cacheRef.current) {
			if (!activeKeys.has(key)) {
				entry.target.dispose()
				cacheRef.current.delete(key)
				changed = true
			}
		}

		// Build queue of roots that need rendering
		const queue = []
		for (const root of activeRoots) {
			const existing = cacheRef.current.get(root.key)
			const { sampleOrigin, sampleSize } = getRootSampleWindow(root.origin, root.size)
			const needsRender =
				!existing ||
				existing.paramsVersion !== paramsVersion ||
				existing.size !== root.size ||
				existing.origin[0] !== root.origin[0] ||
				existing.origin[1] !== root.origin[1] ||
				existing.sampleOrigin[0] !== sampleOrigin[0] ||
				existing.sampleOrigin[1] !== sampleOrigin[1] ||
				existing.sampleSize !== sampleSize

			if (needsRender) {
				queue.push({ root, sampleOrigin, sampleSize })
			}
		}

		// Sort nearest-first so close terrain appears before distant tiles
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
		queueParamsRef.current = { params, terrainSize }

		if (changed) {
			setCacheVersion((version) => version + 1)
		}
	}, [activeRoots, gl, infra, params, terrainSize, camera])

	// Process a batch of queued root tiles each frame instead of all at once.
	useFrame(() => {
		const queue = renderQueueRef.current
		if (queue.length === 0) return

		const batch = queue.splice(0, ROOTS_PER_FRAME)
		const qp = queueParamsRef.current
		const paramsVersion = paramsVersionRef.current
		const uniforms = infra.material.uniforms
		syncErosionUniforms(uniforms, qp.params)
		uniforms.u_terrainSize.value = qp.terrainSize

		for (const { root, sampleOrigin, sampleSize } of batch) {
			const existing = cacheRef.current.get(root.key)
			const target = existing?.target ?? createRootTarget()
			// Fresh buffer per readback: the in-flight readback must not mutate
			// pixels that consumers of the current entry may still be sampling.
			const pixels = new Float32Array(ROOT_BLEND_MAP_SIZE * ROOT_BLEND_MAP_SIZE * 4)
			uniforms.u_coverageOrigin.value.set(sampleOrigin[0], sampleOrigin[1])
			uniforms.u_coverageSize.value = sampleSize

			gl.setRenderTarget(target)
			gl.render(infra.scene, infra.camera)
			gl.setRenderTarget(null)

			const entry = {
				key: root.key,
				target,
				texture: target.texture,
				origin: [root.origin[0], root.origin[1]],
				size: root.size,
				sampleOrigin,
				sampleSize,
				pixels,
				paramsVersion,
			}

			// Read back asynchronously (PBO + fence) instead of stalling the
			// frame on a GPU sync. The entry is committed when pixels arrive so
			// consumers never observe a texture/pixels mismatch.
			const token = (pendingTokensRef.current.get(root.key) ?? 0) + 1
			pendingTokensRef.current.set(root.key, token)
			gl.readRenderTargetPixelsAsync(target, 0, 0, ROOT_BLEND_MAP_SIZE, ROOT_BLEND_MAP_SIZE, pixels)
				.then(() => {
					if (pendingTokensRef.current.get(root.key) !== token) return
					pendingTokensRef.current.delete(root.key)
					const orphaned = unmountedRef.current || !activeKeysRef.current.has(root.key)
					if (orphaned) {
						if (!cacheRef.current.has(root.key)) target.dispose()
						return
					}
					cacheRef.current.set(root.key, entry)
					setCacheVersion((version) => version + 1)
				})
				.catch(() => {
					pendingTokensRef.current.delete(root.key)
				})
		}
	})

	const sampleChannel = useCallback((worldX, worldZ, channelIndex) => {
		const key = getRootKeyForWorld(worldX, worldZ, rootSize)
		let entry = cacheRef.current.get(key)

		// Root boundaries belong to the next root over, but every root's sample
		// window is padded by half a texel beyond its edges. When the owning
		// root hasn't been cached yet (streaming order is not deterministic),
		// serve near-boundary points from a cached neighbour instead of
		// returning 0 — otherwise tile edge vertices collapse to height 0 and
		// the broken geometry is cached, leaving permanent slivers along root
		// seams.
		if (!entry) {
			const halfTexel = rootSize / (ROOT_BLEND_MAP_SIZE - 1) * 0.5
			const localX = worldX - Math.floor(worldX / rootSize) * rootSize
			const localZ = worldZ - Math.floor(worldZ / rootSize) * rootSize
			const xSteps = [0]
			const zSteps = [0]
			if (localX <= halfTexel) xSteps.push(-rootSize)
			else if (localX >= rootSize - halfTexel) xSteps.push(rootSize)
			if (localZ <= halfTexel) zSteps.push(-rootSize)
			else if (localZ >= rootSize - halfTexel) zSteps.push(rootSize)

			for (const sx of xSteps) {
				for (const sz of zSteps) {
					if (sx === 0 && sz === 0) continue
					const neighbour = cacheRef.current.get(getRootKeyForWorld(worldX + sx, worldZ + sz, rootSize))
					if (neighbour) {
						entry = neighbour
						break
					}
				}
				if (entry) break
			}
		}

		if (!entry) return 0
		return sampleRootPixels(entry, worldX, worldZ, channelIndex)
	}, [rootSize])

	const sampleHeight = useCallback((worldX, worldZ) => sampleChannel(worldX, worldZ, 0), [sampleChannel])

	const rootEntries = useMemo(() => new Map(cacheRef.current), [cacheVersion])

	return {
		rootEntries,
		sampleHeight,
		sampleChannel,
		computeVersion: cacheVersion,
		paramsVersion: paramsVersionRef.current,
	}
}

export default useRootTerrainCache
