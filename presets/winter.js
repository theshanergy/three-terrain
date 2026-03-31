/**
 * Winter Biome Preset
 * Snow-covered terrain with rounded features and cold atmosphere.
 */

export const winterPreset = {
	name: 'Winter',
	description: 'Snow-covered terrain with cold, crisp atmosphere and rounded peaks.',

	// Environment
	sunDirection: [0.3, 0.25, 0.5],
	sunColor: [0.935, 0.956, 0.965],
	skyColorZenith: [0.3, 0.508, 0.7],
	skyColorHorizon: [0.896, 0.9296, 0.944],

	// Erosion - more rounded, softer
	erosionScale: 0.13,
	erosionStrength: 0.18,
	erosionGullyWeight: 0.4,
	erosionDetail: 1.2,
	ridgeRounding: 0.5,
	creaseRounding: 0.4,
	roundingInitMult: 0.3,
	roundingOctaveMult: 2.0,
	onsetInitial: 1.1,
	onsetOctave: 1.1,
	onsetRidgeInitial: 2.5,
	onsetRidgeOctave: 1.3,
	assumedSlopeValue: 0.6,
	assumedSlopeAmount: 0.9,
	cellScale: 0.7,
	normalization: 0.5,
	erosionOctaves: 4,
	erosionLacunarity: 2.0,
	erosionGain: 0.5,

	// Base height noise
	heightOffset: -0.6,
	heightOffsetPreserve: 0.0,
	heightFrequency: 2.8,
	heightAmp: 0.11,
	heightOctaves: 3,
	heightLacunarity: 2.0,
	heightGain: 0.1,

	// Terrain scale
	terrainSize: 4096,
	terrainHeightScale: 4096,
	meshResolution: 512,

	// Material thresholds - snow covers almost everything
	waterHeight: 0.34,
	grassHeight: 0.42,
	snowHeight: 0.40,

	// Material colors - cold palette
	cliffColor: [0.25, 0.25, 0.28],
	dirtColor: [0.5, 0.48, 0.45],
	grassColor1: [0.2, 0.25, 0.15],
	grassColor2: [0.3, 0.32, 0.2],
	sandColor: [0.7, 0.68, 0.65],
	snowColor: [0.95, 0.97, 1.0],

	// Vegetation - none in winter
	vegetation: [],
	vegetationEnabled: false,
	vegetationDensity: 0.0,

	// Water - cold blue
	waterMaxDepth: 50,
	waterShorelineDepthThreshold: 2.5,
	waterShallowDepthThreshold: 20.0,
	waterMaxVisibleDepth: 12.0,
	waterEdgeFadeDistance: 0.25,
	waterColor: [0.0, 0.05, 0.15],
}

export default winterPreset
