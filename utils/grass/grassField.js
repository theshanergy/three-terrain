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
import { MIN_VISIBLE_GRASS_MASK } from './grassGeometry'
import { getMeadowNoiseTexture } from './meadowNoiseTexture'
import habitat from '../../shaders/terrain/habitat.glsl?raw'
import grassFieldFrag from '../../shaders/grass/grassField.frag.glsl?raw'

/**
 * Grass field on a fixed world lattice, with a CPU grid for coarse culling.
 *   R = terrain height relative to `heightOrigin` (m)
 *   G = coherent visible grass mask in [0, 1]
 *   B/A = surface normal xz
 */

export const GRASS_FIELD_SIZE = 144
export const GRASS_FIELD_EXTENT = 144
export const GRASS_FIELD_REBUILD_DIST = 12

const COARSE = 16
const CPU_GRID = COARSE * 2 + 1

const LAYER_SPECS = [
	['grass', 'uGrassOpacity', [
		['uGrassHeight', 'height', 0, [0.359, 0.3615, 0.002]],
		['uGrassSlope', 'slope', 0, [0.28, 0.06, 0.08]],
	]],
	['snow', 'uSnowOpacity', [
		['uSnowHeight', 'height', 0, [0.478, 0.548, 0.032]],
		['uSnowSlope', 'slope', 0, [0.38, 0.16, 0.08]],
	]],
]

function getLayerCond(layer, input, nth, fallback) {
	if (!layer?.blend) return fallback
	let seen = 0
	for (const cond of layer.blend) {
		if (cond.input === input && cond.range) {
			if (seen === nth) return [cond.range[0], cond.range[1], cond.noise ?? 0]
			seen++
		}
	}
	return fallback
}

export class GrassField {
	constructor() {
		this.n = GRASS_FIELD_SIZE
		this.extent = GRASS_FIELD_EXTENT
		this.origin = new Vector2()
		this.center = new Vector2(Number.NaN, Number.NaN)
		this.heightOrigin = 0
		this.hasGrass = false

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

		const uniforms = {
			uHeightmapAtlas: { value: null },
			uNormalAtlas: { value: null },
			uTerrainDetailNoise: { value: null },
			uMeadowNoise: { value: getMeadowNoiseTexture() },
			uGridStep: { value: 2 },
			uFieldOrigin: { value: new Vector2() },
			uFieldExtent: { value: this.extent },
			uFieldSize: { value: this.n },
			uFieldHeightOrigin: { value: 0 },
			uTerrainSize: { value: 4096 },
			uTerrainHeightScale: { value: 4096 },
			uWaterLevel: { value: 0.36 * 4096 },
			uLakeCount: { value: 0 },
			uLakeRects: { value: Array.from({ length: 8 }, () => new Vector4()) },
			uLakeLevels: { value: new Float32Array(8) },
			uRootRects: { value: [new Vector4(), new Vector4(), new Vector4(), new Vector4()] },
			uRootAtlases: { value: [new Vector4(), new Vector4(), new Vector4(), new Vector4()] },
		}
		for (const [, opacityUniform, conds] of LAYER_SPECS) {
			uniforms[opacityUniform] = { value: 1.0 }
			for (const [uName, , , def] of conds) uniforms[uName] = { value: new Vector3(...def) }
		}

		this.material = new ShaderMaterial({
			vertexShader: quadVert,
			fragmentShader: grassFieldFrag.replace('%%HABITAT%%', habitat),
			uniforms,
			depthTest: false,
			depthWrite: false,
		})

		this.scene = new Scene()
		this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
		this.geometry = new PlaneGeometry(2, 2)
		this.mesh = new Mesh(this.geometry, this.material)
		this.scene.add(this.mesh)
	}

	syncLayerUniforms(layers) {
		const u = this.material.uniforms
		for (const [layerName, opacityUniform, conds] of LAYER_SPECS) {
			const layer = layers?.find((l) => l.name === layerName) ?? null
			u[opacityUniform].value = layer ? (layer.opacity ?? 1.0) : 0.0
			for (const [uName, input, nth, def] of conds) {
				u[uName].value.set(...getLayerCond(layer, input, nth, def))
			}
		}
	}

