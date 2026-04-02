import { useRef, useMemo, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import {
	InstancedBufferGeometry,
	InstancedBufferAttribute,
	BufferAttribute,
	RawShaderMaterial,
	Sphere,
	Vector3,
	TextureLoader,
	RepeatWrapping,
} from 'three'

import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { BUFFER_SIZE } from '../config/terrain'
import simplex from '../utils/simplex'

import grassVert from '../shaders/grass/grass.vert.glsl?raw'
import grassFrag from '../shaders/grass/grass.frag.glsl?raw'

// Blade mesh constants (match terra)
const BLADE_SEGS = 4
const BLADE_VERTS = (BLADE_SEGS + 1) * 2
const BLADE_INDICES = BLADE_SEGS * 12
const BLADE_WIDTH = 0.15
const BLADE_HEIGHT_MIN = 2.25
const BLADE_HEIGHT_MAX = 3.0

const NUM_BLADES = 150000
const PATCH_RADIUS = 100.0
const WIND_INTENSITY = 1.5

const nrand = () => Math.random() * 2.0 - 1.0

// Halve the Y component so blades get more lateral contrast, then re-normalize.
function computeLightDir(sunDirection) {
	const ld = [...sunDirection]
	ld[1] *= 0.5
	const ll = Math.sqrt(ld[0] * ld[0] + ld[1] * ld[1] + ld[2] * ld[2])
	return [ld[0] / ll, ld[1] / ll, ld[2] / ll]
}

// ---------- buffer builders (straight port from terra) ----------

function initBladeIndices(id) {
	let vc1 = 0, vc2 = BLADE_VERTS, i = 0
	for (let seg = 0; seg < BLADE_SEGS; seg++) {
		id[i++] = vc1; id[i++] = vc1 + 1; id[i++] = vc1 + 2
		id[i++] = vc1 + 2; id[i++] = vc1 + 1; id[i++] = vc1 + 3
		vc1 += 2
	}
	for (let seg = 0; seg < BLADE_SEGS; seg++) {
		id[i++] = vc2 + 2; id[i++] = vc2 + 1; id[i++] = vc2
		id[i++] = vc2 + 3; id[i++] = vc2 + 1; id[i++] = vc2 + 2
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
	const meshRef = useRef()
	const terrain = useTerrainContext()

	// Grass blade texture (loaded once)
	const bladeTexture = useMemo(() => {
		const tex = new TextureLoader().load('/assets/images/ground/grass_blade.jpg')
		tex.wrapS = tex.wrapT = RepeatWrapping
		return tex
	}, [])

	// Build instanced geometry + material when the heightmap becomes available
	const { geometry, material } = useMemo(() => {
		const { heightmapTexture, detailTexture, coverageOrigin, coverageSize, terrainHeightScale } = terrain
		if (!heightmapTexture) return {}

		const waterHeight = useTerrainStore.getState().waterHeight
		const grassHeight = useTerrainStore.getState().grassHeight
		const grassColor = useTerrainStore.getState().grassColor
		const sunDirection = useTerrainStore.getState().sunDirection
		const skyColorHorizon = useTerrainStore.getState().skyColorHorizon
		const viewRange = useTerrainStore.getState().viewRange
		const rootSize = useTerrainStore.getState().rootSize
		const terrainSize = useTerrainStore.getState().terrainSize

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
		geo.boundingSphere = new Sphere(new Vector3(), PATCH_RADIUS * 10000.0)
		geo.setAttribute('vindex', new BufferAttribute(vindexBuf, 1))
		geo.setAttribute('shape', new InstancedBufferAttribute(shapeBuf, 4))
		geo.setAttribute('offset', new InstancedBufferAttribute(offsetBuf, 4))
		geo.setIndex(new BufferAttribute(indexBuf, 1))

		// Prepare vertex shader defines
		const PATCH_SIZE = PATCH_RADIUS * 2.0
		const vertSrc = grassVert
			.replace('%%BLADE_HEIGHT_TALL%%', (BLADE_HEIGHT_MAX * 1.5).toFixed(1))
			.replace('%%BLADE_SEGS%%', BLADE_SEGS.toFixed(1))
			.replace('%%PATCH_SIZE%%', PATCH_SIZE.toFixed(1))
			.replace('%%HEIGHTMAP_SIZE%%', BUFFER_SIZE.toFixed(1))

		// Light direction (halve the Y component for more contrast on blades)
		const ld = computeLightDir(sunDirection)

		const fogDensity = 1.0 / (viewRange * rootSize)
		const grassFogFar = PATCH_RADIUS * 2.0

		const mat = new RawShaderMaterial({
			uniforms: {
				lightDir:           { value: ld },
				time:               { value: 0.0 },
				map:                { value: bladeTexture },
				heightMap:          { value: heightmapTexture },
				detailNoise:        { value: detailTexture },
				coverageOrigin:     { value: [coverageOrigin[0], coverageOrigin[1]] },
				coverageSize:       { value: coverageSize },
				terrainSize:        { value: terrainSize },
				terrainHeightScale: { value: terrainHeightScale },
				camDir:             { value: [1.0, 0.0, 0.0] },
				drawPos:            { value: [0.0, 0.0] },
				fogColor:           { value: [...skyColorHorizon] },
				fogDensity:         { value: fogDensity },
				grassFogFar:        { value: grassFogFar },
				grassColor:         { value: [...grassColor] },
				waterHeight:        { value: waterHeight },
				grassHeight:        { value: grassHeight },
				windIntensity:      { value: WIND_INTENSITY },
			},
			vertexShader: vertSrc,
			fragmentShader: grassFrag,
			transparent: true,
			depthWrite: true,
		})

		return { geometry: geo, material: mat }
	}, [terrain.heightmapTexture])

	// Subscribe to store values that affect uniforms
	const waterHeight = useTerrainStore((s) => s.waterHeight)
	const grassHeight = useTerrainStore((s) => s.grassHeight)
	const grassColor = useTerrainStore((s) => s.grassColor)
	const sunDirection = useTerrainStore((s) => s.sunDirection)
	const skyColorHorizon = useTerrainStore((s) => s.skyColorHorizon)
	const viewRange = useTerrainStore((s) => s.viewRange)
	const rootSize = useTerrainStore((s) => s.rootSize)

	// Keep uniforms in sync with store changes
	useEffect(() => {
		if (!material) return
		const u = material.uniforms
		u.waterHeight.value = waterHeight
		u.grassHeight.value = grassHeight
		u.lightDir.value = computeLightDir(sunDirection)
		u.grassColor.value = [...grassColor]
		u.fogColor.value = [...skyColorHorizon]
		u.fogDensity.value = 1.0 / (viewRange * rootSize)
	}, [material, waterHeight, grassHeight, grassColor, sunDirection, skyColorHorizon, viewRange, rootSize])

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
		u.coverageOrigin.value[0] = terrain.coverageOrigin[0]
		u.coverageOrigin.value[1] = terrain.coverageOrigin[1]
		u.coverageSize.value = terrain.coverageSize
		u.heightMap.value = terrain.heightmapTexture
		u.detailNoise.value = terrain.detailTexture
	})

	// Dispose
	useEffect(() => {
		return () => {
			if (geometry) geometry.dispose()
			if (material) material.dispose()
		}
	}, [geometry, material])

	if (!geometry || !material) return null

	return (
		<mesh
			ref={meshRef}
			geometry={geometry}
			material={material}
			frustumCulled={false}
			renderOrder={10}
		/>
	)
}

export default Grass
