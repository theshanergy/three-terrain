import {
	ClampToEdgeWrapping,
	HalfFloatType,
	LinearFilter,
	Mesh,
	OrthographicCamera,
	PlaneGeometry,
	RGBAFormat,
	Scene,
	ShaderMaterial,
	Vector2,
	Vector3,
	Vector4,
	WebGLRenderTarget,
} from 'three'

import { ROOT_SLOT_SIZE, DETAIL_TIER_ID, DETAIL_ROOT_SIZE } from '../../config/renderer'
import { getRootIdFromGrid } from '../terrain/quadtree'
import { quadVert, samplePixelBilinear } from '../terrain/erosionShared'
import climateGlsl from '../../shaders/erosion/climate.glsl?raw'
import grassFieldFrag from '../../shaders/grass/grassField.frag.glsl?raw'

/**
 * Camera-following grass field texture (GPU-baked RGBA16F + CPU coarse culling grid):
 *   R = terrain height relative to `heightOrigin` (m)
 *   G = coherent visible grass mask in [0, 1] (exact parity with terrain.frag.glsl:
 *       zero on snow, underwater/wet shorelines, sandy beaches, desert dunes, and steep cliffs)
 *   B/A = surface normal xz
 */

export const GRASS_FIELD_SIZE = 128
export const GRASS_FIELD_EXTENT = 140
export const GRASS_FIELD_REBUILD_DIST = 12

const COARSE = 16
const CPU_GRID = COARSE * 2 + 1 // 33×33 subsamples (~0.04ms on CPU) for tight tile Y bounds & conservative culling

function getLayerCond(layer, input, nth = 0, fallbackRange = [0, 1], fallbackNoise = 0) {
	if (!layer?.blend) return [fallbackRange[0], fallbackRange[1], fallbackNoise]
	let seen = 0
	for (const cond of layer.blend) {
		if (cond.input === input && cond.range) {
			if (seen === nth) {
				return [cond.range[0], cond.range[1], cond.noise ?? 0]
			}
			seen++
		}
	}
	return [fallbackRange[0], fallbackRange[1], fallbackNoise]
}

function findLayer(layers, name) {
	return layers?.find((l) => l.name === name) ?? null
}

