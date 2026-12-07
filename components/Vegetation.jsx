import { useRef, useMemo, useEffect } from 'react'
import { useThree, useFrame, useLoader } from '@react-three/fiber'
import {
	InstancedMesh,
	InstancedBufferGeometry,
	InstancedBufferAttribute,
	BufferAttribute,
	Mesh,
	ShaderMaterial,
	TextureLoader,
	SRGBColorSpace,
	LinearMipmapLinearFilter,
	DoubleSide,
	Color,
	Vector2,
	Vector4,
	DynamicDrawUsage,
} from 'three'
import { useShallow } from 'zustand/react/shallow'

import useVegetation from '../hooks/useVegetation'
import useCSMMaterial from '../hooks/useCSMMaterial'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { TREE_WIND } from '../config/environment'
import { getLighting, useLighting, weatherFrame } from '../store/environmentStore'
import { generateVegetationForType, generateVegetationImpostorsForType } from '../utils/terrain/vegetationGeneration'
import { assignLightUniforms } from '../utils/uniforms'
import { getMeadowNoiseTexture } from '../utils/grass/meadowNoiseTexture'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import {
	TREE_PHASE_X,
	TREE_PHASE_Z,
	TREE_SQUALL_GLSL,
	WIND_GLSL,
	windFrameUniform,
	windUniforms,
} from '../utils/environment/windField'

import impostorAtlas from '../config/treeImpostorAtlas.json'
import impostorVert from '../shaders/vegetation/impostor.vert.glsl?raw'
import impostorFrag from '../shaders/vegetation/impostor.frag.glsl?raw'
import impostorDepthVert from '../shaders/vegetation/impostorDepth.vert.glsl?raw'
import impostorDepthFrag from '../shaders/vegetation/impostorDepth.frag.glsl?raw'

// Per-frame budget (ms) for streaming vegetation generation and buffer syncs.
const FRAME_BUDGET_MS = 2.5

// Tiles larger than this sit beyond CSM maxFar (1500m), so their impostors skip shadow casting.
const SHADOW_MAX_TILE_SIZE = 512

// Distance range for tree impostors: beyond fadeEnd, distant evergreen canopy shading
// on the terrain shader takes over seamlessly at zero vegetation CPU/GPU cost.
const IMPOSTOR_FADE_HIGH = [3200, 4600]
const IMPOSTOR_FADE_DEGRADED = [2000, 3000]
const VEG_TILE_RANGE_HIGH = 4800
const VEG_TILE_RANGE_DEGRADED = 3150

// Atlas layout constants derived from treeImpostorAtlas.json
const ATLAS_COLUMNS = impostorAtlas.azimuths.length
const ATLAS_ELEVATIONS = impostorAtlas.elevations.length
const ATLAS_ROWS = impostorAtlas.types.length * ATLAS_ELEVATIONS
const ATLAS_ELEV_STEP = (impostorAtlas.elevations[1] * Math.PI) / 180
const ATLAS_MAX_MIP = Math.floor(Math.log2(impostorAtlas.tileSize / (impostorAtlas.padding * 2)))

const QUAD_POSITIONS = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0])
const QUAD_UVS = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1])
const QUAD_INDICES = new Uint16Array([0, 1, 2, 2, 1, 3])

