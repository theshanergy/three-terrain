import { useState } from 'react'
import { useControls, folder } from 'leva'
import useTerrainStore from '../store/terrainStore'
import { DEFAULT_BIOME, getBiomePresetList } from '../config/biomes'
import { normalizeDirection } from '../utils/math'

const CONTROLS_CONFIG = {
	// Matches terrain.js: Environment (sunDirection, sunColor, skyColor*)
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
	// Matches terrain.js: Base height noise + Erosion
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
	// Matches terrain.js: Terrain scale + material thresholds
	Rendering: {
		terrainSize: { key: 'terrainSize', min: 1024, max: 8192, step: 256 },
		heightScale: { key: 'terrainHeightScale', min: 100, max: 8192, step: 50 },
		waterHeight: { key: 'waterHeight', min: 0.0, max: 0.6, step: 0.005 },
	},
	// Matches terrain.js: Global vegetation controls + grass props from terrainLayers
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
	// Matches terrain.js: Water params
	Water: {
		color: { type: 'color', key: 'waterColor' },
		depth: {
			type: 'folder',
			collapsed: true,
			controls: {
				maxVisibleDepth: { key: 'waterMaxVisibleDepth', min: 1, max: 20, step: 0.5 },
				shorelineThreshold: { key: 'waterShorelineDepthThreshold', min: 0, max: 10, step: 0.1 },
				shallowThreshold: { key: 'waterShallowDepthThreshold', min: 0, max: 50, step: 0.5 },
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
			value: { x: vec[0], y: vec[1], z: vec[2] },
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

// Slider bounds for blend condition inputs
const blendInputRange = (inputName) => {
	if (inputName === 'cameraDistance') return { min: 0, max: 500, step: 1 }
	return { min: 0, max: 1, step: 0.01 }
}

// Update a single property on a named layer
const updateLayer = (layerName, key, value) => {
	const state = useTerrainStore.getState()
	const layers = state.terrainLayers
	const idx = layers.findIndex((l) => l.name === layerName)
	if (idx === -1 || layers[idx][key] === value) return
	const updated = [...layers]
	updated[idx] = { ...updated[idx], [key]: value }
	state.setValue('terrainLayers', updated)
}

// Update a blend condition field within a named layer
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

// Build a dynamic Leva schema reflecting the active preset's terrainLayers.
// Leva requires globally unique keys across the entire store even in nested folders,
// so every leaf key is prefixed with the layer name. `label` keeps the display clean.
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
	const [activePreset, setActivePreset] = useState(DEFAULT_BIOME)
	const initialState = useTerrainStore.getState()
	const { setValue } = initialState

	const biomePresetOptions = getBiomePresetList().reduce((acc, p) => {
		acc[p.name] = p.id
		return acc
	}, {})

	useControls('Biome Presets', {
		preset: {
			value: DEFAULT_BIOME,
			options: biomePresetOptions,
			onChange: (v) => {
				useTerrainStore.getState().applyPresetById(v)
				setActivePreset(v)
			},
		},
	})

	useControls('Environment', buildControls(CONTROLS_CONFIG.Environment, initialState, setValue), { collapsed: true })
	useControls('Heightmap', buildControls(CONTROLS_CONFIG.Heightmap, initialState, setValue), { collapsed: true })
	useControls('Rendering', buildControls(CONTROLS_CONFIG.Rendering, initialState, setValue), { collapsed: true })
	useControls('Terrain Layers', () => buildLayerControls(useTerrainStore.getState().terrainLayers), [activePreset])
	useControls('Vegetation', buildControls(CONTROLS_CONFIG.Vegetation, initialState, setValue), { collapsed: true })
	useControls('Water', buildControls(CONTROLS_CONFIG.Water, initialState, setValue), { collapsed: true })

	return null
}

export default GUI
