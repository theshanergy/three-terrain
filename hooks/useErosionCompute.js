import { useMemo, useEffect, useState, useCallback, useRef } from 'react'
import { useThree, useFrame } from '@react-three/fiber'
import { useShallow } from 'zustand/react/shallow'
import {
	WebGLRenderTarget,
	ShaderMaterial,
	PlaneGeometry,
	Scene,
	OrthographicCamera,
	Mesh,
	FloatType,
	LinearFilter,
	RepeatWrapping,
	ClampToEdgeWrapping,
	RGBAFormat,
	Vector3,
	Vector2,
} from 'three'

import useTerrainStore from '../store/terrainStore'
import { BUFFER_SIZE, TERRAIN_DEFAULTS } from '../config/terrain'
import commonGlsl from '../shaders/erosion/common.glsl?raw'
import heightmapFrag from '../shaders/erosion/heightmap.frag.glsl?raw'
import detailFrag from '../shaders/erosion/detail.frag.glsl?raw'
const quadVert = `void main() { gl_Position = vec4(position, 1.0); }`

function buildShader(source) {
	return source.replace('COMMON_CODE', commonGlsl)
}

const selectErosionParams = (state) => ({
	erosionScale: state.erosionScale,
	erosionStrength: state.erosionStrength,
	erosionGullyWeight: state.erosionGullyWeight,
	erosionDetail: state.erosionDetail,
	ridgeRounding: state.ridgeRounding,
	creaseRounding: state.creaseRounding,
	roundingInitMult: state.roundingInitMult,
	roundingOctaveMult: state.roundingOctaveMult,
	onsetInitial: state.onsetInitial,
	onsetOctave: state.onsetOctave,
	onsetRidgeInitial: state.onsetRidgeInitial,
	onsetRidgeOctave: state.onsetRidgeOctave,
	assumedSlopeValue: state.assumedSlopeValue,
	assumedSlopeAmount: state.assumedSlopeAmount,
	cellScale: state.cellScale,
	normalization: state.normalization,
	erosionOctaves: state.erosionOctaves,
	erosionLacunarity: state.erosionLacunarity,
	erosionGain: state.erosionGain,
	heightOffset: state.heightOffset,
	heightOffsetPreserve: state.heightOffsetPreserve,
	heightFrequency: state.heightFrequency,
	heightAmp: state.heightAmp,
	heightOctaves: state.heightOctaves,
	heightLacunarity: state.heightLacunarity,
	heightGain: state.heightGain,
	waterHeight: state.waterHeight,
	grassHeight: state.grassHeight,
})

