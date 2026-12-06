import { useControls, folder, button } from 'leva'
import useTerrainStore from '../store/terrainStore'
import { ATMOSPHERE_MOODS } from '../config/terrain'
import { normalizeDirection } from '../utils/math'

const CONTROLS_CONFIG = {
	// One seed-deterministic world; these lay out oceans, lowlands, and ranges.
	World: {
		seed: { key: 'worldSeed', min: 0, max: 9999, step: 1 },
		continents: { key: 'continentFrequency', min: 0.1, max: 1.5, step: 0.01 },
		moisture: { key: 'moistureFrequency', min: 0.05, max: 1.0, step: 0.01 },
	},
	Environment: {
		Sun: {
			type: 'folder',
			collapsed: false,
			controls: {
				direction: { type: 'vec3', key: 'sunDirection' },
				color: { type: 'color', key: 'sunColor' },
			},
		},
		Sky: {
			type: 'folder',
			collapsed: false,
			controls: {
				zenith: { type: 'color', key: 'skyColorZenith' },
				horizon: { type: 'color', key: 'skyColorHorizon' },
			},
		},
	},
	Heightmap: {
		'Base Height': {
			type: 'folder',
			collapsed: false,
			controls: {
				frequency: { key: 'heightFrequency', min: 0.5, max: 10.0, step: 0.1 },
				amplitude: { key: 'heightAmp', min: 0.01, max: 0.5, step: 0.005 },
				octaves: { key: 'heightOctaves', min: 1, max: 8, step: 1 },
				lacunarity: { key: 'heightLacunarity', min: 1.0, max: 4.0, step: 0.1 },
				gain: { key: 'heightGain', min: 0.01, max: 0.5, step: 0.01 },
				offset: {
					type: 'folder',
					collapsed: true,
					controls: {
						offset: { key: 'heightOffset', min: -1.0, max: 1.0, step: 0.01 },
						preserve: { key: 'heightOffsetPreserve', min: 0.0, max: 1.0, step: 0.01 },
					},
				},
			},
		},
		Erosion: {
			type: 'folder',
			collapsed: false,
			controls: {
				scale: { key: 'erosionScale', min: 0.01, max: 0.5, step: 0.01 },
				strength: { key: 'erosionStrength', min: 0.0, max: 0.5, step: 0.01 },
				gullyWeight: { key: 'erosionGullyWeight', min: 0.0, max: 1.0, step: 0.01 },
				detail: { key: 'erosionDetail', min: 0.5, max: 4.0, step: 0.1 },
				ero_octaves: { label: 'octaves', key: 'erosionOctaves', min: 1, max: 8, step: 1 },
				ero_lacunarity: { label: 'lacunarity', key: 'erosionLacunarity', min: 1.0, max: 4.0, step: 0.1 },
				ero_gain: { label: 'gain', key: 'erosionGain', min: 0.1, max: 1.0, step: 0.01 },
				rounding: {
					type: 'folder',
					collapsed: true,
					controls: {
						ridge: { key: 'ridgeRounding', min: 0.0, max: 1.0, step: 0.01 },
						crease: { key: 'creaseRounding', min: 0.0, max: 1.0, step: 0.01 },
						initMult: { key: 'roundingInitMult', min: 0.0, max: 1.0, step: 0.01 },
						octaveMult: { key: 'roundingOctaveMult', min: 0.5, max: 4.0, step: 0.1 },
					},
				},
				onset: {
					type: 'folder',
					collapsed: true,
					controls: {
						initial: { key: 'onsetInitial', min: 0.0, max: 5.0, step: 0.05 },
						octave: { key: 'onsetOctave', min: 0.0, max: 5.0, step: 0.05 },
						ridgeInitial: { key: 'onsetRidgeInitial', min: 0.0, max: 5.0, step: 0.05 },
						ridgeOctave: { key: 'onsetRidgeOctave', min: 0.0, max: 5.0, step: 0.05 },
					},
				},
				slope: {
					type: 'folder',
					collapsed: true,
					controls: {
						value: { key: 'assumedSlopeValue', min: 0.0, max: 2.0, step: 0.01 },
						amount: { key: 'assumedSlopeAmount', min: 0.0, max: 1.0, step: 0.01 },
					},
				},
				cell: {
					type: 'folder',
					collapsed: true,
					controls: {
						cellScale: { key: 'cellScale', min: 0.3, max: 2.0, step: 0.01 },
						normalization: { key: 'normalization', min: 0.0, max: 1.0, step: 0.01 },
					},
				},
			},
		},
	},
	Rendering: {
		terrainSize: { key: 'terrainSize', min: 1024, max: 8192, step: 256 },
		heightScale: { key: 'terrainHeightScale', min: 100, max: 8192, step: 50 },
		waterHeight: { key: 'waterHeight', min: 0.0, max: 0.6, step: 0.005 },
		'LOD & View': {
			type: 'folder',
			collapsed: true,
			controls: {
				viewRange: { key: 'viewRange', min: 2, max: 7, step: 1 },
				lodSplitFactor: { key: 'lodSplitFactor', min: 1.5, max: 4.0, step: 0.1 },
			},
		},
	},
	Vegetation: {
		Grass: {
			type: 'folder',
			collapsed: false,
			controls: {
				color: { type: 'color', key: 'grassColor' },
				windIntensity: { key: 'grassWindIntensity', min: 0.0, max: 5.0, step: 0.1 },
			},
		},
		Models: {
			type: 'folder',
			collapsed: false,
			controls: {
				enabled: { type: 'boolean', key: 'vegetationEnabled' },
				density: { key: 'vegetationDensity', min: 0, max: 2, step: 0.1 },
			},
		},
	},
	Water: {
		color: { type: 'color', key: 'waterColor' },
		depth: {
			type: 'folder',
			collapsed: true,
			controls: {
				maxVisibleDepth: { key: 'waterMaxVisibleDepth', min: 1, max: 100, step: 0.5 },
				shorelineThreshold: { key: 'waterShorelineDepthThreshold', min: 0, max: 30, step: 0.1 },
				shallowThreshold: { key: 'waterShallowDepthThreshold', min: 0, max: 200, step: 0.5 },
			},
		},
		rendering: {
			type: 'folder',
			collapsed: true,
			controls: {
				edgeFadeDistance: { key: 'waterEdgeFadeDistance', min: 0, max: 1, step: 0.01 },
			},
		},
	},
}

