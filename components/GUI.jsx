import { useControls, folder } from 'leva'
import useTerrainStore, { getBiomePresetList } from '../store/terrainStore'
import { normalizeDirection } from '../utils/vectorHelpers'

const CONTROLS_CONFIG = {
	Erosion: {
		scale: { stateKey: 'erosionScale', setter: 'setErosionScale', min: 0.01, max: 0.5, step: 0.01 },
		strength: { stateKey: 'erosionStrength', setter: 'setErosionStrength', min: 0.0, max: 0.5, step: 0.01 },
		gullyWeight: { stateKey: 'erosionGullyWeight', setter: 'setErosionGullyWeight', min: 0.0, max: 1.0, step: 0.01 },
		detail: { stateKey: 'erosionDetail', setter: 'setErosionDetail', min: 0.5, max: 4.0, step: 0.1 },
		octaves: { stateKey: 'erosionOctaves', setter: 'setErosionOctaves', min: 1, max: 8, step: 1 },
		lacunarity: { stateKey: 'erosionLacunarity', setter: 'setErosionLacunarity', min: 1.0, max: 4.0, step: 0.1 },
		gain: { stateKey: 'erosionGain', setter: 'setErosionGain', min: 0.1, max: 1.0, step: 0.01 },
		rounding: {
			type: 'folder',
			collapsed: true,
			controls: {
				ridge: { stateKey: 'ridgeRounding', setter: 'setRidgeRounding', min: 0.0, max: 1.0, step: 0.01 },
				crease: { stateKey: 'creaseRounding', setter: 'setCreaseRounding', min: 0.0, max: 1.0, step: 0.01 },
				initMult: { stateKey: 'roundingInitMult', setter: 'setRoundingInitMult', min: 0.0, max: 1.0, step: 0.01 },
				octaveMult: { stateKey: 'roundingOctaveMult', setter: 'setRoundingOctaveMult', min: 0.5, max: 4.0, step: 0.1 },
			},
		},
		onset: {
			type: 'folder',
			collapsed: true,
			controls: {
				initial: { stateKey: 'onsetInitial', setter: 'setOnsetInitial', min: 0.0, max: 5.0, step: 0.05 },
				octave: { stateKey: 'onsetOctave', setter: 'setOnsetOctave', min: 0.0, max: 5.0, step: 0.05 },
				ridgeInitial: { stateKey: 'onsetRidgeInitial', setter: 'setOnsetRidgeInitial', min: 0.0, max: 5.0, step: 0.05 },
				ridgeOctave: { stateKey: 'onsetRidgeOctave', setter: 'setOnsetRidgeOctave', min: 0.0, max: 5.0, step: 0.05 },
			},
		},
		slope: {
			type: 'folder',
			collapsed: true,
			controls: {
				value: { stateKey: 'assumedSlopeValue', setter: 'setAssumedSlopeValue', min: 0.0, max: 2.0, step: 0.01 },
				amount: { stateKey: 'assumedSlopeAmount', setter: 'setAssumedSlopeAmount', min: 0.0, max: 1.0, step: 0.01 },
			},
		},
		cell: {
			type: 'folder',
			collapsed: true,
			controls: {
				cellScale: { stateKey: 'cellScale', setter: 'setCellScale', min: 0.3, max: 2.0, step: 0.01 },
				normalization: { stateKey: 'normalization', setter: 'setNormalization', min: 0.0, max: 1.0, step: 0.01 },
			},
		},
	},
	'Base Height': {
		frequency: { stateKey: 'heightFrequency', setter: 'setHeightFrequency', min: 0.5, max: 10.0, step: 0.1 },
		amplitude: { stateKey: 'heightAmp', setter: 'setHeightAmp', min: 0.01, max: 0.5, step: 0.005 },
		octaves: { stateKey: 'heightOctaves', setter: 'setHeightOctaves', min: 1, max: 8, step: 1 },
		lacunarity: { stateKey: 'heightLacunarity', setter: 'setHeightLacunarity', min: 1.0, max: 4.0, step: 0.1 },
		gain: { stateKey: 'heightGain', setter: 'setHeightGain', min: 0.01, max: 0.5, step: 0.01 },
		offset: {
			type: 'folder',
			collapsed: true,
			controls: {
				offset: { stateKey: 'heightOffset', setter: 'setHeightOffset', min: -1.0, max: 1.0, step: 0.01 },
				preserve: { stateKey: 'heightOffsetPreserve', setter: 'setHeightOffsetPreserve', min: 0.0, max: 1.0, step: 0.01 },
			},
		},
	},
	Rendering: {
		waterHeight: { stateKey: 'waterHeight', setter: 'setWaterHeight', min: 0.0, max: 0.6, step: 0.005 },
		grassHeight: { stateKey: 'grassHeight', setter: 'setGrassHeight', min: 0.0, max: 0.6, step: 0.005 },
		snowHeight: { stateKey: 'snowHeight', setter: 'setSnowHeight', min: 0.0, max: 0.8, step: 0.005 },
		terrainScale: {
			type: 'folder',
			collapsed: true,
			controls: {
				terrainSize: { stateKey: 'terrainSize', setter: 'setTerrainSize', min: 1024, max: 8192, step: 256 },
				heightScale: { stateKey: 'terrainHeightScale', setter: 'setTerrainHeightScale', min: 100, max: 8192, step: 50 },
			},
		},
	},
	Sun: {
		direction: { type: 'vec3', stateKey: 'sunDirection', setter: 'setSunDirection' },
		color: { type: 'color', stateKey: 'sunColor', setter: 'setSunColor' },
	},
	Sky: {
		zenith: { type: 'color', stateKey: 'skyColorZenith', setter: 'setSkyColorZenith' },
		horizon: { type: 'color', stateKey: 'skyColorHorizon', setter: 'setSkyColorHorizon' },
	},
	Vegetation: {
		enabled: { type: 'boolean', stateKey: 'vegetationEnabled', setter: 'setVegetationEnabled' },
		density: { stateKey: 'vegetationDensity', setter: 'setVegetationDensity', min: 0, max: 2, step: 0.1 },
	},
	Water: {
		color: { type: 'color', stateKey: 'waterColor', setter: 'setWaterColor' },
		depth: {
			type: 'folder',
			collapsed: true,
			controls: {
				maxVisibleDepth: { stateKey: 'waterMaxVisibleDepth', setter: 'setWaterMaxVisibleDepth', min: 1, max: 20, step: 0.5 },
				shorelineThreshold: { stateKey: 'waterShorelineDepthThreshold', setter: 'setWaterShorelineDepthThreshold', min: 0, max: 10, step: 0.1 },
				shallowThreshold: { stateKey: 'waterShallowDepthThreshold', setter: 'setWaterShallowDepthThreshold', min: 0, max: 50, step: 0.5 },
			},
		},
		rendering: {
			type: 'folder',
			collapsed: true,
			controls: {
				edgeFadeDistance: { stateKey: 'waterEdgeFadeDistance', setter: 'setWaterEdgeFadeDistance', min: 0, max: 1, step: 0.01 },
			},
		},
	},
}