/**
 * GPU erosion compute hook.
 * Renders erosion heightmap and detail noise to render targets,
 * then reads back the heightmap to CPU for terrain queries.
 *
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

	const [computeVersion, setComputeVersion] = useState(0)
	// Increments only when erosion params or terrainSize change — not on coverage shifts.
	// Used by vegetation to skip regeneration when only the camera has moved.
	const [paramsVersion, setParamsVersion] = useState(0)

	// Mutable ref for CPU data — stores origin + size alongside pixels
	// so sampleHeight always maps world coords against the matching buffer.
	const cpuDataRef = useRef({ data: null, origin: null, size: 1 })

	// Reusable pixel buffer — avoids a 16 MB allocation on every coverage shift.
	const pixelBufferRef = useRef(null)

	// Coverage window: origin + size define the world region the heightmap covers
	const coverageSize = rootSize * (2 * viewRange + 1)
	const snapGrid = rootSize

	// Compute initial coverage origin from camera position
	const [coverageOrigin, setCoverageOrigin] = useState(() => {
		const halfCoverage = coverageSize / 2
		return [
			Math.floor((camera.position.x - halfCoverage) / snapGrid) * snapGrid,
			Math.floor((camera.position.z - halfCoverage) / snapGrid) * snapGrid,
		]
	})

	// Track coverage shifts from camera movement
	useFrame(() => {
		const halfCoverage = coverageSize / 2
		const newOriginX = Math.floor((camera.position.x - halfCoverage) / snapGrid) * snapGrid
		const newOriginZ = Math.floor((camera.position.z - halfCoverage) / snapGrid) * snapGrid
		if (newOriginX !== coverageOrigin[0] || newOriginZ !== coverageOrigin[1]) {
			setCoverageOrigin([newOriginX, newOriginZ])
		}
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
		const rtA = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, heightmapRtOptions)
		const rtB = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, detailRtOptions)
		const iResolution = new Vector3(BUFFER_SIZE, BUFFER_SIZE, 1)

		const heightmapMaterial = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: buildShader(heightmapFrag),
			uniforms: {
				iResolution: { value: iResolution },
				u_erosionScale: { value: TERRAIN_DEFAULTS.erosionScale },
				u_erosionStrength: { value: TERRAIN_DEFAULTS.erosionStrength },
				u_erosionGullyWeight: { value: TERRAIN_DEFAULTS.erosionGullyWeight },
				u_erosionDetail: { value: TERRAIN_DEFAULTS.erosionDetail },
				u_ridgeRounding: { value: TERRAIN_DEFAULTS.ridgeRounding },
				u_creaseRounding: { value: TERRAIN_DEFAULTS.creaseRounding },
				u_roundingInitMult: { value: TERRAIN_DEFAULTS.roundingInitMult },
				u_roundingOctaveMult: { value: TERRAIN_DEFAULTS.roundingOctaveMult },
				u_onsetInitial: { value: TERRAIN_DEFAULTS.onsetInitial },
				u_onsetOctave: { value: TERRAIN_DEFAULTS.onsetOctave },
				u_onsetRidgeInitial: { value: TERRAIN_DEFAULTS.onsetRidgeInitial },
				u_onsetRidgeOctave: { value: TERRAIN_DEFAULTS.onsetRidgeOctave },
				u_assumedSlopeValue: { value: TERRAIN_DEFAULTS.assumedSlopeValue },
				u_assumedSlopeAmount: { value: TERRAIN_DEFAULTS.assumedSlopeAmount },
				u_cellScale: { value: TERRAIN_DEFAULTS.cellScale },
				u_normalization: { value: TERRAIN_DEFAULTS.normalization },
				u_octaves: { value: TERRAIN_DEFAULTS.erosionOctaves },
				u_lacunarity: { value: TERRAIN_DEFAULTS.erosionLacunarity },
				u_gain: { value: TERRAIN_DEFAULTS.erosionGain },
				u_heightOffset: { value: TERRAIN_DEFAULTS.heightOffset },
				u_heightOffsetPreserve: { value: TERRAIN_DEFAULTS.heightOffsetPreserve },
				u_heightFrequency: { value: TERRAIN_DEFAULTS.heightFrequency },
				u_heightAmp: { value: TERRAIN_DEFAULTS.heightAmp },
				u_heightOctaves: { value: TERRAIN_DEFAULTS.heightOctaves },
				u_heightLacunarity: { value: TERRAIN_DEFAULTS.heightLacunarity },
				u_heightGain: { value: TERRAIN_DEFAULTS.heightGain },
				u_waterHeight: { value: TERRAIN_DEFAULTS.waterHeight },
				u_grassHeight: { value: TERRAIN_DEFAULTS.grassHeight },
				// Coverage uniforms
				u_coverageOrigin: { value: new Vector2(0, 0) },
				u_coverageSize: { value: 1.0 },
				u_terrainSize: { value: TERRAIN_DEFAULTS.terrainSize },
			},
			depthTest: false,
			depthWrite: false,
		})

		const detailMaterial = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: buildShader(detailFrag),
			uniforms: {
				iResolution: { value: iResolution },
			},
			depthTest: false,
			depthWrite: false,
		})

		const scene = new Scene()
		const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
		const geometry = new PlaneGeometry(2, 2)
		const mesh = new Mesh(geometry, heightmapMaterial)
		scene.add(mesh)

		return { rtA, rtB, heightmapMaterial, detailMaterial, scene, camera, mesh }
	}, [])

	// Render detail noise once (static, tiling — imperceptible repeat at terrainSize)
	const detailRendered = useRef(false)
	useEffect(() => {
		if (detailRendered.current) return
		const { rtB, detailMaterial, scene, camera, mesh } = infra
		mesh.material = detailMaterial
		gl.setRenderTarget(rtB)
		gl.render(scene, camera)
		gl.setRenderTarget(null)
		detailRendered.current = true
	}, [gl, infra])

	// Compute heightmap when erosion params or coverage change
	useEffect(() => {
		const { rtA, heightmapMaterial, scene, camera, mesh } = infra
		const u = heightmapMaterial.uniforms

		// Sync all erosion uniforms
		u.u_erosionScale.value = params.erosionScale
		u.u_erosionStrength.value = params.erosionStrength
		u.u_erosionGullyWeight.value = params.erosionGullyWeight
		u.u_erosionDetail.value = params.erosionDetail
		u.u_ridgeRounding.value = params.ridgeRounding
		u.u_creaseRounding.value = params.creaseRounding
		u.u_roundingInitMult.value = params.roundingInitMult
		u.u_roundingOctaveMult.value = params.roundingOctaveMult
		u.u_onsetInitial.value = params.onsetInitial
		u.u_onsetOctave.value = params.onsetOctave
		u.u_onsetRidgeInitial.value = params.onsetRidgeInitial
		u.u_onsetRidgeOctave.value = params.onsetRidgeOctave
		u.u_assumedSlopeValue.value = params.assumedSlopeValue
		u.u_assumedSlopeAmount.value = params.assumedSlopeAmount
		u.u_cellScale.value = params.cellScale
		u.u_normalization.value = params.normalization
		u.u_octaves.value = params.erosionOctaves
		u.u_lacunarity.value = params.erosionLacunarity
		u.u_gain.value = params.erosionGain
		u.u_heightOffset.value = params.heightOffset
		u.u_heightOffsetPreserve.value = params.heightOffsetPreserve
		u.u_heightFrequency.value = params.heightFrequency
		u.u_heightAmp.value = params.heightAmp
		u.u_heightOctaves.value = params.heightOctaves
		u.u_heightLacunarity.value = params.heightLacunarity
		u.u_heightGain.value = params.heightGain
		u.u_waterHeight.value = params.waterHeight
		u.u_grassHeight.value = params.grassHeight

		// Set coverage uniforms
		u.u_coverageOrigin.value.set(coverageOrigin[0], coverageOrigin[1])
		u.u_coverageSize.value = coverageSize
		u.u_terrainSize.value = terrainSize

		// Render erosion heightmap
		mesh.material = heightmapMaterial
		gl.setRenderTarget(rtA)
		gl.render(scene, camera)

		// Restore default render target
		gl.setRenderTarget(null)

		// CPU readback for terrain height queries (camera collision, vegetation, geometry)
		if (!pixelBufferRef.current) {
			pixelBufferRef.current = new Float32Array(BUFFER_SIZE * BUFFER_SIZE * 4)
		}
		const pixels = pixelBufferRef.current
		gl.readRenderTargetPixels(rtA, 0, 0, BUFFER_SIZE, BUFFER_SIZE, pixels)
		cpuDataRef.current = { data: pixels, origin: [coverageOrigin[0], coverageOrigin[1]], size: coverageSize }

		// Signal that new data is available
		setComputeVersion((v) => v + 1)
	}, [params, coverageOrigin, coverageSize, terrainSize, gl, infra])

	// Track params-only changes separately from coverage shifts
	useEffect(() => {
		setParamsVersion((v) => v + 1)
	}, [params, terrainSize])

	// CPU height sampling with bilinear interpolation.
	// Reads origin/size from cpuDataHolder (set in the same effect as the pixel data)
	// so the UV mapping always matches the current buffer contents.
	const sampleHeight = useCallback(
		(worldX, worldZ) => {
			const { data, origin, size } = cpuDataRef.current
			if (!data || !origin) return 0

			// Map world coords to coverage UV, clamped to [0, 1]
			const u = Math.max(0, Math.min(1, (worldX - origin[0]) / size))
			const v = Math.max(0, Math.min(1, (worldZ - origin[1]) / size))

			// Map to pixel coordinates
			const px = u * (BUFFER_SIZE - 1)
			const py = v * (BUFFER_SIZE - 1)

			// Bilinear interpolation
			const ix = Math.floor(px)
			const iy = Math.floor(py)
			const fx = px - ix
			const fy = py - iy
			const ix1 = Math.min(ix + 1, BUFFER_SIZE - 1)
			const iy1 = Math.min(iy + 1, BUFFER_SIZE - 1)

			// Height is in R channel (index 0), 4 floats per pixel (RGBA)
			const h00 = data[(iy * BUFFER_SIZE + ix) * 4]
			const h10 = data[(iy * BUFFER_SIZE + ix1) * 4]
			const h01 = data[(iy1 * BUFFER_SIZE + ix) * 4]
			const h11 = data[(iy1 * BUFFER_SIZE + ix1) * 4]

			return h00 * (1 - fx) * (1 - fy) + h10 * fx * (1 - fy) + h01 * (1 - fx) * fy + h11 * fx * fy
		},
		[] // eslint-disable-line react-hooks/exhaustive-deps
	)

	return {
		heightmapTexture: infra.rtA.texture,
		detailTexture: infra.rtB.texture,
		sampleHeight,
		computeVersion,
		paramsVersion,
		bufferSize: BUFFER_SIZE,
		coverageOrigin,
		coverageSize,
	}
}

export default useErosionCompute
