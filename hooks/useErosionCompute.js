import { useMemo, useEffect, useState, useCallback, useRef } from 'react'
import { useThree, useFrame } from '@react-three/fiber'
import { useShallow } from 'zustand/react/shallow'
import {
	WebGLRenderTarget,
	ShaderMaterial,
	FloatType,
	LinearFilter,
	RepeatWrapping,
	ClampToEdgeWrapping,
	RGBAFormat,
	Vector3,
} from 'three'

import useTerrainStore from '../store/terrainStore'
import { BUFFER_SIZE } from '../config/renderer'
import { selectErosionParams, syncErosionUniforms, createQuadRenderer, quadVert, buildShader } from '../utils/terrain/erosionShared'
import detailFrag from '../shaders/erosion/detail.frag.glsl?raw'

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

	const activeHeightTargetIndexRef = useRef(0)
	const [activeHeightmapTexture, setActiveHeightmapTexture] = useState(null)

	// Coverage window: origin + size define the world region the heightmap covers
	const coverageSize = rootSize * (2 * viewRange + 1)
	const snapGrid = rootSize

	const getCoverageOriginForCamera = useCallback(
		(worldX, worldZ) => {
			const centerRootX = Math.floor(worldX / snapGrid)
			const centerRootZ = Math.floor(worldZ / snapGrid)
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
		const heightmapRtOptions = {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: ClampToEdgeWrapping,
			wrapT: ClampToEdgeWrapping,
			format: RGBAFormat,
			type: FloatType,
		}
		const detailRtOptions = {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: RepeatWrapping,
			wrapT: RepeatWrapping,
			format: RGBAFormat,
			type: FloatType,
		}
		const heightRtA = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, heightmapRtOptions)
		const heightRtB = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, heightmapRtOptions)
		const detailRt = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, detailRtOptions)

		const quad = createQuadRenderer(BUFFER_SIZE)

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
			heightTargets: [heightRtA, heightRtB],
			detailRt,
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
	useEffect(() => {
		const { heightTargets, material, scene, camera, mesh } = infra
		const u = material.uniforms
		const nextTargetIndex = 1 - activeHeightTargetIndexRef.current
		const nextTarget = heightTargets[nextTargetIndex]

		// Sync all erosion uniforms from shared mapping
		syncErosionUniforms(u, params)

		// Set coverage uniforms
		u.u_coverageOrigin.value.set(requestedCoverageOrigin[0], requestedCoverageOrigin[1])
		u.u_coverageSize.value = coverageSize
		u.u_terrainSize.value = terrainSize

		// Render erosion heightmap
		mesh.material = material
		gl.setRenderTarget(nextTarget)
		gl.render(scene, camera)
		gl.setRenderTarget(null)

		activeHeightTargetIndexRef.current = nextTargetIndex
		setActiveHeightmapTexture((prevTexture) => (prevTexture === nextTarget.texture ? prevTexture : nextTarget.texture))
		setActiveCoverageOrigin((prevOrigin) => {
			if (prevOrigin[0] === requestedCoverageOrigin[0] && prevOrigin[1] === requestedCoverageOrigin[1]) {
				return prevOrigin
			}
			return [requestedCoverageOrigin[0], requestedCoverageOrigin[1]]
		})
	}, [params, requestedCoverageOrigin, coverageSize, terrainSize, gl, infra])

	return {
		heightmapTexture: activeHeightmapTexture,
		detailTexture: infra.detailRt.texture,
		coverageOrigin: activeCoverageOrigin,
		coverageSize,
	}
}

export default useErosionCompute
