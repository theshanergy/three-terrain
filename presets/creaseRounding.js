/**
 * Crease Rounding Preset
 * Creases (valleys/gullies) are rounded while ridges remain sharp,
 * producing terrain with soft valley floors and crisp ridge lines.
 * Matches Shadertoy animation at time ~20 (creaseRounding: 1.0, ridgeRounding: 0.1).
 */

import { createGrassMesh } from '../utils/vegetation/grassMesh'

export const creaseRoundingPreset = {
	name: 'Crease Rounding',
	description: 'Rounded valley floors with sharp ridge lines.',

	// Environment
	sunDirection: [0.545, 0.365, 0.4],
	sunColor: [1.0, 0.944, 0.86],
	skyColorZenith: [0.3563, 0.5993, 0.8237],
	skyColorHorizon: [0.7495, 0.854, 0.9505],

	// Erosion — creaseRounding differs from default (0.0 → 1.0)
	erosionScale: 0.15,
	erosionStrength: 0.22,
	erosionGullyWeight: 0.5,
	erosionDetail: 1.5,
	ridgeRounding: 0.1,
	creaseRounding: 1.0,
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
	meshResolution: 512,

	// Material thresholds
	waterHeight: 0.36,
	grassHeight: 0.465,
	snowHeight: 0.53,

	// Material colors
	cliffColor: [0.22, 0.2, 0.2],
	dirtColor: [0.6, 0.5, 0.4],
	grassColor1: [0.15, 0.3, 0.1],
	grassColor2: [0.4, 0.5, 0.2],
	sandColor: [0.8, 0.7, 0.6],
	snowColor: [1.0, 1.0, 1.0],

	// Vegetation
	vegetation: [
		{
			name: 'grass',
			meshFactory: () => createGrassMesh({ colorHex: '#3f4722' }),
			distance: { min: 1, max: 100 },
			scale: { min: 1.0, max: 1.2 },
			slope: { min: 0.0, max: 0.3 },
			height: { min: 220, max: 280 },
			density: 100000,
			maxLod: 1,
			collider: null,
		},
	],
	vegetationEnabled: true,
	vegetationDensity: 1.0,

	// Water
	waterMaxDepth: 50,
	waterShorelineDepthThreshold: 2.5,
	waterShallowDepthThreshold: 20.0,
	waterMaxVisibleDepth: 8.0,
	waterEdgeFadeDistance: 0.25,
	waterColor: [0.0, 0.12, 0.06],
}

export default creaseRoundingPreset
