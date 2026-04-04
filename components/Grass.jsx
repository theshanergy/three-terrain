import { useRef, useMemo, useEffect } from 'react'
import { useFrame, useLoader } from '@react-three/fiber'
import { InstancedBufferGeometry, InstancedBufferAttribute, BufferAttribute, RawShaderMaterial, Vector3, TextureLoader, RepeatWrapping } from 'three'

import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { useShallow } from 'zustand/react/shallow'
import { BUFFER_SIZE } from '../config/renderer'
import { setColorHex, computeFogDensity } from '../utils/uniforms'
import { hexToFloat3 } from '../utils/math'
import simplex from '../utils/simplex'

import grassVert from '../shaders/grass/grass.vert.glsl?raw'
import grassFrag from '../shaders/grass/grass.frag.glsl?raw'
import terrainNormalGlsl from '../shaders/terrain/terrain_normal.glsl?raw'

// Blade mesh constants (match terra)
const BLADE_SEGS = 4
const BLADE_VERTS = (BLADE_SEGS + 1) * 2
const BLADE_INDICES = BLADE_SEGS * 12
const BLADE_WIDTH = 0.15
const BLADE_HEIGHT_MIN = 2.25
const BLADE_HEIGHT_MAX = 3.0

const NUM_BLADES = 500000
const PATCH_RADIUS = 150.0
const PATCH_SIZE = PATCH_RADIUS * 2.0

const nrand = () => Math.random() * 2.0 - 1.0

// Halve the Y component so blades get more lateral contrast, then re-normalize.
// Writes result into `out` in-place to avoid allocations.
function writeLightDir(src, out) {
	out[0] = src[0]
	out[1] = src[1] * 0.5
	out[2] = src[2]
	const l = Math.hypot(out[0], out[1], out[2])
	out[0] /= l
	out[1] /= l
	out[2] /= l
}

// ---------- buffer builders (straight port from terra) ----------

function initBladeIndices(id) {
	let vc1 = 0,
		vc2 = BLADE_VERTS,
		i = 0
	for (let seg = 0; seg < BLADE_SEGS; seg++) {
		id[i++] = vc1
		id[i++] = vc1 + 1
		id[i++] = vc1 + 2
		id[i++] = vc1 + 2
		id[i++] = vc1 + 1
		id[i++] = vc1 + 3
		vc1 += 2
	}
	for (let seg = 0; seg < BLADE_SEGS; seg++) {
		id[i++] = vc2 + 2
		id[i++] = vc2 + 1
		id[i++] = vc2
		id[i++] = vc2 + 3
		id[i++] = vc2 + 1
		id[i++] = vc2 + 2
		vc2 += 2
	}
}

function initBladeOffsets(offset, numBlades, radius) {
	for (let i = 0; i < numBlades; i++) {
		offset[i * 4 + 0] = nrand() * radius
		offset[i * 4 + 1] = nrand() * radius
		offset[i * 4 + 2] = 0.0
		offset[i * 4 + 3] = Math.PI * 2.0 * Math.random()
	}
}

function initBladeShapes(shape, numBlades, offset) {
	for (let i = 0; i < numBlades; i++) {
		let noise = Math.abs(simplex(offset[i * 4] * 0.03, offset[i * 4 + 1] * 0.03))
		noise = noise * noise * noise * 5.0
		shape[i * 4 + 0] = BLADE_WIDTH + Math.random() * BLADE_WIDTH * 0.5
		shape[i * 4 + 1] = BLADE_HEIGHT_MIN + Math.pow(Math.random(), 4.0) * (BLADE_HEIGHT_MAX - BLADE_HEIGHT_MIN) + noise
		shape[i * 4 + 2] = Math.random() * 0.3
		shape[i * 4 + 3] = 0.05 + Math.random() * 0.3
	}
}

function initBladeVertexIndices(vindex) {
	for (let i = 0; i < vindex.length; i++) vindex[i] = i
}

// ---------- component ----------

