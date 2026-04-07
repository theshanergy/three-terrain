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
	Vector2,
	Vector3,
} from 'three'

import useTerrainStore from '../store/terrainStore'
import { BUFFER_SIZE } from '../config/renderer'
import { selectErosionParams, syncErosionUniforms, createQuadRenderer, quadVert, buildShader } from '../utils/terrain/erosionShared'
import { getWorldRootGridCoords } from '../utils/terrain/quadtree'
import detailFrag from '../shaders/erosion/detail.frag.glsl?raw'
import normalFrag from '../shaders/erosion/normal.frag.glsl?raw'

// Shared base options for both render targets — only wrap mode differs.
const BASE_RT_OPTIONS = {
	minFilter: LinearFilter,
	magFilter: LinearFilter,
	format: RGBAFormat,
	type: FloatType,
}
const HEIGHTMAP_RT_OPTIONS = { ...BASE_RT_OPTIONS, wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping }
const DETAIL_RT_OPTIONS = { ...BASE_RT_OPTIONS, wrapS: RepeatWrapping, wrapT: RepeatWrapping }
const NORMAL_RT_OPTIONS = { minFilter: LinearFilter, magFilter: LinearFilter, format: RGBAFormat, type: HalfFloatType, wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping }

/**
 * GPU erosion compute hook for the grass system's sliding-window heightmap.
 * Renders erosion heightmap and detail noise to render targets.
 * The heightmap covers a sliding coverage window centered on the camera,
 * producing non-repeating, deterministic terrain at any world position.
 */
const useErosionCompute = () => {
	const gl = useThree((state) => state.gl)
	const camera = useThree((state) => state.camera)
	const params = useTerrainStore(useShallow(selectErosionParams))
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const rootSize = useTerrainStore((state) => state.rootSize)
	const viewRange = useTerrainStore((state) => state.viewRange)

	const [activeHeightmapTexture, setActiveHeightmapTexture] = useState(null)
	const [activeNormalTexture, setActiveNormalTexture] = useState(null)

	// Coverage window: origin + size define the world region the heightmap covers
	const coverageSize = rootSize * (2 * viewRange + 1)
	const snapGrid = rootSize

	const getCoverageOriginForCamera = useCallback(
		(worldX, worldZ) => {
			const { x: centerRootX, z: centerRootZ } = getWorldRootGridCoords(worldX, worldZ, snapGrid)
			return [
				(centerRootX - viewRange) * snapGrid,
				(centerRootZ - viewRange) * snapGrid,
			]
		},
		[snapGrid, viewRange]
	)

	// Compute initial coverage origin from camera position
	const [requestedCoverageOrigin, setRequestedCoverageOrigin] = useState(() => getCoverageOriginForCamera(camera.position.x, camera.position.z))
	const [activeCoverageOrigin, setActiveCoverageOrigin] = useState(() => getCoverageOriginForCamera(camera.position.x, camera.position.z))

	// Track coverage shifts from camera movement
	const requestedOriginRef = useRef(requestedCoverageOrigin)
	useFrame(() => {
		const [newOriginX, newOriginZ] = getCoverageOriginForCamera(camera.position.x, camera.position.z)
		if (newOriginX === requestedOriginRef.current[0] && newOriginZ === requestedOriginRef.current[1]) return
		const next = [newOriginX, newOriginZ]
		requestedOriginRef.current = next
		setRequestedCoverageOrigin(next)
	})

	// Create GPU infrastructure (once)
	const infra = useMemo(() => {
		const heightRt = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, HEIGHTMAP_RT_OPTIONS)
		const normalRt = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, NORMAL_RT_OPTIONS)
		const detailRt = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, DETAIL_RT_OPTIONS)

		const quad = createQuadRenderer(BUFFER_SIZE)

		const normalMaterial = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: normalFrag,
			uniforms: {
				uHeightmap: { value: heightRt.texture },
				uHeightScale: { value: 1.0 },
				uCoverageSize: { value: 1.0 },
				iResolution: { value: new Vector2(BUFFER_SIZE, BUFFER_SIZE) },
			},
			depthTest: false,
			depthWrite: false,
		})

		const detailMaterial = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: buildShader(detailFrag),
			uniforms: {
				iResolution: { value: new Vector3(BUFFER_SIZE, BUFFER_SIZE, 1) },
			},
			depthTest: false,
			depthWrite: false,
		})

		return {
			heightRt,
			normalRt,
			detailRt,
			normalMaterial,
			detailMaterial,
			...quad,
		}
	}, [])

	// Render detail noise once (static, tiling — imperceptible repeat at terrainSize)
	const detailRendered = useRef(false)
	useEffect(() => {
		if (detailRendered.current) return
		const { detailRt, detailMaterial, scene, camera, mesh } = infra
		mesh.material = detailMaterial
		gl.setRenderTarget(detailRt)
		gl.render(scene, camera)
		gl.setRenderTarget(null)
		detailRendered.current = true
	}, [gl, infra])

	// Compute heightmap when erosion params or coverage change
	const terrainHeightScale = useTerrainStore((state) => state.terrainHeightScale)
	useEffect(() => {
		const { heightRt, normalRt, normalMaterial, material, scene, camera, mesh } = infra
		const u = material.uniforms

		// Sync all erosion uniforms from shared mapping
		syncErosionUniforms(u, params)

		// Set coverage uniforms
		u.u_coverageOrigin.value.set(requestedCoverageOrigin[0], requestedCoverageOrigin[1])
		u.u_coverageSize.value = coverageSize
		u.u_terrainSize.value = terrainSize

		// Pass 1: Render erosion heightmap
		mesh.material = material
		gl.setRenderTarget(heightRt)
		gl.render(scene, camera)

		// Pass 2: Bake normal map from heightmap (single read vs 4× central differences)
		normalMaterial.uniforms.uHeightScale.value = terrainHeightScale
		normalMaterial.uniforms.uCoverageSize.value = coverageSize
		mesh.material = normalMaterial
		gl.setRenderTarget(normalRt)
		gl.render(scene, camera)

		gl.setRenderTarget(null)

		setActiveHeightmapTexture((prev) => prev ?? heightRt.texture)
		setActiveNormalTexture((prev) => prev ?? normalRt.texture)
		setActiveCoverageOrigin((prevOrigin) => {
			if (prevOrigin[0] === requestedCoverageOrigin[0] && prevOrigin[1] === requestedCoverageOrigin[1]) {
				return prevOrigin
			}
			return [requestedCoverageOrigin[0], requestedCoverageOrigin[1]]
		})
	}, [params, requestedCoverageOrigin, coverageSize, terrainSize, terrainHeightScale, gl, infra])

	return {
		heightmapTexture: activeHeightmapTexture,
		normalTexture: activeNormalTexture,
		detailTexture: infra.detailRt.texture,
		coverageOrigin: activeCoverageOrigin,
		coverageSize,
	}
}

export default useErosionCompute
