/**
 * Desert Biome Preset
 * Smooth rolling dunes with moderate erosion, warm sandy palette.
 */

import { createGrassMesh } from '../utils/vegetation/grassMesh'

export const desertPreset = {
	name: 'Desert',
	description: 'Arid canyon terrain with wind-carved features and sandy valleys.',

	// Environment
	sunDirection: [0.6, 0.3, 0.35],
	sunColor: [1.0, 0.92, 0.8],
	skyColorZenith: [0.35, 0.55, 0.8],
	skyColorHorizon: [0.8, 0.78, 0.7],

	// Erosion - wider, softer features
	erosionScale: 0.25,
	erosionStrength: 0.12,
	erosionGullyWeight: 0.3,
	erosionDetail: 1.0,
	ridgeRounding: 0.3,
	creaseRounding: 0.2,
	roundingInitMult: 0.15,
	roundingOctaveMult: 2.0,
	onsetInitial: 1.0,
	onsetOctave: 1.0,
	onsetRidgeInitial: 2.0,
	onsetRidgeOctave: 1.2,
	assumedSlopeValue: 0.5,
	assumedSlopeAmount: 0.8,
	cellScale: 0.8,
	normalization: 0.5,
	erosionOctaves: 4,
	erosionLacunarity: 2.0,
	erosionGain: 0.45,

	// Base height noise - lower, broader
	heightOffset: -0.5,
	heightOffsetPreserve: 0.0,
	heightFrequency: 2.0,
	heightAmp: 0.08,
	heightOctaves: 2,
	heightLacunarity: 2.0,
	heightGain: 0.15,

	// Terrain scale
	terrainSize: 4096,
	terrainHeightScale: 4096,
	meshResolution: 512,

	// Material thresholds
	waterHeight: 0.0,
	grassHeight: 0.0,
	snowHeight: 0.8,

	// Material colors - warm, sandy
	cliffColor: [0.35, 0.25, 0.18],
	dirtColor: [0.65, 0.55, 0.4],
	grassColor1: [0.4, 0.35, 0.2],
	grassColor2: [0.5, 0.45, 0.25],
	sandColor: [0.85, 0.75, 0.55],
	snowColor: [1.0, 0.98, 0.95],

	// Vegetation - sparse
	vegetation: [
		{
			name: 'grass',
			meshFactory: createGrassMesh,
			distance: { min: 1, max: 100 },
			scale: { min: 1.0, max: 1.2 },
			slope: { min: 0.0, max: 0.3 },
			height: { min: 140, max: 200 },
			density: 5000,
			maxLod: 1,
			collider: null,
		},
	],
	vegetationEnabled: true,
	vegetationDensity: 1.0,

	// Water - disabled
	waterMaxDepth: 50,
	waterShorelineDepthThreshold: 2.5,
	waterShallowDepthThreshold: 20.0,
	waterMaxVisibleDepth: 8.0,
	waterEdgeFadeDistance: 0.25,
	waterColor: [0.0, 0.12, 0.06],
}

export default desertPreset
