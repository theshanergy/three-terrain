/**
 * Mountain Biome Preset
 * Strong erosion with deep gullies, prominent ridges, and alpine vegetation.
 * This is the default preset - matches the reference erosion shader defaults.
 */

import { createGrassMesh } from '../utils/vegetation/grassMesh'

export const mountainPreset = {
	name: 'Mountain',
	description: 'Rugged alpine terrain with deep erosion gullies and snow-capped peaks.',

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
	// Height scale must equal terrain size to match the Shadertoy's 1:1 XZ-to-Y ratio.
	// The heightmap outputs [0,1] heights; both axes must use the same world-unit mapping.
	terrainSize: 4096,
	terrainHeightScale: 4096,
	meshResolution: 512,

	// Material thresholds (normalized heights)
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
			height: { min: 1500, max: 1910 },
			density: 100000,
			maxLod: 1,
			collider: null,
		},
		{
			name: 'pine_large',
			model: '/assets/models/environment/pine_trees.glb',
			meshes: { lod0: 'SM_Pine01', lod1: 'SM_Pine01_lod1', lod2: 'SM_Pine01_lod2', lod3: 'SM_Pine01_lod3' },
			collider: { width: 0.4, height: 10.0, type: 'cylinder' },
			sphericalNormals: { lod3: true },
			maxLod: 3,
			distance: { min: 0, max: 600 },
			scale: { min: 1.2, max: 2.2 },
			slope: { min: 0, max: 0.15 },
			height: { min: 1500, max: 2120 },
			density: 150,
		},
		{
			name: 'pine_large_02',
			model: '/assets/models/environment/pine_trees.glb',
			meshes: { lod0: 'SM_Pine02', lod1: 'SM_Pine02_lod1', lod2: 'SM_Pine02_lod2', lod3: 'SM_Pine02_lod3' },
			collider: { width: 0.4, height: 10.0, type: 'cylinder' },
			sphericalNormals: { lod3: true },
			maxLod: 3,
			distance: { min: 0, max: 600 },
			scale: { min: 1.2, max: 2.2 },
			slope: { min: 0, max: 0.15 },
			height: { min: 1500, max: 2050 },
			density: 150,
		},
		{
			name: 'pine_dead',
			model: '/assets/models/environment/pine_trees.glb',
			meshes: { lod0: 'SM_PineDead01', lod1: 'SM_PineDead01_lod1', lod2: 'SM_PineDead01_lod2', lod3: 'SM_PineDead01_lod3' },
			collider: { width: 0.3, height: 8.0, type: 'cylinder' },
			sphericalNormals: { lod3: true },
			maxLod: 3,
			distance: { min: 0, max: 500 },
			scale: { min: 1.0, max: 1.8 },
			slope: { min: 0, max: 0.15 },
			height: { min: 1536, max: 2080 },
			density: 60,
		},
		{
			name: 'pine_medium',
			model: '/assets/models/environment/pine_trees.glb',
			meshes: { lod0: 'SM_PineMedium01', lod1: 'SM_PineMedium01_lod1', lod2: 'SM_PineMedium01_lod2', lod3: 'SM_PineMedium01_lod3' },
			collider: { width: 0.4, height: 9.0, type: 'cylinder' },
			sphericalNormals: { lod3: true },
			maxLod: 3,
			distance: { min: 0, max: 550 },
			scale: { min: 1.0, max: 1.5 },
			slope: { min: 0, max: 0.15 },
			height: { min: 1490, max: 2120 },
			density: 80,
		},
	],
	vegetationEnabled: true,
	vegetationDensity: 1.0,

	// Water
	waterMaxDepth: 340,
	waterShorelineDepthThreshold: 17,
	waterShallowDepthThreshold: 137,
	waterMaxVisibleDepth: 55,
	waterEdgeFadeDistance: 0.25,
	waterColor: [0.0, 0.12, 0.06],
}

export default mountainPreset