function resolveShaderTemplate(src) {
	return src
		.replaceAll('%%IMPOSTOR_TYPES%%', String(impostorAtlas.types.length))
		.replaceAll('%%COLUMNS%%', ATLAS_COLUMNS.toFixed(1))
		.replaceAll('%%ELEVATIONS%%', ATLAS_ELEVATIONS.toFixed(1))
		.replaceAll('%%ROWS%%', ATLAS_ROWS.toFixed(1))
		.replaceAll('%%ELEV_STEP%%', ATLAS_ELEV_STEP.toFixed(10))
		.replaceAll('%%ELEV_MAX%%', (ATLAS_ELEVATIONS - 1).toFixed(1))
		.replaceAll('%%TILE_SIZE%%', impostorAtlas.tileSize.toFixed(1))
		.replaceAll('%%MAX_MIP%%', ATLAS_MAX_MIP.toFixed(1))
		.replaceAll('%%U_MIN%%', impostorAtlas.uBounds[0].toFixed(8))
		.replaceAll('%%U_MAX%%', impostorAtlas.uBounds[1].toFixed(8))
		.replaceAll('%%TREE_PHASE_X%%', TREE_PHASE_X.toFixed(4))
		.replaceAll('%%TREE_PHASE_Z%%', TREE_PHASE_Z.toFixed(4))
		.replaceAll('%%MAX_CROWN_BEND%%', TREE_WIND.maxCrownBend.toFixed(3))
		.replaceAll('%%MAX_BEND_RATIO%%', TREE_WIND.maxBendHeightRatio.toFixed(3))
}

function resolveVegetationLod(nodeLod, vt) {
	const { lods, maxAvailableLod, definition } = vt
	const cap = definition.maxLod !== undefined ? Math.min(definition.maxLod, maxAvailableLod) : maxAvailableLod
	if (nodeLod > cap && vt.impostorTypeIndex >= 0) return -2 // Use multi-angle impostor atlas
	let lod = Math.min(nodeLod, cap)
	while (lod <= cap && !lods[lod]) lod++
	return lod <= cap ? lod : -1
}

// Fast inline column-major 4×4 matrix multiplication: out = A * B
function composeInstanceMatrices(tileMatrices, b) {
	const len = tileMatrices.length
	const out = new Float32Array(len)
	const b00 = b[0], b10 = b[1], b20 = b[2], b30 = b[3]
	const b01 = b[4], b11 = b[5], b21 = b[6], b31 = b[7]
	const b02 = b[8], b12 = b[9], b22 = b[10], b32 = b[11]
	const b03 = b[12], b13 = b[13], b23 = b[14], b33 = b[15]

	for (let i = 0; i < len; i += 16) {
		const a00 = tileMatrices[i + 0], a10 = tileMatrices[i + 1], a20 = tileMatrices[i + 2], a30 = tileMatrices[i + 3]
		const a01 = tileMatrices[i + 4], a11 = tileMatrices[i + 5], a21 = tileMatrices[i + 6], a31 = tileMatrices[i + 7]
		const a02 = tileMatrices[i + 8], a12 = tileMatrices[i + 9], a22 = tileMatrices[i + 10], a32 = tileMatrices[i + 11]
		const a03 = tileMatrices[i + 12], a13 = tileMatrices[i + 13], a23 = tileMatrices[i + 14], a33 = tileMatrices[i + 15]

		out[i + 0] = a00 * b00 + a01 * b10 + a02 * b20 + a03 * b30
		out[i + 1] = a10 * b00 + a11 * b10 + a12 * b20 + a13 * b30
		out[i + 2] = a20 * b00 + a21 * b10 + a22 * b20 + a23 * b30
		out[i + 3] = a30 * b00 + a31 * b10 + a32 * b20 + a33 * b30

		out[i + 4] = a00 * b01 + a01 * b11 + a02 * b21 + a03 * b31
		out[i + 5] = a10 * b01 + a11 * b11 + a12 * b21 + a13 * b31
		out[i + 6] = a20 * b01 + a21 * b11 + a22 * b21 + a23 * b31
		out[i + 7] = a30 * b01 + a31 * b11 + a32 * b21 + a33 * b31

		out[i + 8] = a00 * b02 + a01 * b12 + a02 * b22 + a03 * b32
		out[i + 9] = a10 * b02 + a11 * b12 + a12 * b22 + a13 * b32
		out[i + 10] = a20 * b02 + a21 * b12 + a22 * b22 + a23 * b32
		out[i + 11] = a30 * b02 + a31 * b12 + a32 * b22 + a33 * b32

		out[i + 12] = a00 * b03 + a01 * b13 + a02 * b23 + a03 * b33
		out[i + 13] = a10 * b03 + a11 * b13 + a12 * b23 + a13 * b33
		out[i + 14] = a20 * b03 + a21 * b13 + a22 * b23 + a23 * b33
		out[i + 15] = a30 * b03 + a31 * b13 + a32 * b23 + a33 * b33
	}
	return out
}