const createControl = (config, initialState, setValue) => {
	if (config.type === 'boolean') {
		return {
			value: initialState[config.key],
			onChange: (v) => setValue(config.key, v),
		}
	}

	if (config.type === 'vec3') {
		const vec = initialState[config.key]
		return {
			value: { x: vec.x, y: vec.y, z: vec.z },
			onChange: (v) => setValue(config.key, normalizeDirection([v.x, v.y, v.z])),
		}
	}

	if (config.type === 'color') {
		return {
			value: initialState[config.key],
			onChange: (v) => setValue(config.key, v),
		}
	}

	if (config.type === 'folder') {
		const controls = {}
		for (const [k, sub] of Object.entries(config.controls)) {
			controls[k] = createControl(sub, initialState, setValue)
		}
		return folder(controls, { collapsed: config.collapsed })
	}

	return {
		...(config.label && { label: config.label }),
		value: initialState[config.key],
		min: config.min,
		max: config.max,
		step: config.step,
		onChange: (v) => setValue(config.key, v),
	}
}

const buildControls = (config, initialState, setValue) => {
	const controls = {}
	for (const [k, c] of Object.entries(config)) {
		controls[k] = createControl(c, initialState, setValue)
	}
	return controls
}

const blendInputRange = (inputName) => {
	if (inputName === 'cameraDistance') return { min: 0, max: 500, step: 1 }
	return { min: 0, max: 1, step: 0.01 }
}

const updateLayer = (layerName, key, value) => {
	const state = useTerrainStore.getState()
	const layers = state.terrainLayers
	const idx = layers.findIndex((l) => l.name === layerName)
	if (idx === -1 || layers[idx][key] === value) return
	const updated = [...layers]
	updated[idx] = { ...updated[idx], [key]: value }
	state.setValue('terrainLayers', updated)
}

const updateLayerBlend = (layerName, condIdx, key, value) => {
	const state = useTerrainStore.getState()
	const layers = state.terrainLayers
	const idx = layers.findIndex((l) => l.name === layerName)
	if (idx === -1) return
	const layer = layers[idx]
	const cond = layer.blend[condIdx]
	if (key === 'from' && cond.range[0] === value) return
	if (key === 'to' && cond.range[1] === value) return
	if (key === 'noise' && cond.noise === value) return
	const newBlend = [...layer.blend]
	if (key === 'from' || key === 'to') {
		const range = [...cond.range]
		if (key === 'from') range[0] = value
		else range[1] = value
		newBlend[condIdx] = { ...cond, range }
	} else {
		newBlend[condIdx] = { ...cond, [key]: value }
	}
	const updated = [...layers]
	updated[idx] = { ...layer, blend: newBlend }
	state.setValue('terrainLayers', updated)
}