	bake(gl, centerX, centerZ, terrain, state) {
		const { heightAtlasTexture, normalAtlasTexture, detailTexture, rootEntriesByIdRef } = terrain
		const byId = rootEntriesByIdRef.current
		if (!heightAtlasTexture || !normalAtlasTexture || !detailTexture || byId.size === 0) return false

		const extent = this.extent
		// Sample the same ground on both sides of a field rebuild. With
		// integer-metre texel centers the map also hits terrain vertices.
		const spacing = extent / this.n
		centerX = (Math.floor(centerX / spacing) + 0.5) * spacing
		centerZ = (Math.floor(centerZ / spacing) + 0.5) * spacing
		const half = extent * 0.5
		const minX = centerX - half
		const minZ = centerZ - half
		const maxX = minX + extent
		const maxZ = minZ + extent

		const u = this.material.uniforms
		const rootRects = u.uRootRects.value
		const rootAtlases = u.uRootAtlases.value
		const entries = []

		const collectRoots = (tier, rSize, requireAll) => {
			entries.length = 0
			const gx0 = Math.floor(minX / rSize)
			const gx1 = Math.floor(maxX / rSize)
			const gz0 = Math.floor(minZ / rSize)
			const gz1 = Math.floor(maxZ / rSize)
			if (requireAll && (gx1 - gx0 + 1) * (gz1 - gz0 + 1) > 4) return 0
			for (let gz = gz0; gz <= gz1 && entries.length < 4; gz++) {
				for (let gx = gx0; gx <= gx1 && entries.length < 4; gx++) {
					const entry = byId.get(getRootIdFromGrid(gx, gz, tier))
					if (!entry || !entry.hasReadback || !entry.pixels) {
						if (requireAll) {
							entries.length = 0
							return 0
						}
						continue
					}
					entries.push(entry)
				}
			}
			for (let i = 0; i < entries.length; i++) {
				const e = entries[i]
				rootRects[i].set(e.origin[0], e.origin[1], e.size, 1)
				rootAtlases[i].set(e.slot.atlasUvOriginX, e.slot.atlasUvOriginY, e.slot.atlasUvSpan, 0)
			}
			return entries.length
		}

		// Prefer 512m Detail Tier when all covering detail roots are ready; otherwise fall back to Tier-0
		let rootCount = collectRoots(DETAIL_TIER_ID, DETAIL_ROOT_SIZE, true)
		if (rootCount === 0) rootCount = collectRoots(0, state.rootSize, false)
		if (rootCount === 0) return false

		for (let i = rootCount; i < 4; i++) {
			rootRects[i].set(0, 0, 1, 0)
			rootAtlases[i].set(0, 0, 0, 0)
		}

		const hScale = state.terrainHeightScale
		const waterLevel = state.waterHeight * hScale
		// Up to four tier-zero windows and two basins per window. Use
		// the same shoreline even if these stems are on finer ground.
		let lakes = 0
		for (let z = Math.floor(minZ / state.rootSize); z <= Math.floor(maxZ / state.rootSize); z++) {
			for (let x = Math.floor(minX / state.rootSize); x <= Math.floor(maxX / state.rootSize); x++) {
				const basins = byId.get(getRootIdFromGrid(x, z, 0))?.basins
				if (!basins?.length) continue
				for (const lake of basins) {
					if (lake.maxX < minX || lake.minX > maxX || lake.maxZ < minZ || lake.minZ > maxZ) continue
					u.uLakeRects.value[lakes].set(lake.minX, lake.minZ, lake.maxX, lake.maxZ)
					u.uLakeLevels.value[lakes++] = lake.level * hScale
				}
			}
		}
		u.uLakeCount.value = lakes
		const { coarseMinY, coarseMaxY, coarseMaxMask } = this
		coarseMinY.fill(Number.POSITIVE_INFINITY)
		coarseMaxY.fill(Number.NEGATIVE_INFINITY)
		coarseMaxMask.fill(0)

		let fieldMinY = Number.POSITIVE_INFINITY
		let fieldMaxY = Number.NEGATIVE_INFINITY
		let maxFieldMask = 0
		const step = extent / (CPU_GRID - 1)
		const singleEntry = entries.length === 1 ? entries[0] : null

		for (let iz = 0; iz < CPU_GRID; iz++) {
			const wz = minZ + iz * step
			const rA = Math.min(COARSE - 1, iz >> 1)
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

				const cA = Math.min(COARSE - 1, ix >> 1)
				const cB = ix > 0 && (ix & 1) === 0 ? cA - 1 : cA
				const conservativeMask = wy > waterLevel - 1.0 ? gCov : 0
				if (conservativeMask > maxFieldMask) maxFieldMask = conservativeMask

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

		this.origin.set(minX, minZ)
		this.center.set(centerX, centerZ)
		this.hasGrass = maxFieldMask > MIN_VISIBLE_GRASS_MASK
		if (!this.hasGrass) return true // Skip GPU render pass over open ocean & desert dunes

		const heightOrigin = Math.round((fieldMinY + fieldMaxY) / 8) * 4
		u.uHeightmapAtlas.value = heightAtlasTexture
		u.uNormalAtlas.value = normalAtlasTexture
		u.uTerrainDetailNoise.value = detailTexture
		u.uFieldOrigin.value.set(minX, minZ)
		u.uFieldExtent.value = extent
		u.uFieldSize.value = this.n
		u.uGridStep.value = state.minTileSize / state.tileResolution
		u.uFieldHeightOrigin.value = heightOrigin
		u.uTerrainSize.value = state.terrainSize
		u.uTerrainHeightScale.value = hScale
		u.uWaterLevel.value = waterLevel

		const prevTarget = gl.getRenderTarget()
		const prevAutoClear = gl.autoClear
		gl.autoClear = false
		gl.setRenderTarget(this.rt)
		gl.render(this.scene, this.camera)
		gl.setRenderTarget(prevTarget)
		gl.autoClear = prevAutoClear

		this.heightOrigin = heightOrigin
		return true
	}

	tileBounds(minX, minZ, maxX, maxZ, out) {
		if (!Number.isFinite(this.center.x)) return false
		const texel = this.extent / this.n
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
				if (this.coarseMaxMask[i] > maxMask) maxMask = this.coarseMaxMask[i]
				if (this.coarseMinY[i] < minY) minY = this.coarseMinY[i]
				if (this.coarseMaxY[i] > maxY) maxY = this.coarseMaxY[i]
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