function getBucketKey(typeIndex, lod, meshIndex, castsShadow) {
	return `${typeIndex}-${lod}-${meshIndex}-${castsShadow ? 1 : 0}`
}

function syncBucketMesh(bucket, sceneGroup) {
	let total = 0
	for (const matrices of bucket.chunks.values()) {
		total += matrices.length / 16
	}

	if (total === 0) {
		if (bucket.mesh) {
			sceneGroup.remove(bucket.mesh)
			bucket.mesh.dispose()
			bucket.mesh = null
			bucket.capacity = 0
		}
		if (bucket.fringeMesh) {
			sceneGroup.remove(bucket.fringeMesh)
			bucket.fringeMesh.dispose()
			bucket.fringeMesh = null
		}
		return
	}

	if (!bucket.mesh || bucket.capacity < total) {
		const capacity = Math.max(256, Math.ceil(total * 1.5))
		const mesh = new InstancedMesh(bucket.meshData.geometry, bucket.meshData.material, capacity)
		mesh.castShadow = bucket.castsShadow
		mesh.receiveShadow = bucket.castsShadow
		if (bucket.castsShadow && bucket.meshData.depthMaterial) {
			mesh.customDepthMaterial = bucket.meshData.depthMaterial
		}
		mesh.frustumCulled = false
		mesh.matrixAutoUpdate = false
		if (bucket.mesh) {
			sceneGroup.remove(bucket.mesh)
			bucket.mesh.dispose()
		}
		bucket.mesh = mesh
		bucket.capacity = capacity
		sceneGroup.add(mesh)

		// ORE 2-pass soft foliage fringe: borrows core's instanceMatrix buffer and draws no shadows
		if (bucket.fringeMesh) {
			sceneGroup.remove(bucket.fringeMesh)
			bucket.fringeMesh.dispose()
			bucket.fringeMesh = null
		}
		if (bucket.meshData.fringeMaterial) {
			const fringe = new InstancedMesh(bucket.meshData.geometry, bucket.meshData.fringeMaterial, 0)
			fringe.instanceMatrix = mesh.instanceMatrix
			fringe.castShadow = false
			fringe.receiveShadow = bucket.castsShadow
			fringe.frustumCulled = false
			fringe.matrixAutoUpdate = false
			bucket.fringeMesh = fringe
			sceneGroup.add(fringe)
		}
	}

	const mesh = bucket.mesh
	const array = mesh.instanceMatrix.array
	let offset = 0
	for (const matrices of bucket.chunks.values()) {
		array.set(matrices, offset)
		offset += matrices.length
	}
	mesh.count = total
	mesh.instanceMatrix.clearUpdateRanges()
	mesh.instanceMatrix.addUpdateRange(0, offset)
	mesh.instanceMatrix.needsUpdate = true
	if (bucket.fringeMesh) {
		bucket.fringeMesh.count = total
	}
}