const Grass = () => {
	const terrain = useTerrainContext()

	// grassColor and grassWindIntensity are extracted from terrainLayers at preset
	// application time and kept as top-level store values for performant live editing.
	const { waterHeight, grassColor, grassWindIntensity, grassEnabled, sunDirection, sunColor, skyColorHorizon, viewRange, rootSize } = useTerrainStore(
		useShallow((s) => ({
			waterHeight: s.waterHeight,
			grassColor: s.grassColor,
			grassWindIntensity: s.grassWindIntensity,
			grassEnabled: s.vegetationEnabled && s.grassEnabled,
			sunDirection: s.sunDirection,
			sunColor: s.sunColor,
			skyColorHorizon: s.skyColorHorizon,
			viewRange: s.viewRange,
			rootSize: s.rootSize,
		})),
	)

	// Grass blade texture (useLoader provides caching and Suspense integration)
	const bladeTexture = useLoader(TextureLoader, '/assets/images/ground/grass_blade.jpg')
	useEffect(() => {
		bladeTexture.wrapS = bladeTexture.wrapT = RepeatWrapping
		bladeTexture.needsUpdate = true
	}, [bladeTexture])

	// Build instanced geometry + material when the heightmap becomes available
	const { geometry, material } = useMemo(() => {
		const { heightmapTexture, detailTexture, coverageOrigin, coverageSize, terrainHeightScale, terrainSize } = terrain
		if (!heightmapTexture) return {}

		// Buffers
		const indexBuf = new Uint16Array(BLADE_INDICES)
		const offsetBuf = new Float32Array(4 * NUM_BLADES)
		const shapeBuf = new Float32Array(4 * NUM_BLADES)
		const vindexBuf = new Float32Array(BLADE_VERTS * 2)

		initBladeIndices(indexBuf)
		initBladeOffsets(offsetBuf, NUM_BLADES, PATCH_RADIUS)
		initBladeShapes(shapeBuf, NUM_BLADES, offsetBuf)
		initBladeVertexIndices(vindexBuf)

		const geo = new InstancedBufferGeometry()
		geo.setAttribute('vindex', new BufferAttribute(vindexBuf, 1))
		geo.setAttribute('shape', new InstancedBufferAttribute(shapeBuf, 4))
		geo.setAttribute('offset', new InstancedBufferAttribute(offsetBuf, 4))
		geo.setIndex(new BufferAttribute(indexBuf, 1))

		// Prepare vertex shader defines
		const vertSrc = grassVert
			.replace('%%BLADE_HEIGHT_TALL%%', (BLADE_HEIGHT_MAX * 1.5).toFixed(1))
			.replace('%%BLADE_SEGS%%', BLADE_SEGS.toFixed(1))
			.replace('%%PATCH_SIZE%%', PATCH_SIZE.toFixed(1))
			.replace('%%HEIGHTMAP_SIZE%%', BUFFER_SIZE.toFixed(1))
			.replace('%%TERRAIN_NORMAL%%', terrainNormalGlsl)

		// Light direction (halve the Y component for more contrast on blades)
		const ld = [0, 0, 0]
		writeLightDir(sunDirection, ld)

		const fogDensity = computeFogDensity(viewRange, rootSize)

		const mat = new RawShaderMaterial({
			uniforms: {
				sunColor: { value: hexToFloat3(sunColor) },
				lightDir: { value: ld },
				time: { value: 0.0 },
				map: { value: bladeTexture },
				uHeightmap: { value: heightmapTexture },
				uDetailNoise: { value: detailTexture },
				uCoverageOrigin: { value: [coverageOrigin[0], coverageOrigin[1]] },
				uCoverageSize: { value: coverageSize },
				uTerrainSize: { value: terrainSize },
				uTerrainHeightScale: { value: terrainHeightScale },
				camDir: { value: [1.0, 0.0, 0.0] },
				drawPos: { value: [0.0, 0.0] },
				fogColor: { value: hexToFloat3(skyColorHorizon) },
				fogDensity: { value: fogDensity },
				grassFogFar: { value: PATCH_SIZE },
				grassColor: { value: hexToFloat3(grassColor) },
				waterHeight: { value: waterHeight },
				windIntensity: { value: grassWindIntensity },
			},
			vertexShader: vertSrc,
			fragmentShader: grassFrag,
			transparent: true,
			depthWrite: true,
		})

		return { geometry: geo, material: mat }
	}, [terrain.heightmapTexture])

	// Keep uniforms in sync with store changes (mutate arrays in-place to avoid allocations)
	useEffect(() => {
		if (!material) return
		const u = material.uniforms
		u.waterHeight.value = waterHeight
		u.windIntensity.value = grassWindIntensity
		writeLightDir(sunDirection, u.lightDir.value)
		setColorHex(u.sunColor, sunColor)
		setColorHex(u.grassColor, grassColor)
		setColorHex(u.fogColor, skyColorHorizon)
		u.fogDensity.value = computeFogDensity(viewRange, rootSize)
	}, [material, waterHeight, grassColor, grassWindIntensity, sunDirection, sunColor, skyColorHorizon, viewRange, rootSize])

	// Refs to track last-assigned terrain textures so we only update on change
	const _prevHeightMap = useRef(null)
	const _prevDetailNoise = useRef(null)

	// Per-frame uniform updates
	const _dir = useMemo(() => new Vector3(), [])
	useFrame(({ camera, clock }) => {
		if (!material) return
		const u = material.uniforms

		u.time.value = clock.getElapsedTime()
		camera.getWorldDirection(_dir)
		u.camDir.value[0] = _dir.x
		u.camDir.value[1] = _dir.y
		u.camDir.value[2] = _dir.z
		u.drawPos.value[0] = camera.position.x
		u.drawPos.value[1] = camera.position.z

		// Keep coverage in sync (slides as camera moves)
		u.uCoverageOrigin.value[0] = terrain.coverageOrigin[0]
		u.uCoverageOrigin.value[1] = terrain.coverageOrigin[1]
		u.uCoverageSize.value = terrain.coverageSize
		if (terrain.heightmapTexture !== _prevHeightMap.current) {
			u.uHeightmap.value = terrain.heightmapTexture
			_prevHeightMap.current = terrain.heightmapTexture
		}
		if (terrain.detailTexture !== _prevDetailNoise.current) {
			u.uDetailNoise.value = terrain.detailTexture
			_prevDetailNoise.current = terrain.detailTexture
		}
	})

	// Dispose
	useEffect(() => {
		return () => {
			if (geometry) geometry.dispose()
			if (material) material.dispose()
		}
	}, [geometry, material])

	if (!geometry || !material || !grassEnabled) return null

	return <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={10} />
}

export default Grass