const createControl = (config, initialState) => {
	const store = useTerrainStore.getState()

	if (config.type === 'boolean') {
		return {
			value: initialState[config.stateKey],
			onChange: (value) => store[config.setter](value),
		}
	}

	if (config.type === 'vec3') {
		const vec = initialState[config.stateKey]
		return {
			value: { x: vec[0], y: vec[1], z: vec[2] },
			onChange: (value) => store[config.setter](normalizeDirection([value.x, value.y, value.z])),
		}
	}

	if (config.type === 'color') {
		const rgb = initialState[config.stateKey]
		return {
			value: { r: Math.round(rgb[0] * 255), g: Math.round(rgb[1] * 255), b: Math.round(rgb[2] * 255) },
			onChange: (value) => store[config.setter]([value.r / 255, value.g / 255, value.b / 255]),
		}
	}

	if (config.type === 'folder') {
		const controls = {}
		Object.entries(config.controls).forEach(([key, subConfig]) => {
			controls[key] = createControl(subConfig, initialState)
		})
		return folder(controls, { collapsed: config.collapsed })
	}

	return {
		value: initialState[config.stateKey],
		min: config.min,
		max: config.max,
		step: config.step,
		onChange: (value) => store[config.setter](value),
	}
}

const buildControls = (config, initialState) => {
	const controls = {}
	Object.entries(config).forEach(([key, controlConfig]) => {
		controls[key] = createControl(controlConfig, initialState)
	})
	return controls
}

const GUI = () => {
	const initialState = useTerrainStore.getState()

	const biomePresetList = getBiomePresetList()
	const biomePresetOptions = biomePresetList.reduce((acc, preset) => {
		acc[preset.name] = preset.id
		return acc
	}, {})

	useControls('Biome Presets', {
		preset: {
			value: 'mountain',
			options: biomePresetOptions,
			onChange: (value) => useTerrainStore.getState().applyPresetById(value),
		},
	})

	useControls('Erosion', buildControls(CONTROLS_CONFIG.Erosion, initialState))
	useControls('Base Height', buildControls(CONTROLS_CONFIG['Base Height'], initialState))
	useControls('Rendering', buildControls(CONTROLS_CONFIG.Rendering, initialState))
	useControls('Sun', buildControls(CONTROLS_CONFIG.Sun, initialState))
	useControls('Sky', buildControls(CONTROLS_CONFIG.Sky, initialState))
	useControls('Vegetation', buildControls(CONTROLS_CONFIG.Vegetation, initialState))
	useControls('Water', buildControls(CONTROLS_CONFIG.Water, initialState))

	return null
}

export default GUI
