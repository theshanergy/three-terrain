import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
	DoubleSide,
	Frustum,
	Matrix4,
	Mesh,
	ShaderMaterial,
	UniformsLib,
	UniformsUtils,
	Vector2,
	Vector3,
	Vector4,
} from 'three'
import { useShallow } from 'zustand/react/shallow'

import { useTerrainContext } from '../context/TerrainContext'
import { releaseOnLoss } from '../utils/contextRecovery'
import useTerrainStore from '../store/terrainStore'
import { getLighting, weatherFrame } from '../store/environmentStore'
import useCSMMaterial from '../hooks/useCSMMaterial'
import { TERRAIN_DEFAULTS } from '../config/terrain'
import { NO_REFLECTION_LAYER } from '../config/renderer'
import { hexToFloat3 } from '../utils/math'
import { getGrassVegetation } from '../utils/terrain/layerUtils'
import { getMeadowFoliageAtlas } from '../utils/grass/foliageAtlas'
import { getMeadowNoiseTexture } from '../utils/grass/meadowNoiseTexture'
import { GrassField, GRASS_FIELD_REBUILD_DIST } from '../utils/grass/grassField'
import {
	buildGrassRingPlans,
	buildRingInstancedGeometry,
	selectRingTiles,
} from '../utils/grass/grassGeometry'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { weatherUniforms } from '../utils/environment/weatherUniforms'
import { WIND_GLSL, windUniforms } from '../utils/environment/windField'

import grassVertTemplate from '../shaders/grass/grass.vert.glsl?raw'
import grassFragTemplate from '../shaders/grass/grass.frag.glsl?raw'

/**
 * Stream herbaceous cover around the viewer with the terrain height and sunlight fields.
 * Connected directly to the unified ORE wind field, weather wetness, cloud shadows, bounce color,
 * and analytic aerial perspective.
 */

const KIND_ID = { meadow: 0, stalks: 1, flowers: 2 }

const DEFAULT_GRASS_HEX = getGrassVegetation(TERRAIN_DEFAULTS.terrainLayers)?.color ?? '#8da647'
const DEFAULT_GRASS_RGB = hexToFloat3(DEFAULT_GRASS_HEX)

const _frustum = new Frustum()
const _projScreen = new Matrix4()

function computeGrassTint(hex, outVec3) {
	const rgb = hexToFloat3(hex)
	const rx = DEFAULT_GRASS_RGB[0] > 1e-4 ? rgb[0] / DEFAULT_GRASS_RGB[0] : 1
	const ry = DEFAULT_GRASS_RGB[1] > 1e-4 ? rgb[1] / DEFAULT_GRASS_RGB[1] : 1
	const rz = DEFAULT_GRASS_RGB[2] > 1e-4 ? rgb[2] / DEFAULT_GRASS_RGB[2] : 1
	outVec3.set(
		Math.max(0.05, Math.min(3.0, rx)),
		Math.max(0.05, Math.min(3.0, ry)),
		Math.max(0.05, Math.min(3.0, rz)),
	)
}

function buildVertexShader({ kind, salt, normalMix, textured }, grid, cellsPerTile) {
	const defines = []
	if (textured) defines.push('#define GRASS_TEXTURED')

	return grassVertTemplate
		.replace('%%WIND_GLSL%%', WIND_GLSL)
		.replace('%%GRASS_KIND%%', String(KIND_ID[kind]))
		.replace('%%RING_CELLS%%', String(cellsPerTile))
		.replace('%%RING_GRID%%', String(grid))
		.replace('%%RING_SALT%%', salt.toFixed(1))
		.replace('%%RING_NORMAL_MIX%%', normalMix.toFixed(2))
		.replace('%%DEFINES%%', defines.join('\n'))
		.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL)
}

function buildFragmentShader(textured) {
	const defines = []
	if (textured) defines.push('#define GRASS_TEXTURED')

	return grassFragTemplate
		.replace('%%DEFINES%%', defines.join('\n'))
		.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
}