const buildLayerControls = (layers) => {
	const schema = {}
	for (const layer of layers) {
		const n = layer.name
		const controls = {}
		if (layer.tint !== undefined) {
			controls[`${n}_tint`] = {
				label: 'tint',
				value: layer.tint,
				onChange: (v) => updateLayer(n, 'tint', v),
			}
		}
		if (layer.uvScale !== undefined) {
			controls[`${n}_uvScale`] = {
				label: 'uvScale',
				value: layer.uvScale,
				min: 0.001,
				max: 0.1,
				step: 0.001,
				onChange: (v) => updateLayer(n, 'uvScale', v),
			}
		}
		if (layer.opacity !== undefined) {
			controls[`${n}_opacity`] = {
				label: 'opacity',
				value: layer.opacity,
				min: 0,
				max: 1,
				step: 0.01,
				onChange: (v) => updateLayer(n, 'opacity', v),
			}
		}
		if (layer.blend?.length > 0) {
			for (let i = 0; i < layer.blend.length; i++) {
				const cond = layer.blend[i]
				if (!cond.range) continue
				const bounds = blendInputRange(cond.input)
				const condControls = {
					[`${n}_${i}_from`]: { label: 'from', value: cond.range[0], ...bounds, onChange: (v) => updateLayerBlend(n, i, 'from', v) },
					[`${n}_${i}_to`]: { label: 'to', value: cond.range[1], ...bounds, onChange: (v) => updateLayerBlend(n, i, 'to', v) },
				}
				if (cond.noise !== undefined) {
					condControls[`${n}_${i}_noise`] = {
						label: 'noise',
						value: cond.noise,
						min: 0,
						max: 3,
						step: 0.01,
						onChange: (v) => updateLayerBlend(n, i, 'noise', v),
					}
				}
				const condKey = layer.blend.filter((c, j) => j < i && c.input === cond.input).length > 0 ? `${n}_blend_${cond.input}_${i}` : `${n}_blend_${cond.input}`
				controls[condKey] = folder(condControls, { collapsed: true, label: cond.input })
			}
		}
		schema[n] = folder(controls, { collapsed: true })
	}
	return schema
}

const GUI = () => {
	const initialState = useTerrainStore.getState()
	const { setValue } = initialState

	const [, setWorld] = useControls(
		'World',
		() => ({
			...buildControls(CONTROLS_CONFIG.World, initialState, setValue),
			'Randomize Seed': button(() => {
				const nextSeed = Math.floor(Math.random() * 9999)
				useTerrainStore.getState().setValue('worldSeed', nextSeed)
				setWorld({ seed: nextSeed })
			}),
			'Find Scenic Vista': button(() => {
				useTerrainStore.getState().requestCameraTeleport('scenic')
			}),
		}),
		{ collapsed: false }
	)

	const [, setEnvironment] = useControls(
		'Environment',
		() => ({
			Mood: {
				value: 'Golden Hour',
				options: Object.keys(ATMOSPHERE_MOODS),
				onChange: (moodName) => {
					const mood = ATMOSPHERE_MOODS[moodName]
					if (!mood) return
					const st = useTerrainStore.getState()
					const dir = normalizeDirection(mood.sunDirection)
					st.setValue('sunDirection', dir)
					st.setValue('sunColor', mood.sunColor)
					st.setValue('skyColorZenith', mood.skyColorZenith)
					st.setValue('skyColorHorizon', mood.skyColorHorizon)
					st.setValue('waterColor', mood.waterColor)
					setEnvironment({
						direction: { x: dir.x, y: dir.y, z: dir.z },
						color: mood.sunColor,
						zenith: mood.skyColorZenith,
						horizon: mood.skyColorHorizon,
					})
				},
			},
			...buildControls(CONTROLS_CONFIG.Environment, initialState, setValue),
		}),
		{ collapsed: false }
	)
	useControls('Heightmap', buildControls(CONTROLS_CONFIG.Heightmap, initialState, setValue), { collapsed: true })
	useControls('Rendering', buildControls(CONTROLS_CONFIG.Rendering, initialState, setValue), { collapsed: true })
	useControls('Terrain Layers', () => buildLayerControls(useTerrainStore.getState().terrainLayers), [])
	useControls('Vegetation', buildControls(CONTROLS_CONFIG.Vegetation, initialState, setValue), { collapsed: true })
	useControls('Water', buildControls(CONTROLS_CONFIG.Water, initialState, setValue), { collapsed: true })

	return null
}

export default GUI
