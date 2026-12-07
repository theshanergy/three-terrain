// Shared erosion compute infrastructure for the unified GPU Root Terrain Atlas.

import {
	ShaderMaterial,
	PlaneGeometry,
	Scene,
	OrthographicCamera,
	Mesh,
	Vector3,
	Vector2,
} from 'three'

import { TERRAIN_DEFAULTS } from '../../config/terrain'
import commonGlsl from '../../shaders/erosion/common.glsl?raw'
import climateGlsl from '../../shaders/erosion/climate.glsl?raw'
import heightmapFrag from '../../shaders/erosion/heightmap.frag.glsl?raw'

export const quadVert = `void main() { gl_Position = vec4(position, 1.0); }`

export function buildShader(source) {
	return source.replace('COMMON_CODE', commonGlsl).replace('CLIMATE_CODE', climateGlsl)
}

// Map store param keys → shader uniform names (most are u_ + key, three exceptions)
const EROSION_UNIFORM_MAP = [
	['erosionScale', 'u_erosionScale'], ['erosionStrength', 'u_erosionStrength'],
	['erosionGullyWeight', 'u_erosionGullyWeight'], ['erosionDetail', 'u_erosionDetail'],
	['ridgeRounding', 'u_ridgeRounding'], ['creaseRounding', 'u_creaseRounding'],
	['roundingInitMult', 'u_roundingInitMult'], ['roundingOctaveMult', 'u_roundingOctaveMult'],
	['onsetInitial', 'u_onsetInitial'], ['onsetOctave', 'u_onsetOctave'],
	['onsetRidgeInitial', 'u_onsetRidgeInitial'], ['onsetRidgeOctave', 'u_onsetRidgeOctave'],
	['assumedSlopeValue', 'u_assumedSlopeValue'], ['assumedSlopeAmount', 'u_assumedSlopeAmount'],
	['cellScale', 'u_cellScale'], ['normalization', 'u_normalization'],
	['erosionOctaves', 'u_octaves'], ['erosionLacunarity', 'u_lacunarity'], ['erosionGain', 'u_gain'],
	['heightOffset', 'u_heightOffset'], ['heightOffsetPreserve', 'u_heightOffsetPreserve'],
	['heightFrequency', 'u_heightFrequency'], ['heightAmp', 'u_heightAmp'],
	['heightOctaves', 'u_heightOctaves'], ['heightLacunarity', 'u_heightLacunarity'],
	['heightGain', 'u_heightGain'], ['waterHeight', 'u_waterHeight'], ['grassHeight', 'u_grassHeight'],
	['worldSeed', 'u_seed'], ['continentFrequency', 'u_continentFrequency'], ['moistureFrequency', 'u_moistureFrequency'],
]

// Zustand selector that picks all erosion-relevant params from the store.
export const selectErosionParams = (state) => {
	const result = {}
	for (const [key] of EROSION_UNIFORM_MAP) result[key] = state[key]
	return result
}

// Sync all erosion uniforms from the store params into a ShaderMaterial.
export function syncErosionUniforms(uniforms, params) {
	for (const [paramKey, uniformKey] of EROSION_UNIFORM_MAP) {
		uniforms[uniformKey].value = params[paramKey]
	}
}

// Build the initial set of erosion uniforms from defaults.
function createErosionUniforms(resolution) {
	const uniforms = { iResolution: { value: new Vector3(resolution, resolution, 1) } }
	for (const [paramKey, uniformKey] of EROSION_UNIFORM_MAP) {
		uniforms[uniformKey] = { value: TERRAIN_DEFAULTS[paramKey] }
	}
	uniforms.u_coverageOrigin = { value: new Vector2(0, 0) }
	uniforms.u_coverageSize = { value: 1.0 }
	uniforms.u_terrainSize = { value: TERRAIN_DEFAULTS.terrainSize }
	uniforms.u_slotPixelOrigin = { value: new Vector2(0, 0) }
	uniforms.u_texelWorldSize = { value: 16.384 }
	return uniforms
}