function syncImpostorBucketMesh(bucket, sceneGroup, material, depthMaterial) {
	let total = 0
	for (const chunk of bucket.chunks.values()) {
		total += chunk.count
	}

	if (total === 0) {
		if (bucket.mesh) {
			sceneGroup.remove(bucket.mesh)
			bucket.mesh.geometry.dispose()
			bucket.mesh = null
			bucket.capacity = 0
		}
		return
	}

	if (!bucket.mesh || bucket.capacity < total) {
		const capacity = Math.max(1024, Math.ceil(total * 1.5))
		const geo = new InstancedBufferGeometry()
		geo.setIndex(new BufferAttribute(QUAD_INDICES, 1))
		geo.setAttribute('position', new BufferAttribute(QUAD_POSITIONS, 3))
		geo.setAttribute('uv', new BufferAttribute(QUAD_UVS, 2))

		const originAttr = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
		const shapeAttr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
		originAttr.setUsage(DynamicDrawUsage)
		shapeAttr.setUsage(DynamicDrawUsage)
		geo.setAttribute('aTreeOrigin', originAttr)
		geo.setAttribute('aTreeShape', shapeAttr)

		const mesh = new Mesh(geo, material)
		mesh.castShadow = bucket.castsShadow
		// Impostor cards cast shadows onto terrain, but skip receiveShadow to avoid
		// flat-card self-shadowing artifacts against their own depth silhouette.
		mesh.receiveShadow = false
		if (bucket.castsShadow && depthMaterial) {
			mesh.customDepthMaterial = depthMaterial
		}
		mesh.frustumCulled = false
		mesh.matrixAutoUpdate = false

		if (bucket.mesh) {
			sceneGroup.remove(bucket.mesh)
			bucket.mesh.geometry.dispose()
		}
		bucket.mesh = mesh
		bucket.capacity = capacity
		sceneGroup.add(mesh)
	}

	const geo = bucket.mesh.geometry
	const originAttr = geo.attributes.aTreeOrigin
	const shapeAttr = geo.attributes.aTreeShape
	const originArr = originAttr.array
	const shapeArr = shapeAttr.array

	let oOff = 0
	let sOff = 0
	for (const chunk of bucket.chunks.values()) {
		originArr.set(chunk.origins, oOff)
		shapeArr.set(chunk.shapes, sOff)
		oOff += chunk.origins.length
		sOff += chunk.shapes.length
	}

	geo.instanceCount = total
	originAttr.clearUpdateRanges()
	originAttr.addUpdateRange(0, oOff)
	originAttr.needsUpdate = true
	shapeAttr.clearUpdateRanges()
	shapeAttr.addUpdateRange(0, sOff)
	shapeAttr.needsUpdate = true
}

/**
 * VegetationInstances — Streams near/mid 3D tree meshes (LOD 0–2) into per-mesh
 * InstancedMeshes and all distant trees (LOD 3+) across all species into 2 unified
 * multi-angle impostor draw calls (shadow-casting mid tier + non-shadow far tier).
 */
