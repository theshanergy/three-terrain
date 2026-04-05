import { useMemo, useEffect, useState, useCallback, useRef } from 'react'
import { useThree } from '@react-three/fiber'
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
	const gl = useThree((state) => state.gl)
	const params = useTerrainStore(useShallow(selectErosionParams))
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const rootSize = useTerrainStore((state) => state.rootSize)
	const cacheRef = useRef(new Map())
	const [cacheVersion, setCacheVersion] = useState(0)
	const paramsVersionRef = useRef(0)

	const infra = useMemo(() => createQuadRenderer(ROOT_BLEND_MAP_SIZE), [])

	useEffect(() => {
		return () => {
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

	useEffect(() => {
		let changed = false
		const activeKeys = new Set(activeRoots.map((root) => root.key))
		const paramsVersion = paramsVersionRef.current

		for (const [key, entry] of cacheRef.current) {
			if (!activeKeys.has(key)) {
				entry.target.dispose()
				cacheRef.current.delete(key)
				changed = true
			}
		}

		const uniforms = infra.material.uniforms
		syncErosionUniforms(uniforms, params)
		uniforms.u_terrainSize.value = terrainSize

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
				const target = existing?.target ?? createRootTarget()
				const pixels = existing?.pixels ?? new Float32Array(ROOT_BLEND_MAP_SIZE * ROOT_BLEND_MAP_SIZE * 4)
				uniforms.u_coverageOrigin.value.set(sampleOrigin[0], sampleOrigin[1])
				uniforms.u_coverageSize.value = sampleSize

				gl.setRenderTarget(target)
				gl.render(infra.scene, infra.camera)
				gl.setRenderTarget(null)
				gl.readRenderTargetPixels(target, 0, 0, ROOT_BLEND_MAP_SIZE, ROOT_BLEND_MAP_SIZE, pixels)

				cacheRef.current.set(root.key, {
					key: root.key,
					target,
					texture: target.texture,
					origin: [root.origin[0], root.origin[1]],
					size: root.size,
					sampleOrigin,
					sampleSize,
					pixels,
					paramsVersion,
				})
				changed = true
			}
		}

		if (changed) {
			setCacheVersion((version) => version + 1)
		}
	}, [activeRoots, gl, infra, params, terrainSize])

	const sampleChannel = useCallback((worldX, worldZ, channelIndex) => {
		const key = getRootKeyForWorld(worldX, worldZ, rootSize)
		const entry = cacheRef.current.get(key)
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