function hideAllLayers(layers) {
	for (const { geometry, mesh } of layers) {
		geometry.instanceCount = 0
		mesh.visible = false
	}
}

function GrassFieldSystem({ performanceDegraded }) {
	const { gl } = useThree()
	const terrain = useTerrainContext()
	const { computeVersion, paramsVersion, macroShadowTexture, macroShadowRect } = terrain
	const groupRef = useRef(null)

	const {
		grassColor,
		terrainSize,
		terrainHeightScale,
		waterHeight,
		terrainLayers,
		worldSeed,
		continentFrequency,
		moistureFrequency,
		minTileSize,
		tileResolution,
	} = useTerrainStore(
		useShallow((s) => ({
			grassColor: s.grassColor,
			terrainSize: s.terrainSize,
			terrainHeightScale: s.terrainHeightScale,
			waterHeight: s.waterHeight,
			terrainLayers: s.terrainLayers,
			worldSeed: s.worldSeed,
			continentFrequency: s.continentFrequency,
			moistureFrequency: s.moistureFrequency,
			minTileSize: s.minTileSize,
			tileResolution: s.tileResolution,
		})),
	)

	const fieldRef = useRef(null)
	if (!fieldRef.current) {
		fieldRef.current = new GrassField()
	}
	const field = fieldRef.current
	const fieldDirtyRef = useRef(true)

	const ringConfig = useMemo(
		() =>
			performanceDegraded
				? { count: 75_000, patchRadius: 40, bladeSegments: 2 }
				: { count: 220_000, patchRadius: 56, bladeSegments: 3 },
		[performanceDegraded],
	)

	const { layers, materials, sharedUniforms, patchRadius } = useMemo(() => {
		const state = useTerrainStore.getState()
		const foliageAtlas = getMeadowFoliageAtlas()
		const meadowNoise = getMeadowNoiseTexture()

		const tintVec = new Vector3(1, 1, 1)
		computeGrassTint(state.grassColor ?? DEFAULT_GRASS_HEX, tintVec)

		const shared = {
			drawPos: { value: new Vector2() },
			uField: { value: field.texture },
			uFieldOrigin: { value: field.origin },
			uFieldExtent: { value: field.extent },
			uFieldHeightOrigin: { value: field.heightOrigin },
			uMacroShadow: { value: macroShadowTexture },
			uMacroShadowRect: { value: macroShadowRect },
			uDetailNoise: { value: meadowNoise },
			uFoliage: { value: foliageAtlas },
			uGrassTint: { value: tintVec },
			uBounceColor: { value: getLighting().bounceColor.clone() },
			uHazeDensity: hazeDensityUniform,
			uWetRoad: weatherUniforms.uWetRoad,
			...AP_UNIFORMS,
		}

		const { rings, girth, reach } = buildGrassRingPlans(ringConfig)
		const opaqueFrag = buildFragmentShader(false)
		const texturedFrag = buildFragmentShader(true)

		const built = rings.map(plan => {
			const { geometry, grid, cellsPerTile, spacing } = buildRingInstancedGeometry(plan)
			const tiles = geometry.getAttribute('aTile')
			const ownUniforms = {
				uSpacing: { value: spacing },
				uRing: { value: new Vector4(...plan.ring) },
				uBaseShade: { value: plan.baseShade },
				uGirth: { value: girth },
				uReach: { value: reach },
			}
			const material = new ShaderMaterial({
				defines: {
					...(macroShadowTexture ? { USE_MACRO_SHADOW: 1 } : {}),
					...(plan.fadeEdge ? { GRASS_DITHER_FADE: 1, ['GRASS_FADE_' + plan.fadeEdge.toUpperCase()]: 1 } : {}),
				},
				// The grass field is a live render target. Only the lights need private
				// copies, the remaining uniforms are already shared or per pass.
				uniforms: { ...UniformsUtils.clone(UniformsLib.lights), ...shared, ...ownUniforms, ...windUniforms },
				vertexShader: buildVertexShader(plan, grid, cellsPerTile),
				fragmentShader: plan.textured ? texturedFrag : opaqueFrag,
				transparent: false,
				depthWrite: true,
				lights: true,
				side: DoubleSide,
			})

			const mesh = new Mesh(geometry, material)
			mesh.name = plan.name
			mesh.layers.set(NO_REFLECTION_LAYER)
			mesh.frustumCulled = false
			mesh.receiveShadow = true
			mesh.matrixAutoUpdate = false
			mesh.matrixWorldAutoUpdate = false
			mesh.visible = false
			return { plan, geometry, material, mesh, tiles, cellsPerTile }
		})
		return { layers: built, materials: built.map(layer => layer.material), sharedUniforms: shared, patchRadius: reach }
	}, [field, ringConfig, macroShadowTexture, macroShadowRect])

	useEffect(() => {
		const group = groupRef.current
		if (!group) return
		for (const layer of layers) group.add(layer.mesh)
		return () => {
			for (const layer of layers) {
				group.remove(layer.mesh)
				layer.geometry.dispose()
				layer.material.dispose()
			}
		}
	}, [layers])

	useEffect(() => {
		const detach = releaseOnLoss(gl, () => {
			field.dispose()
			fieldDirtyRef.current = true
		})
		return () => {
			detach()
			field.dispose()
		}
	}, [gl, field])

	useEffect(() => {
		computeGrassTint(grassColor ?? DEFAULT_GRASS_HEX, sharedUniforms.uGrassTint.value)
	}, [sharedUniforms, grassColor])

	useEffect(() => {
		field.syncLayerUniforms(terrainLayers)
		fieldDirtyRef.current = true
	}, [
		field,
		terrainLayers,
		terrainSize,
		terrainHeightScale,
		waterHeight,
		worldSeed,
		continentFrequency,
		moistureFrequency,
		minTileSize,
		tileResolution,
		computeVersion,
		paramsVersion,
	])

	useCSMMaterial(materials)

	useFrame((state) => {
		const cam = state.camera
		const camX = cam.position.x
		const camY = cam.position.y
		const camZ = cam.position.z
		const store = useTerrainStore.getState()

		sharedUniforms.drawPos.value.set(camX, camZ)
		sharedUniforms.uBounceColor.value.copy(getLighting().bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)

		const hScale = store.terrainHeightScale
		const waterLevel = store.waterHeight * hScale
		const groundUnderCam = terrain.sampleHeight(camX, camZ) * hScale
		if (camY - Math.max(groundUnderCam, waterLevel) > patchRadius * 2.4) {
			hideAllLayers(layers)
			return
		}

		const fieldReady = Number.isFinite(field.center.x)
		const dx = camX - field.center.x
		const dz = camZ - field.center.y
		if (fieldDirtyRef.current || !fieldReady || dx * dx + dz * dz > GRASS_FIELD_REBUILD_DIST * GRASS_FIELD_REBUILD_DIST) {
			if (!gl.getContext().isContextLost() && field.bake(gl, camX, camZ, terrain, store)) {
				fieldDirtyRef.current = false
				sharedUniforms.uFieldExtent.value = field.extent
				sharedUniforms.uFieldHeightOrigin.value = field.heightOrigin
			}
		}

		if (!Number.isFinite(field.center.x) || !field.hasGrass) {
			hideAllLayers(layers)
			return
		}

		cam.updateMatrixWorld()
		_projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
		_frustum.setFromProjectionMatrix(_projScreen)

		for (const layer of layers) {
			const count = selectRingTiles(camX, camZ, layer.plan, _frustum, field, layer.tiles, camY)
			layer.geometry.instanceCount = count * layer.cellsPerTile
			layer.mesh.visible = count > 0
		}
	})

	return <group ref={groupRef} name='Grass' />
}

const Grass = () => {
	const { grassEnabled, performanceDegraded } = useTerrainStore(
		useShallow((s) => ({
			grassEnabled: s.vegetationEnabled && s.grassEnabled,
			performanceDegraded: s.performanceDegraded,
		})),
	)

	if (!grassEnabled) return null
	return <GrassFieldSystem performanceDegraded={performanceDegraded} />
}

export default Grass