const VegetationInstances = ({ leafTiles, terrain, minTileSize, vegetationDensity, performanceDegraded }) => {
	const camera = useThree((state) => state.camera)
	const vegetationModels = useVegetation()

	const [impostorAlbedo, impostorNormal] = useLoader(TextureLoader, [impostorAtlas.albedo, impostorAtlas.normal])
	useEffect(() => {
		if (impostorAlbedo) {
			impostorAlbedo.colorSpace = SRGBColorSpace
			impostorAlbedo.minFilter = LinearMipmapLinearFilter
			impostorAlbedo.anisotropy = 4
			impostorAlbedo.needsUpdate = true
		}
		if (impostorNormal) {
			impostorNormal.minFilter = LinearMipmapLinearFilter
			impostorNormal.anisotropy = 4
			impostorNormal.needsUpdate = true
		}
	}, [impostorAlbedo, impostorNormal])

	const lighting = useLighting()

	// Shared multi-angle impostor material + lightweight 1-tap shadow depth material
	const { impostorMaterial, impostorDepthMaterial } = useMemo(() => {
		const initLighting = getLighting()
		const treeFrames = impostorAtlas.types.map((t) => new Vector4(t.centre[0], t.centre[1], t.centre[2], t.frameSize))

		const uniforms = {
			uTreeAlbedo: { value: impostorAlbedo },
			uTreeNormal: { value: impostorNormal },
			uMeadowNoise: { value: getMeadowNoiseTexture() },
			uTreeFrames: { value: treeFrames },
			uBounceColor: { value: initLighting.bounceColor.clone() },
			uHazeDensity: hazeDensityUniform,
			uImpostorFade: { value: new Vector2(IMPOSTOR_FADE_HIGH[0], IMPOSTOR_FADE_HIGH[1]) },
			uWindFrame: windFrameUniform,
			...AP_UNIFORMS,
			...windUniforms,
		}
		assignLightUniforms(uniforms)

		const vertSrc = resolveShaderTemplate(impostorVert)
			.replace('%%WIND%%', WIND_GLSL)
			.replace('%%TREE_SQUALL%%', TREE_SQUALL_GLSL)
		const fragSrc = resolveShaderTemplate(impostorFrag)
			.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
			.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL)

		const mat = new ShaderMaterial({
			uniforms,
			vertexShader: vertSrc,
			fragmentShader: fragSrc,
			side: DoubleSide,
			lights: true,
		})
		Object.assign(mat.uniforms, AP_UNIFORMS, windUniforms, {
			uHazeDensity: hazeDensityUniform,
			uWindFrame: windFrameUniform,
		})

		const depthMat = new ShaderMaterial({
			uniforms: {
				uTreeAlbedo: { value: impostorAlbedo },
				uTreeFrames: { value: treeFrames },
			},
			vertexShader: resolveShaderTemplate(impostorDepthVert),
			fragmentShader: resolveShaderTemplate(impostorDepthFrag),
			side: DoubleSide,
		})

		return { impostorMaterial: mat, impostorDepthMaterial: depthMat }
	}, [impostorAlbedo, impostorNormal])

	useEffect(() => {
		return () => {
			impostorMaterial.dispose()
			impostorDepthMaterial.dispose()
		}
	}, [impostorMaterial, impostorDepthMaterial])

	useEffect(() => {
		impostorMaterial.uniforms.uBounceColor.value.copy(lighting.bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)
	}, [impostorMaterial, lighting])

	const terrainQueries = useMemo(() => ({
		sampleHeight: terrain.sampleHeight,
		sampleChannel: terrain.sampleChannel,
		getEntryForWorld: terrain.getEntryForWorld,
		terrainSize: terrain.terrainSize,
		terrainHeightScale: terrain.terrainHeightScale,
		waterHeight: terrain.waterHeight,
		paramsVersion: terrain.paramsVersion,
		computeVersion: terrain.computeVersion,
	}), [
		terrain.sampleHeight,
		terrain.sampleChannel,
		terrain.getEntryForWorld,
		terrain.terrainSize,
		terrain.terrainHeightScale,
		terrain.waterHeight,
		terrain.paramsVersion,
		terrain.computeVersion,
	])

	// 3D mesh buckets (LOD 0–2)
	const tileBucketsRef = useRef(new Map())
	const bucketCache = useRef(new Map())
	const dirtyBuckets = useRef(new Set())

	// Unified multi-angle impostor buckets (2 total: 'mid' shadow-casting, 'far' non-shadow)
	const tileImpostorTiersRef = useRef(new Map())
	const impostorBucketsRef = useRef({
		mid: { castsShadow: true, chunks: new Map(), mesh: null, capacity: 0 },
		far: { castsShadow: false, chunks: new Map(), mesh: null, capacity: 0 },
	})
	const dirtyImpostorTiers = useRef(new Set())

	const visibleTileKeys = useRef(new Set())
	const tileRootTierRef = useRef(new Map())
	const pendingTiles = useRef([])
	const queuedKeys = useRef(new Set())
	const prevInvalidKey = useRef(null)
	const prevVegetationModels = useRef(null)
	const sceneGroupRef = useRef(null)

	const teardown = () => {
		for (const bucket of bucketCache.current.values()) {
			if (bucket.mesh) {
				sceneGroupRef.current?.remove(bucket.mesh)
				bucket.mesh.dispose()
			}
			if (bucket.fringeMesh) {
				sceneGroupRef.current?.remove(bucket.fringeMesh)
				bucket.fringeMesh.dispose()
			}
		}
		bucketCache.current.clear()
		tileBucketsRef.current.clear()
		dirtyBuckets.current = new Set()

		for (const tier of Object.values(impostorBucketsRef.current)) {
			if (tier.mesh) {
				sceneGroupRef.current?.remove(tier.mesh)
				tier.mesh.geometry.dispose()
				tier.mesh = null
				tier.capacity = 0
			}
			tier.chunks.clear()
		}
		tileImpostorTiersRef.current.clear()
		dirtyImpostorTiers.current = new Set()

		visibleTileKeys.current = new Set()
		tileRootTierRef.current.clear()
		pendingTiles.current = []
		queuedKeys.current = new Set()
	}

	useEffect(() => {
		if (!vegetationModels) {
			if (bucketCache.current.size > 0 || tileBucketsRef.current.size > 0 || tileImpostorTiersRef.current.size > 0) {
				teardown()
				useTerrainStore.getState().invalidateShadows()
			}
			return
		}

		const invalidKey = `${terrainQueries.paramsVersion}-${terrainQueries.terrainHeightScale}-${terrainQueries.waterHeight}-${vegetationDensity}-${minTileSize}`
		if (invalidKey !== prevInvalidKey.current || vegetationModels !== prevVegetationModels.current) {
			teardown()
			prevInvalidKey.current = invalidKey
			prevVegetationModels.current = vegetationModels
		}

		const vegRange = performanceDegraded ? VEG_TILE_RANGE_DEGRADED : VEG_TILE_RANGE_HIGH
		const vegKeepRange = vegRange + 400
		const camX = camera.position.x
		const camZ = camera.position.z

		const nextVisibleTileKeys = new Set()
		const inRangeNodes = []
		for (let i = 0; i < leafTiles.length; i++) {
			const { node } = leafTiles[i]
			const half = node.size * 0.5
			const dx = Math.max(0, Math.abs(node.centerX - camX) - half)
			const dz = Math.max(0, Math.abs(node.centerZ - camZ) - half)
			const distSq = dx * dx + dz * dz
			const alreadyLoaded = tileBucketsRef.current.has(node.key) || tileImpostorTiersRef.current.has(node.key)
			const limit = alreadyLoaded ? vegKeepRange : vegRange
			if (distSq <= limit * limit) {
				nextVisibleTileKeys.add(node.key)
				inRangeNodes.push(node)
			}
		}

		for (const tileKey of visibleTileKeys.current) {
			if (nextVisibleTileKeys.has(tileKey)) continue

			const bucketKeys = tileBucketsRef.current.get(tileKey)
			if (bucketKeys) {
				for (const key of bucketKeys) {
					const bucket = bucketCache.current.get(key)
					if (bucket && bucket.chunks.delete(tileKey)) dirtyBuckets.current.add(key)
				}
			}
			tileBucketsRef.current.delete(tileKey)

			const impTier = tileImpostorTiersRef.current.get(tileKey)
			if (impTier) {
				if (impostorBucketsRef.current[impTier].chunks.delete(tileKey)) {
					dirtyImpostorTiers.current.add(impTier)
				}
				tileImpostorTiersRef.current.delete(tileKey)
			}
			tileRootTierRef.current.delete(tileKey)
		}

		for (const node of inRangeNodes) {
			if (queuedKeys.current.has(node.key)) {
				continue
			}
			// Wait until this tile's root heightmap has finished baking for the active paramsVersion
			// so seed/moisture/erosion changes never place stale trees on outdated terrain.
			const rootEntry = terrainQueries.getEntryForWorld?.(node.centerX, node.centerZ, node.size)
			if (!rootEntry || rootEntry.paramsVersion !== terrainQueries.paramsVersion) {
				continue
			}

			const alreadyBuilt = tileBucketsRef.current.has(node.key) || tileImpostorTiersRef.current.has(node.key)
			if (alreadyBuilt) {
				// Re-snap tile trees only if this tile upgraded from Tier 0 (16.4m/texel) to the
				// 512m Detail Tier (4.1m/texel) after streaming in.
				const builtTier = tileRootTierRef.current.get(node.key)
				if (builtTier === rootEntry.tier || builtTier !== 0) {
					continue
				}
				const oldBuckets = tileBucketsRef.current.get(node.key)
				if (oldBuckets) {
					for (const key of oldBuckets) {
						const bucket = bucketCache.current.get(key)
						if (bucket && bucket.chunks.delete(node.key)) dirtyBuckets.current.add(key)
					}
				}
				tileBucketsRef.current.delete(node.key)
				const oldImp = tileImpostorTiersRef.current.get(node.key)
				if (oldImp) {
					if (impostorBucketsRef.current[oldImp].chunks.delete(node.key)) {
						dirtyImpostorTiers.current.add(oldImp)
					}
					tileImpostorTiersRef.current.delete(node.key)
				}
				tileRootTierRef.current.delete(node.key)
			}

			pendingTiles.current.push(node)
			queuedKeys.current.add(node.key)
		}

		if (pendingTiles.current.length > 1) {
			pendingTiles.current.sort((a, b) => {
				const ax = a.centerX - camX
				const az = a.centerZ - camZ
				const bx = b.centerX - camX
				const bz = b.centerZ - camZ
				return (ax * ax + az * az) - (bx * bx + bz * bz)
			})
		}

		visibleTileKeys.current = nextVisibleTileKeys
	}, [leafTiles, vegetationModels, terrainQueries, vegetationDensity, minTileSize, camera, performanceDegraded])

	useFrame(() => {
		const l = getLighting()
		const degraded = useTerrainStore.getState().performanceDegraded
		const fade = degraded ? IMPOSTOR_FADE_DEGRADED : IMPOSTOR_FADE_HIGH
		impostorMaterial.uniforms.uImpostorFade.value.set(fade[0], fade[1])
		impostorMaterial.uniforms.uBounceColor.value.copy(l.bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)

		if (!vegetationModels || !sceneGroupRef.current) return
		const queue = pendingTiles.current
		const dirty = dirtyBuckets.current
		const dirtyImp = dirtyImpostorTiers.current
		if (queue.length === 0 && dirty.size === 0 && dirtyImp.size === 0) return

		const start = performance.now()

		while (queue.length > 0 && performance.now() - start < FRAME_BUDGET_MS) {
			const node = queue.shift()
			queuedKeys.current.delete(node.key)
			if (!visibleTileKeys.current.has(node.key)) continue
			if (tileBucketsRef.current.has(node.key) || tileImpostorTiersRef.current.has(node.key)) continue
			const rootEntry = terrainQueries.getEntryForWorld?.(node.centerX, node.centerZ, node.size)
			if (!rootEntry || rootEntry.paramsVersion !== terrainQueries.paramsVersion) continue

			const castsShadow = node.size <= SHADOW_MAX_TILE_SIZE
			const bucketKeys = []
			const impParts = []
			let impTotalCount = 0

			for (let typeIndex = 0; typeIndex < vegetationModels.length; typeIndex++) {
				const vt = vegetationModels[typeIndex]
				const actualLod = resolveVegetationLod(node.lod, vt)
				if (actualLod === -1) continue

				if (actualLod === -2) {
					// Distant LOD 3+: pack compact multi-angle impostor attributes
					const imp = generateVegetationImpostorsForType(
						node,
						terrainQueries,
						vt.definition,
						typeIndex,
						vt.impostorTypeIndex,
						minTileSize,
						vegetationDensity
					)
					if (imp.count > 0) {
						impParts.push(imp)
						impTotalCount += imp.count
					}
					continue
				}

				const lodMeshes = vt.lods[actualLod]
				if (!lodMeshes) continue

				const matrixData = generateVegetationForType(node, terrainQueries, vt.definition, typeIndex, minTileSize, vegetationDensity)
				if (matrixData.length === 0) continue

				for (let meshIndex = 0; meshIndex < lodMeshes.length; meshIndex++) {
					const meshData = lodMeshes[meshIndex]
					const composed = composeInstanceMatrices(matrixData, meshData.transform)
					const key = getBucketKey(typeIndex, actualLod, meshIndex, castsShadow)
					let bucket = bucketCache.current.get(key)
					if (!bucket) {
						bucket = { key, meshData, castsShadow, chunks: new Map(), mesh: null, capacity: 0 }
						bucketCache.current.set(key, bucket)
					}
					bucket.chunks.set(node.key, composed)
					dirty.add(key)
					bucketKeys.push(key)
				}
			}

			if (impTotalCount > 0) {
				let origins, shapes
				if (impParts.length === 1) {
					origins = impParts[0].origins
					shapes = impParts[0].shapes
				} else {
					origins = new Float32Array(impTotalCount * 3)
					shapes = new Float32Array(impTotalCount * 4)
					let oOff = 0, sOff = 0
					for (let i = 0; i < impParts.length; i++) {
						origins.set(impParts[i].origins, oOff)
						shapes.set(impParts[i].shapes, sOff)
						oOff += impParts[i].origins.length
						sOff += impParts[i].shapes.length
					}
				}
				const tierKey = castsShadow ? 'mid' : 'far'
				impostorBucketsRef.current[tierKey].chunks.set(node.key, { origins, shapes, count: impTotalCount })
				tileImpostorTiersRef.current.set(node.key, tierKey)
				dirtyImp.add(tierKey)
			}

			tileBucketsRef.current.set(node.key, bucketKeys)
			tileRootTierRef.current.set(node.key, rootEntry.tier)
		}

		let shadowChanged = false
		for (const key of dirty) {
			dirty.delete(key)
			const bucket = bucketCache.current.get(key)
			if (bucket) {
				syncBucketMesh(bucket, sceneGroupRef.current)
				if (bucket.castsShadow) shadowChanged = true
				if (!bucket.mesh && bucket.chunks.size === 0) bucketCache.current.delete(key)
			}
			if (performance.now() - start >= FRAME_BUDGET_MS) break
		}

		for (const tierKey of dirtyImp) {
			dirtyImp.delete(tierKey)
			const tier = impostorBucketsRef.current[tierKey]
			syncImpostorBucketMesh(tier, sceneGroupRef.current, impostorMaterial, impostorDepthMaterial)
			if (tier.castsShadow) shadowChanged = true
		}

		if (shadowChanged) useTerrainStore.getState().invalidateShadows()
	})

	useEffect(() => {
		return () => teardown()
	}, [])

	// Register all 3D tree materials (core + soft fringe) + shared impostor material with CSM
	const vegMaterials = useMemo(() => {
		if (!vegetationModels) return null
		const materials = new Set([impostorMaterial])
		for (const vt of vegetationModels) {
			for (const meshes of Object.values(vt.lods)) {
				for (const meshData of meshes) {
					materials.add(meshData.material)
					if (meshData.fringeMaterial) materials.add(meshData.fringeMaterial)
				}
			}
		}
		return Array.from(materials)
	}, [vegetationModels, impostorMaterial])
	useCSMMaterial(vegMaterials)

	return <group ref={sceneGroupRef} name='Vegetation' />
}

const Vegetation = ({ leafTiles }) => {
	const terrain = useTerrainContext()
	const { minTileSize, vegetationEnabled, vegetationDensity, performanceDegraded } = useTerrainStore(
		useShallow((s) => ({
			minTileSize: s.minTileSize,
			vegetationEnabled: s.vegetationEnabled,
			vegetationDensity: s.vegetationDensity,
			performanceDegraded: s.performanceDegraded,
		}))
	)

	if (!vegetationEnabled || leafTiles.length === 0) return null

	return (
		<VegetationInstances
			leafTiles={leafTiles}
			terrain={terrain}
			minTileSize={minTileSize}
			vegetationDensity={vegetationDensity}
			performanceDegraded={performanceDegraded}
		/>
	)
}

export default Vegetation
