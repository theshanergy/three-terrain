import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
	DoubleSide,
	Frustum,
	InstancedBufferGeometry,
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
import useTerrainStore from '../store/terrainStore'
import { getLighting, useLighting, weatherFrame } from '../store/environmentStore'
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
	MAX_GRASS_TILES,
	selectRingTiles,
	selectSplitRingTiles,
} from '../utils/grass/grassGeometry'
import { AERIAL_PERSPECTIVE_GLSL, AP_UNIFORMS, hazeDensityUniform } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { weatherUniforms } from '../utils/environment/weatherUniforms'
import { WIND_GLSL, windUniforms } from '../utils/environment/windField'

import grassVertTemplate from '../shaders/grass/grass.vert.glsl?raw'
import grassFragTemplate from '../shaders/grass/grass.frag.glsl?raw'

/**
 * Multi-layer instanced alpine meadow vegetation around the camera (exact offroadearth approach).
 * Connected directly to the unified ORE wind field, weather wetness, cloud shadows, bounce color,
 * and analytic aerial perspective.
 */

const KIND_ID = { meadow: 0, stalks: 1, flowers: 2 }

const DEFAULT_GRASS_HEX = getGrassVegetation(TERRAIN_DEFAULTS.terrainLayers)?.color ?? '#8da647'
const DEFAULT_GRASS_RGB = hexToFloat3(DEFAULT_GRASS_HEX)

const _frustum = new Frustum()
const _projScreen = new Matrix4()
const _splitCounts = { opaque: 0, fade: 0 }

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

function buildVertexShader(kind, cellsPerTile, salt, normalMix, textured, fadeEdge, ditherFade) {
	const defines = []
	if (textured) defines.push('#define GRASS_TEXTURED')
	if (fadeEdge === 'outer') defines.push('#define GRASS_FADE_OUTER')
	else if (fadeEdge === 'inner') defines.push('#define GRASS_FADE_INNER')
	if (ditherFade) defines.push('#define GRASS_DITHER_FADE')

	return grassVertTemplate
		.replace('%%WIND_GLSL%%', WIND_GLSL)
		.replace('%%GRASS_KIND%%', String(KIND_ID[kind]))
		.replace('%%RING_CELLS%%', String(cellsPerTile))
		.replace('%%RING_SALT%%', salt.toFixed(1))
		.replace('%%RING_NORMAL_MIX%%', normalMix.toFixed(2))
		.replace('%%MAX_GRASS_TILES%%', String(MAX_GRASS_TILES))
		.replace('%%DEFINES%%', defines.join('\n'))
		.replace('%%CLOUD_SHADOW%%', CLOUD_SHADOW_GLSL)
}

function buildFragmentShader(textured, ditherFade) {
	const defines = []
	if (textured) defines.push('#define GRASS_TEXTURED')
	if (ditherFade) defines.push('#define GRASS_DITHER_FADE')

	return grassFragTemplate
		.replace('%%DEFINES%%', defines.join('\n'))
		.replace('%%AERIAL_PERSPECTIVE%%', AERIAL_PERSPECTIVE_GLSL)
}

function shareInstancedGeometry(source) {
	const geometry = new InstancedBufferGeometry()
	for (const name of Object.keys(source.attributes)) {
		geometry.setAttribute(name, source.attributes[name])
	}
	geometry.setIndex(source.index)
	geometry.instanceCount = 0
	return geometry
}

