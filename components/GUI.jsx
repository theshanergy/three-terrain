import { useControls, folder } from 'leva'
import useTerrainStore from '../store/terrainStore'
import { DEFAULT_BIOME, getBiomePresetList } from '../config/biomes'
import { normalizeDirection } from '../utils/math'

const CONTROLS_CONFIG = {
	Erosion: {
		scale: { key: 'erosionScale', min: 0.01, max: 0.5, step: 0.01 },
		strength: { key: 'erosionStrength', min: 0.0, max: 0.5, step: 0.01 },
		gullyWeight: { key: 'erosionGullyWeight', min: 0.0, max: 1.0, step: 0.01 },
		detail: { key: 'erosionDetail', min: 0.5, max: 4.0, step: 0.1 },
		octaves: { key: 'erosionOctaves', min: 1, max: 8, step: 1 },
		lacunarity: { key: 'erosionLacunarity', min: 1.0, max: 4.0, step: 0.1 },
		gain: { key: 'erosionGain', min: 0.1, max: 1.0, step: 0.01 },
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
	'Base Height': {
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
	Rendering: {
		waterHeight: { key: 'waterHeight', min: 0.0, max: 0.6, step: 0.005 },
		terrainScale: {
			type: 'folder',
			collapsed: true,
			controls: {
				terrainSize: { key: 'terrainSize', min: 1024, max: 8192, step: 256 },
				heightScale: { key: 'terrainHeightScale', min: 100, max: 8192, step: 50 },
			},
		},
	},
	Sun: {
		direction: { type: 'vec3', key: 'sunDirection' },
		color: { type: 'color', key: 'sunColor' },
	},
	Sky: {
		zenith: { type: 'color', key: 'skyColorZenith' },
		horizon: { type: 'color', key: 'skyColorHorizon' },
	},
	Grass: {
		color: { type: 'color', key: 'grassColor' },
		windIntensity: { key: 'grassWindIntensity', min: 0.0, max: 5.0, step: 0.1 },
	},
	Vegetation: {
		enabled: { type: 'boolean', key: 'vegetationEnabled' },
		density: { key: 'vegetationDensity', min: 0, max: 2, step: 0.1 },
	},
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
		const rgb = initialState[config.key]
		return {
			value: { r: Math.round(rgb[0] * 255), g: Math.round(rgb[1] * 255), b: Math.round(rgb[2] * 255) },
			onChange: (v) => setValue(config.key, [v.r / 255, v.g / 255, v.b / 255]),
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

const GUI = () => {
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
			onChange: (v) => useTerrainStore.getState().applyPresetById(v),
		},
	})

	useControls('Erosion', buildControls(CONTROLS_CONFIG.Erosion, initialState, setValue))
	useControls('Base Height', buildControls(CONTROLS_CONFIG['Base Height'], initialState, setValue))
	useControls('Rendering', buildControls(CONTROLS_CONFIG.Rendering, initialState, setValue))
	useControls('Sun', buildControls(CONTROLS_CONFIG.Sun, initialState, setValue))
	useControls('Sky', buildControls(CONTROLS_CONFIG.Sky, initialState, setValue))
	useControls('Grass', buildControls(CONTROLS_CONFIG.Grass, initialState, setValue))
	useControls('Vegetation', buildControls(CONTROLS_CONFIG.Vegetation, initialState, setValue))
	useControls('Water', buildControls(CONTROLS_CONFIG.Water, initialState, setValue))

	return null
}

export default GUI
