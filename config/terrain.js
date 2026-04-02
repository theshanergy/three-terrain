// GPU compute configuration shared between useErosionCompute and useTerrainMaterial.
// Both the render target size and the GLSL texelSize constant must use this value.
export const BUFFER_SIZE = 1024

// Divisor used to derive the finite-difference epsilon for slope sampling:
// slopeEps = terrainSize / SLOPE_EPS_DIVISOR ≈ one heightmap texel in world space.
export const SLOPE_EPS_DIVISOR = 512

export const TERRAIN_DEFAULTS = {
	// Environment
	sunDirection: [0.545, 0.365, 0.4],
	sunColor: [1.0, 0.944, 0.86],
	skyColorZenith: [0.3563, 0.5993, 0.8237],
	skyColorHorizon: [0.7495, 0.854, 0.9505],

	// Erosion
	erosionScale: 0.15,
	erosionStrength: 0.22,
	erosionGullyWeight: 0.5,
	erosionDetail: 1.5,
	ridgeRounding: 0.1,
	creaseRounding: 0.0,
	roundingInitMult: 0.1,
	roundingOctaveMult: 2.0,
	onsetInitial: 1.25,
	onsetOctave: 1.25,
	onsetRidgeInitial: 2.8,
	onsetRidgeOctave: 1.5,
	assumedSlopeValue: 0.7,
	assumedSlopeAmount: 1.0,
	cellScale: 0.7,
	normalization: 0.5,
	erosionOctaves: 5,
	erosionLacunarity: 2.0,
	erosionGain: 0.5,

	// Base height noise
	heightOffset: -0.65,
	heightOffsetPreserve: 0.0,
	heightFrequency: 3.0,
	heightAmp: 0.125,
	heightOctaves: 3,
	heightLacunarity: 2.0,
	heightGain: 0.1,

	// Terrain scale
	terrainSize: 4096,
	terrainHeightScale: 4096,

	// Material thresholds
	waterHeight: 0.36,
	grassHeight: 0.465,
	snowHeight: 0.53,

	// Material colors
	cliffColor: [0.22, 0.2, 0.2],
	dirtColor: [0.6, 0.5, 0.4],
	grassColor: [0.28, 0.4, 0.15],
	sandColor: [0.76, 0.7, 0.5],
	snowColor: [1.0, 1.0, 1.0],

	// Vegetation
	vegetation: [],
	vegetationEnabled: true,
	vegetationDensity: 1.0,

	// Water
	waterShorelineDepthThreshold: 2.5,
	waterShallowDepthThreshold: 20.0,
	waterMaxVisibleDepth: 8.0,
	waterEdgeFadeDistance: 0.25,
	waterColor: [0.0, 0.12, 0.06],
}
