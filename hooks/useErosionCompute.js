import { useMemo, useEffect, useState, useCallback } from 'react'
import { useThree } from '@react-three/fiber'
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
	RGBAFormat,
	Vector3,
} from 'three'

import useTerrainStore from '../store/terrainStore'
import commonGlsl from '../shaders/erosion/common.glsl?raw'
import heightmapFrag from '../shaders/erosion/heightmap.frag.glsl?raw'
import detailFrag from '../shaders/erosion/detail.frag.glsl?raw'

const BUFFER_SIZE = 1024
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
 */
const useErosionCompute = () => {
	const gl = useThree((state) => state.gl)
	const params = useTerrainStore(useShallow(selectErosionParams))
	const terrainSize = useTerrainStore((state) => state.terrainSize)
	const terrainHeightScale = useTerrainStore((state) => state.terrainHeightScale)

	const [computeVersion, setComputeVersion] = useState(0)
	const cpuDataRef = { current: null }

	// Stable ref for CPU data (survives across renders)
	const [cpuDataHolder] = useState(() => ({ data: null }))
	cpuDataRef.current = cpuDataHolder

	// Create GPU infrastructure (once)
	const infra = useMemo(() => {
		const rtOptions = {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: RepeatWrapping,
			wrapT: RepeatWrapping,
			format: RGBAFormat,
			type: FloatType,
		}
		const rtA = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, rtOptions)
		const rtB = new WebGLRenderTarget(BUFFER_SIZE, BUFFER_SIZE, rtOptions)
		const iResolution = new Vector3(BUFFER_SIZE, BUFFER_SIZE, 1)

		const heightmapMaterial = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: buildShader(heightmapFrag),
			uniforms: {
				iResolution: { value: iResolution },
				u_erosionScale: { value: 0.15 },
				u_erosionStrength: { value: 0.22 },
				u_erosionGullyWeight: { value: 0.5 },
				u_erosionDetail: { value: 1.5 },
				u_ridgeRounding: { value: 0.1 },
				u_creaseRounding: { value: 0.0 },
				u_roundingInitMult: { value: 0.1 },
				u_roundingOctaveMult: { value: 2.0 },
				u_onsetInitial: { value: 1.25 },
				u_onsetOctave: { value: 1.25 },
				u_onsetRidgeInitial: { value: 2.8 },
				u_onsetRidgeOctave: { value: 1.5 },
				u_assumedSlopeValue: { value: 0.7 },
				u_assumedSlopeAmount: { value: 1.0 },
				u_cellScale: { value: 0.7 },
				u_normalization: { value: 0.5 },
				u_octaves: { value: 5 },
				u_lacunarity: { value: 2.0 },
				u_gain: { value: 0.5 },
				u_heightOffset: { value: -0.65 },
				u_heightOffsetPreserve: { value: 0.0 },
				u_heightFrequency: { value: 3.0 },
				u_heightAmp: { value: 0.125 },
				u_heightOctaves: { value: 3 },
				u_heightLacunarity: { value: 2.0 },
				u_heightGain: { value: 0.1 },
				u_waterHeight: { value: 0.36 },
				u_grassHeight: { value: 0.465 },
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

	// Compute heightmap when erosion params change
	useEffect(() => {
		const { rtA, rtB, heightmapMaterial, detailMaterial, scene, camera, mesh } = infra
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

		// Render detail noise (Buffer B) - static per resolution
		mesh.material = detailMaterial
		gl.setRenderTarget(rtB)
		gl.render(scene, camera)

		// Render erosion heightmap (Buffer A)
		mesh.material = heightmapMaterial
		gl.setRenderTarget(rtA)
		gl.render(scene, camera)

		// Restore default render target
		gl.setRenderTarget(null)

		// CPU readback for terrain height queries (camera collision, vegetation, geometry)
		const pixels = new Float32Array(BUFFER_SIZE * BUFFER_SIZE * 4)
		gl.readRenderTargetPixels(rtA, 0, 0, BUFFER_SIZE, BUFFER_SIZE, pixels)
		cpuDataHolder.data = pixels

		// Signal that new data is available
		setComputeVersion((v) => v + 1)
	}, [params, gl, infra, cpuDataHolder])

	// CPU height sampling with bilinear interpolation
	const sampleHeight = useCallback(
		(worldX, worldZ) => {
			const data = cpuDataHolder.data
			if (!data) return 0

			// Map world coords to tiling UV [0, 1] using modulo so terrain repeats
			const u = (((worldX / terrainSize + 0.5) % 1) + 1) % 1
			const v = (((worldZ / terrainSize + 0.5) % 1) + 1) % 1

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
		[terrainSize, cpuDataHolder]
	)

	return {
		heightmapTexture: infra.rtA.texture,
		detailTexture: infra.rtB.texture,
		sampleHeight,
		computeVersion,
		bufferSize: BUFFER_SIZE,
	}
}

export default useErosionCompute