export class GrassField {
	constructor() {
		this.n = GRASS_FIELD_SIZE
		this.extent = GRASS_FIELD_EXTENT
		this.origin = new Vector2()
		this.center = new Vector2(Number.NaN, Number.NaN)
		this.heightOrigin = 0

		this.coarseMinY = new Float32Array(COARSE * COARSE).fill(Number.POSITIVE_INFINITY)
		this.coarseMaxY = new Float32Array(COARSE * COARSE).fill(Number.NEGATIVE_INFINITY)
		this.coarseMaxMask = new Float32Array(COARSE * COARSE)

		this.rt = new WebGLRenderTarget(this.n, this.n, {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			wrapS: ClampToEdgeWrapping,
			wrapT: ClampToEdgeWrapping,
			format: RGBAFormat,
			type: HalfFloatType,
			depthBuffer: false,
			stencilBuffer: false,
		})
		this.rt.texture.generateMipmaps = false
		this.texture = this.rt.texture

		const rootRects = [new Vector4(), new Vector4(), new Vector4(), new Vector4()]
		const rootAtlases = [new Vector4(), new Vector4(), new Vector4(), new Vector4()]

		this.material = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: grassFieldFrag.replace('%%CLIMATE%%', climateGlsl),
			uniforms: {
				uHeightmapAtlas: { value: null },
				uNormalAtlas: { value: null },
				uTerrainDetailNoise: { value: null },
				uFieldOrigin: { value: new Vector2() },
				uFieldExtent: { value: this.extent },
				uFieldSize: { value: this.n },
				uFieldHeightOrigin: { value: 0 },
				uTerrainSize: { value: 4096 },
				uTerrainHeightScale: { value: 4096 },
				uWaterLevel: { value: 0.36 * 4096 },
				u_seed: { value: 0 },
				u_continentFrequency: { value: 0.34 },
				u_moistureFrequency: { value: 0.30 },
				uRootRects: { value: rootRects },
				uRootAtlases: { value: rootAtlases },
				uRockSlope: { value: new Vector3(0.09, 0.22, 0.05) },
				uRockOpacity: { value: 1.0 },
				uBeachHeight: { value: new Vector3(0.388, 0.375, 0.008) },
				uBeachSlope: { value: new Vector3(0.28, 0.12, 0.04) },
				uBeachOpacity: { value: 1.0 },
				uSandGrass: { value: new Vector3(0.98, 0.45, 0) },
				uSandHeight0: { value: new Vector3(0.365, 0.374, 0.003) },
				uSandHeight1: { value: new Vector3(0.445, 0.402, 0.025) },
				uSandSlope: { value: new Vector3(0.20, 0.065, 0.055) },
				uSandOpacity: { value: 1.0 },
				uGrassHeight: { value: new Vector3(0.359, 0.3615, 0.002) },
				uGrassSlope: { value: new Vector3(0.28, 0.06, 0.08) },
				uGrassOpacity: { value: 1.0 },
				uSnowHeight: { value: new Vector3(0.478, 0.548, 0.032) },
				uSnowSlope: { value: new Vector3(0.38, 0.16, 0.08) },
				uSnowOpacity: { value: 1.0 },
			},
			depthTest: false,
			depthWrite: false,
		})

		this.scene = new Scene()
		this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
		this.geometry = new PlaneGeometry(2, 2)
		this.mesh = new Mesh(this.geometry, this.material)
		this.scene.add(this.mesh)
	}

	/** Sync live layer thresholds from terrainLayers into the GPU field shader. */
	syncLayerUniforms(layers) {
		const u = this.material.uniforms

		const rock = findLayer(layers, 'rock')
		u.uRockSlope.value.set(...getLayerCond(rock, 'slope', 0, [0.09, 0.22], 0.05))
		u.uRockOpacity.value = rock ? (rock.opacity ?? 1.0) : 0.0

		const beach = findLayer(layers, 'beach')
		u.uBeachHeight.value.set(...getLayerCond(beach, 'height', 0, [0.388, 0.375], 0.008))
		u.uBeachSlope.value.set(...getLayerCond(beach, 'slope', 0, [0.28, 0.12], 0.04))
		u.uBeachOpacity.value = beach ? (beach.opacity ?? 1.0) : 0.0

		const sand = findLayer(layers, 'sand')
		u.uSandGrass.value.set(...getLayerCond(sand, 'grassCoverage', 0, [0.98, 0.45], 0))
		u.uSandHeight0.value.set(...getLayerCond(sand, 'height', 0, [0.365, 0.374], 0.003))
		u.uSandHeight1.value.set(...getLayerCond(sand, 'height', 1, [0.445, 0.402], 0.025))
		u.uSandSlope.value.set(...getLayerCond(sand, 'slope', 0, [0.20, 0.065], 0.055))
		u.uSandOpacity.value = sand ? (sand.opacity ?? 1.0) : 0.0

		const grass = findLayer(layers, 'grass')
		u.uGrassHeight.value.set(...getLayerCond(grass, 'height', 0, [0.359, 0.3615], 0.002))
		u.uGrassSlope.value.set(...getLayerCond(grass, 'slope', 0, [0.28, 0.06], 0.08))
		u.uGrassOpacity.value = grass ? (grass.opacity ?? 1.0) : 0.0

		const snow = findLayer(layers, 'snow')
		u.uSnowHeight.value.set(...getLayerCond(snow, 'height', 0, [0.478, 0.548], 0.032))
		u.uSnowSlope.value.set(...getLayerCond(snow, 'slope', 0, [0.38, 0.16], 0.08))
		u.uSnowOpacity.value = snow ? (snow.opacity ?? 1.0) : 0.0
	}

	/**
	 * Re-center and bake the GPU grass field around (centerX, centerZ) in a single
	 * lightweight render pass, while populating the 16×16 CPU coarse culling grid.
	 */
	bake(gl, centerX, centerZ, terrain, state) {
		const { heightAtlasTexture, normalAtlasTexture, detailTexture, rootEntriesByIdRef } = terrain
		const byId = rootEntriesByIdRef.current
		if (!heightAtlasTexture || !normalAtlasTexture || !detailTexture || byId.size === 0) {
			return false
		}

		const extent = this.extent
		const half = extent * 0.5
		const minX = centerX - half
		const minZ = centerZ - half
		const maxX = minX + extent
		const maxZ = minZ + extent

		// Prefer the 512m Detail Tier (4.1m/texel) when all covering detail roots are ready,
		// so grass blades anchor flush onto the high-resolution near-field terrain surface.
		// Fall back seamlessly to Tier-0 (2048m) while detail roots are still streaming.
		const dgx0 = Math.floor(minX / DETAIL_ROOT_SIZE)
		const dgx1 = Math.floor(maxX / DETAIL_ROOT_SIZE)
		const dgz0 = Math.floor(minZ / DETAIL_ROOT_SIZE)
		const dgz1 = Math.floor(maxZ / DETAIL_ROOT_SIZE)

		const u = this.material.uniforms
		const rootRects = u.uRootRects.value
		const rootAtlases = u.uRootAtlases.value
		let rootCount = 0
		const entries = []

		const detailNeeded = (dgx1 - dgx0 + 1) * (dgz1 - dgz0 + 1)
		if (detailNeeded <= 4) {
			let allDetailReady = true
			for (let gz = dgz0; gz <= dgz1 && allDetailReady; gz++) {
				for (let gx = dgx0; gx <= dgx1; gx++) {
					const entry = byId.get(getRootIdFromGrid(gx, gz, DETAIL_TIER_ID))
					if (!entry || !entry.hasReadback || !entry.pixels) {
						allDetailReady = false
						break
					}
					entries.push(entry)
				}
			}
			if (allDetailReady && entries.length > 0) {
				for (let k = 0; k < entries.length; k++) {
					const entry = entries[k]
					const slot = entry.slot
					rootRects[rootCount].set(entry.origin[0], entry.origin[1], entry.size, 1)
					rootAtlases[rootCount].set(slot.atlasUvOriginX, slot.atlasUvOriginY, slot.atlasUvSpan, 0)
					rootCount++
				}
			} else {
				entries.length = 0
			}
		}

		if (rootCount === 0) {
			const rootSize = state.rootSize
			const gx0 = Math.floor(minX / rootSize)
			const gx1 = Math.floor(maxX / rootSize)
			const gz0 = Math.floor(minZ / rootSize)
			const gz1 = Math.floor(maxZ / rootSize)

			for (let gz = gz0; gz <= gz1 && rootCount < 4; gz++) {
				for (let gx = gx0; gx <= gx1 && rootCount < 4; gx++) {
					const entry = byId.get(getRootIdFromGrid(gx, gz, 0))
					if (!entry || !entry.hasReadback || !entry.pixels) continue
					entries.push(entry)
					const slot = entry.slot
					rootRects[rootCount].set(entry.origin[0], entry.origin[1], entry.size, 1)
					rootAtlases[rootCount].set(slot.atlasUvOriginX, slot.atlasUvOriginY, slot.atlasUvSpan, 0)
					rootCount++
				}
			}
		}

		if (rootCount === 0) return false
		for (let i = rootCount; i < 4; i++) {
			rootRects[i].set(0, 0, 1, 0)
			rootAtlases[i].set(0, 0, 0, 0)
		}

		// Populate 16×16 CPU coarse bounds & conservative grass mask from loaded root pixels
		const hScale = state.terrainHeightScale
		const waterLevel = state.waterHeight * hScale
		const coarseMinY = this.coarseMinY
		const coarseMaxY = this.coarseMaxY
		const coarseMaxMask = this.coarseMaxMask
		coarseMinY.fill(Number.POSITIVE_INFINITY)
		coarseMaxY.fill(Number.NEGATIVE_INFINITY)
		coarseMaxMask.fill(0)

		let fieldMinY = Number.POSITIVE_INFINITY
		let fieldMaxY = Number.NEGATIVE_INFINITY
		const step = extent / (CPU_GRID - 1)
		const singleEntry = entries.length === 1 ? entries[0] : null

		for (let iz = 0; iz < CPU_GRID; iz++) {
			const wz = minZ + iz * step
			// Boundary sample between two coarse cells contributes to both adjacent cells
			const rA = Math.min(COARSE - 1, Math.floor(iz * 0.5))
			const rB = iz > 0 && (iz & 1) === 0 ? rA - 1 : rA

			for (let ix = 0; ix < CPU_GRID; ix++) {
				const wx = minX + ix * step
				let entry = singleEntry
				if (!entry) {
					for (let k = 0; k < entries.length; k++) {
						const e = entries[k]
						if (wx >= e.origin[0] && wx <= e.origin[0] + e.size && wz >= e.origin[1] && wz <= e.origin[1] + e.size) {
							entry = e
							break
						}
					}
				}
				if (!entry) continue

				const hNorm = samplePixelBilinear(entry.pixels, ROOT_SLOT_SIZE, entry.sampleOrigin, entry.sampleSize, wx, wz, 0)
				const gCov = samplePixelBilinear(entry.pixels, ROOT_SLOT_SIZE, entry.sampleOrigin, entry.sampleSize, wx, wz, 2)
				const wy = hNorm * hScale

				if (wy < fieldMinY) fieldMinY = wy
				if (wy > fieldMaxY) fieldMaxY = wy

				const cA = Math.min(COARSE - 1, Math.floor(ix * 0.5))
				const cB = ix > 0 && (ix & 1) === 0 ? cA - 1 : cA
				const conservativeMask = wy > waterLevel - 1.0 ? gCov : 0

				for (let r = rB; r <= rA; r++) {
					const row = r * COARSE
					for (let c = cB; c <= cA; c++) {
						const ci = row + c
						if (wy < coarseMinY[ci]) coarseMinY[ci] = wy
						if (wy > coarseMaxY[ci]) coarseMaxY[ci] = wy
						if (conservativeMask > coarseMaxMask[ci]) coarseMaxMask[ci] = conservativeMask
					}
				}
			}
		}

		if (!Number.isFinite(fieldMinY) || !Number.isFinite(fieldMaxY)) return false

		const heightOrigin = Math.fround((fieldMinY + fieldMaxY) * 0.5)

		u.uHeightmapAtlas.value = heightAtlasTexture
		u.uNormalAtlas.value = normalAtlasTexture
		u.uTerrainDetailNoise.value = detailTexture
		u.uFieldOrigin.value.set(minX, minZ)
		u.uFieldExtent.value = extent
		u.uFieldSize.value = this.n
		u.uFieldHeightOrigin.value = heightOrigin
		u.uTerrainSize.value = state.terrainSize
		u.uTerrainHeightScale.value = hScale
		u.uWaterLevel.value = waterLevel
		u.u_seed.value = state.worldSeed
		u.u_continentFrequency.value = state.continentFrequency
		u.u_moistureFrequency.value = state.moistureFrequency

		const prevTarget = gl.getRenderTarget()
		const prevAutoClear = gl.autoClear
		gl.autoClear = false
		gl.setRenderTarget(this.rt)
		gl.render(this.scene, this.camera)
		gl.setRenderTarget(prevTarget)
		gl.autoClear = prevAutoClear

		this.origin.set(minX, minZ)
		this.center.set(centerX, centerZ)
		this.heightOrigin = heightOrigin
		return true
	}

	/**
	 * Conservative height range and max grass mask over a world-space rect
	 * (padded by one field texel so bilinear edge samples cannot be missed).
	 */
	tileBounds(minX, minZ, maxX, maxZ, out) {
		if (!Number.isFinite(this.center.x)) return false
		const texel = this.extent / (this.n - 1)
		const ox = this.origin.x
		const oz = this.origin.y
		const invCell = COARSE / this.extent
		const c0 = Math.max(0, Math.floor((minX - texel - ox) * invCell))
		const c1 = Math.min(COARSE - 1, Math.floor((maxX + texel - ox) * invCell))
		const r0 = Math.max(0, Math.floor((minZ - texel - oz) * invCell))
		const r1 = Math.min(COARSE - 1, Math.floor((maxZ + texel - oz) * invCell))
		if (c0 > c1 || r0 > r1) return false

		let minY = Number.POSITIVE_INFINITY
		let maxY = Number.NEGATIVE_INFINITY
		let maxMask = 0
		for (let r = r0; r <= r1; r++) {
			const row = r * COARSE
			for (let c = c0; c <= c1; c++) {
				const i = row + c
				const m = this.coarseMaxMask[i]
				if (m > maxMask) maxMask = m
				const lo = this.coarseMinY[i]
				const hi = this.coarseMaxY[i]
				if (lo < minY) minY = lo
				if (hi > maxY) maxY = hi
			}
		}
		out.minY = minY
		out.maxY = maxY
		out.maxMask = maxMask
		return Number.isFinite(minY) && Number.isFinite(maxY)
	}

	dispose() {
		this.rt.dispose()
		this.geometry.dispose()
		this.material.dispose()
	}
}