function GrassFieldSystem({ performanceDegraded }) {
	const { gl } = useThree()
	const terrain = useTerrainContext()
	const { computeVersion, paramsVersion } = terrain
	const groupRef = useRef(null)
	const lighting = useLighting()

	const {
		grassColor,
		terrainSize,
		terrainHeightScale,
		waterHeight,
		terrainLayers,
		worldSeed,
		continentFrequency,
		moistureFrequency,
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
			uDetailNoise: { value: meadowNoise },
			uFoliage: { value: foliageAtlas },
			uGrassTint: { value: tintVec },
			uBounceColor: { value: getLighting().bounceColor.clone() },
			uHazeDensity: hazeDensityUniform,
			uWetRoad: weatherUniforms.uWetRoad,
			...AP_UNIFORMS,
		}

		const { rings, girth, reach } = buildGrassRingPlans(ringConfig)
		const hasAntialias = Boolean(gl.getContextAttributes?.()?.antialias)

		const opaqueFrag = buildFragmentShader(false, false)
		const fadeFrag = buildFragmentShader(false, true)
		const texturedFrag = buildFragmentShader(true, false)

		const allMaterials = []

		const buildPass = (plan, geometry, cellsPerTile, spacing, ditherFade) => {
			const tiles = Array.from({ length: MAX_GRASS_TILES }, () => new Vector2())
			const ownUniforms = {
				uTiles: { value: tiles },
				uSpacing: { value: spacing },
				uRing: { value: new Vector4(...plan.ring) },
				uBaseShade: { value: plan.baseShade },
				uGirth: { value: girth },
				uReach: { value: reach },
			}
			const material = new ShaderMaterial({
				uniforms: UniformsUtils.merge([UniformsLib.lights, shared, ownUniforms]),
				vertexShader: buildVertexShader(
					plan.kind,
					cellsPerTile,
					plan.salt,
					plan.normalMix,
					plan.textured,
					plan.fadeEdge,
					ditherFade,
				),
				fragmentShader: plan.textured ? texturedFrag : ditherFade ? fadeFrag : opaqueFrag,
				transparent: false,
				depthWrite: true,
				alphaToCoverage: (plan.textured || ditherFade) && hasAntialias,
				lights: true,
				side: DoubleSide,
			})
			// Re-bind shared uniform objects by reference so one write updates all passes.
			Object.assign(material.uniforms, shared, windUniforms, { uTiles: ownUniforms.uTiles })
			allMaterials.push(material)

			const mesh = new Mesh(geometry, material)
			mesh.name = ditherFade ? `${plan.name}-fade` : plan.name
			mesh.layers.set(NO_REFLECTION_LAYER)
			mesh.frustumCulled = false
			mesh.receiveShadow = true
			mesh.matrixAutoUpdate = false
			mesh.matrixWorldAutoUpdate = false
			mesh.visible = false
			return { geometry, material, mesh, tiles }
		}

		const built = rings.map((plan) => {
			const { geometry, cellsPerTile, spacing } = buildRingInstancedGeometry(plan)
			const opaque = buildPass(plan, geometry, cellsPerTile, spacing, false)
			const fade = plan.fadeEdge
				? buildPass(plan, shareInstancedGeometry(geometry), cellsPerTile, spacing, true)
				: undefined
			return { plan, cellsPerTile, opaque, fade }
		})

		return { layers: built, materials: allMaterials, sharedUniforms: shared, patchRadius: reach }
	}, [field, ringConfig, gl])

	useEffect(() => {
		const group = groupRef.current
		if (!group) return
		const meshes = []
		for (const layer of layers) {
			if (layer.fade && layer.plan.fadeEdge === 'inner') {
				meshes.push(layer.fade.mesh, layer.opaque.mesh)
			} else {
				meshes.push(layer.opaque.mesh)
				if (layer.fade) meshes.push(layer.fade.mesh)
			}
		}
		for (const mesh of meshes) group.add(mesh)
		return () => {
			for (const mesh of meshes) group.remove(mesh)
		}
	}, [layers])

	useEffect(() => {
		return () => {
			for (const layer of layers) {
				layer.opaque.geometry.dispose()
				layer.opaque.material.dispose()
				if (layer.fade) {
					layer.fade.geometry.dispose()
					layer.fade.material.dispose()
				}
			}
		}
	}, [layers])

	useEffect(() => () => field.dispose(), [field])

	useEffect(() => {
		computeGrassTint(grassColor ?? DEFAULT_GRASS_HEX, sharedUniforms.uGrassTint.value)
	}, [sharedUniforms, grassColor])

	useEffect(() => {
		sharedUniforms.uBounceColor.value.copy(lighting.bounceColor).multiplyScalar(weatherFrame.atmosphere.envScale)
	}, [sharedUniforms, lighting])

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
			for (const layer of layers) {
				layer.opaque.geometry.instanceCount = 0
				layer.opaque.mesh.visible = false
				if (layer.fade) {
					layer.fade.geometry.instanceCount = 0
					layer.fade.mesh.visible = false
				}
			}
			return
		}

		const fieldReady = Number.isFinite(field.center.x)
		const dx = camX - field.center.x
		const dz = camZ - field.center.y
		const needsBake =
			fieldDirtyRef.current ||
			!fieldReady ||
			dx * dx + dz * dz > GRASS_FIELD_REBUILD_DIST * GRASS_FIELD_REBUILD_DIST

		if (needsBake) {
			const ok = field.bake(gl, camX, camZ, terrain, store)
			if (ok) {
				fieldDirtyRef.current = false
				sharedUniforms.uFieldExtent.value = field.extent
				sharedUniforms.uFieldHeightOrigin.value = field.heightOrigin
			}
		}

		const ready = Number.isFinite(field.center.x)
		if (ready) {
			cam.updateMatrixWorld()
			_projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
			_frustum.setFromProjectionMatrix(_projScreen)

			for (const layer of layers) {
				if (layer.fade) {
					selectSplitRingTiles(
						camX,
						camZ,
						layer.plan,
						_frustum,
						field,
						layer.opaque.tiles,
						layer.fade.tiles,
						_splitCounts,
					)
					layer.opaque.geometry.instanceCount = _splitCounts.opaque * layer.cellsPerTile
					layer.opaque.mesh.visible = _splitCounts.opaque > 0
					layer.fade.geometry.instanceCount = _splitCounts.fade * layer.cellsPerTile
					layer.fade.mesh.visible = _splitCounts.fade > 0
				} else {
					const count = selectRingTiles(
						camX,
						camZ,
						layer.plan,
						_frustum,
						field,
						layer.opaque.tiles,
					)
					layer.opaque.geometry.instanceCount = count * layer.cellsPerTile
					layer.opaque.mesh.visible = count > 0
				}
			}
		} else {
			for (const layer of layers) {
				layer.opaque.geometry.instanceCount = 0
				layer.opaque.mesh.visible = false
				if (layer.fade) {
					layer.fade.geometry.instanceCount = 0
					layer.fade.mesh.visible = false
				}
			}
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