// Create a reusable fullscreen-quad renderer for erosion compute.
// Returns { material, scene, camera, geometry, mesh }.
export function createQuadRenderer(resolution) {
	const uniforms = createErosionUniforms(resolution)

	const material = new ShaderMaterial({
		vertexShader: quadVert,
		fragmentShader: buildShader(heightmapFrag),
		uniforms,
		depthTest: false,
		depthWrite: false,
	})

	const scene = new Scene()
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
	const geometry = new PlaneGeometry(2, 2)
	const mesh = new Mesh(geometry, material)
	scene.add(mesh)

	return { material, scene, camera, geometry, mesh }
}

// Bilinear-interpolated sample of a single channel from a CPU-side Float32 RGBA pixel buffer.
export function samplePixelBilinear(pixels, bufferSize, origin, size, worldX, worldZ, channelIndex) {
	let u = (worldX - origin[0]) / size
	let v = (worldZ - origin[1]) / size
	if (u < 0) u = 0
	else if (u > 1) u = 1
	if (v < 0) v = 0
	else if (v > 1) v = 1

	const px = u * bufferSize - 0.5
	const py = v * bufferSize - 0.5

	const ix = Math.floor(px)
	const iy = Math.floor(py)
	const fx = px - ix
	const fy = py - iy
	const maxIdx = bufferSize - 1
	const ix0 = ix < 0 ? 0 : ix > maxIdx ? maxIdx : ix
	const iy0 = iy < 0 ? 0 : iy > maxIdx ? maxIdx : iy
	const ix1 = ix + 1 < 0 ? 0 : ix + 1 > maxIdx ? maxIdx : ix + 1
	const iy1 = iy + 1 < 0 ? 0 : iy + 1 > maxIdx ? maxIdx : iy + 1

	const row0 = iy0 * bufferSize
	const row1 = iy1 * bufferSize
	const invFx = 1 - fx
	return (
		(pixels[(row0 + ix0) * 4 + channelIndex] * invFx + pixels[(row0 + ix1) * 4 + channelIndex] * fx) * (1 - fy) +
		(pixels[(row1 + ix0) * 4 + channelIndex] * invFx + pixels[(row1 + ix1) * 4 + channelIndex] * fx) * fy
	)
}

// Bilinear-interpolated sample of all 4 RGBA channels in one coordinate lookup (zero allocation).
export function samplePixelBilinearRGBA(pixels, bufferSize, origin, size, worldX, worldZ, out) {
	let u = (worldX - origin[0]) / size
	let v = (worldZ - origin[1]) / size
	if (u < 0) u = 0
	else if (u > 1) u = 1
	if (v < 0) v = 0
	else if (v > 1) v = 1

	const px = u * bufferSize - 0.5
	const py = v * bufferSize - 0.5
	const ix = Math.floor(px)
	const iy = Math.floor(py)
	const fx = px - ix
	const fy = py - iy
	const maxIdx = bufferSize - 1
	const ix0 = ix < 0 ? 0 : ix > maxIdx ? maxIdx : ix
	const iy0 = iy < 0 ? 0 : iy > maxIdx ? maxIdx : iy
	const ix1 = ix + 1 < 0 ? 0 : ix + 1 > maxIdx ? maxIdx : ix + 1
	const iy1 = iy + 1 < 0 ? 0 : iy + 1 > maxIdx ? maxIdx : iy + 1

	const i00 = (iy0 * bufferSize + ix0) * 4
	const i10 = (iy0 * bufferSize + ix1) * 4
	const i01 = (iy1 * bufferSize + ix0) * 4
	const i11 = (iy1 * bufferSize + ix1) * 4
	const invFx = 1 - fx
	const invFy = 1 - fy
	const w00 = invFx * invFy
	const w10 = fx * invFy
	const w01 = invFx * fy
	const w11 = fx * fy

	out[0] = pixels[i00] * w00 + pixels[i10] * w10 + pixels[i01] * w01 + pixels[i11] * w11
	out[1] = pixels[i00 + 1] * w00 + pixels[i10 + 1] * w10 + pixels[i01 + 1] * w01 + pixels[i11 + 1] * w11
	out[2] = pixels[i00 + 2] * w00 + pixels[i10 + 2] * w10 + pixels[i01 + 2] * w01 + pixels[i11 + 2] * w11
	out[3] = pixels[i00 + 3] * w00 + pixels[i10 + 3] * w10 + pixels[i01 + 3] * w01 + pixels[i11 + 3] * w11
}
