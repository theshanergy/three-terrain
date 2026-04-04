// All biome presets consolidated into a single module.
// Each preset only specifies values that differ from TERRAIN_DEFAULTS.

import { TERRAIN_DEFAULTS } from './terrain'

export const DEFAULT_BIOME = 'mountain'

export const biomes = {
	mountain: {
		name: 'Mountain',
		description: 'Rugged alpine terrain with deep erosion gullies and snow-capped peaks.',
		terrainLayers: [
			...TERRAIN_DEFAULTS.terrainLayers,
			{
				name: 'trees',
				blend: [{ input: 'trees', range: [0.36, 0.82] }],
				vegetation: [
					{
						name: 'pine_large',
						model: '/assets/models/environment/pine_trees.glb',
						meshes: { lod0: 'SM_Pine01', lod1: 'SM_Pine01_lod1', lod2: 'SM_Pine01_lod2', lod3: 'SM_Pine01_lod3' },
						sphericalNormals: { lod3: true },
						maxLod: 3,
						scale: { min: 1.2, max: 2.2 },
						density: 600,
					},
					{
						name: 'pine_large_02',
						model: '/assets/models/environment/pine_trees.glb',
						meshes: { lod0: 'SM_Pine02', lod1: 'SM_Pine02_lod1', lod2: 'SM_Pine02_lod2', lod3: 'SM_Pine02_lod3' },
						sphericalNormals: { lod3: true },
						maxLod: 3,
						scale: { min: 1.2, max: 2.2 },
						density: 600,
					},
					{
						name: 'pine_dead',
						model: '/assets/models/environment/pine_trees.glb',
						meshes: { lod0: 'SM_PineDead01', lod1: 'SM_PineDead01_lod1', lod2: 'SM_PineDead01_lod2', lod3: 'SM_PineDead01_lod3' },
						sphericalNormals: { lod3: true },
						maxLod: 3,
						scale: { min: 1.0, max: 1.8 },
						density: 40,
					},
					{
						name: 'pine_medium',
						model: '/assets/models/environment/pine_trees.glb',
						meshes: { lod0: 'SM_PineMedium01', lod1: 'SM_PineMedium01_lod1', lod2: 'SM_PineMedium01_lod2', lod3: 'SM_PineMedium01_lod3' },
						sphericalNormals: { lod3: true },
						maxLod: 3,
						scale: { min: 1.0, max: 1.5 },
						density: 80,
					},
				],
			},
		],
		waterShorelineDepthThreshold: 17,
		waterShallowDepthThreshold: 137,
		waterMaxVisibleDepth: 55,
	},

	desert: {
		name: 'Desert',
		description: 'Flat arid sandy terrain with gentle rolling dunes.',
		sunDirection: [0.6, 0.3, 0.35],
		sunColor: '#d1af49',
		skyColorZenith: '#598ccc',
		skyColorHorizon: '#ccc7b3',
		// Very gentle erosion — smooth rounded dune shapes, no canyon carving
		erosionScale: 0.05,
		erosionStrength: 0.05,
		erosionGullyWeight: 0.05,
		erosionDetail: 0.5,
		ridgeRounding: 0.95,
		creaseRounding: 0.7,
		roundingInitMult: 0.4,
		onsetInitial: 0.55,
		onsetOctave: 0.6,
		onsetRidgeInitial: 1.0,
		onsetRidgeOctave: 0.8,
		assumedSlopeValue: 0.3,
		assumedSlopeAmount: 0.5,
		cellScale: 1.0,
		erosionOctaves: 2,
		erosionGain: 0.35,
		// Low amplitude, medium-frequency for flat dune fields
		heightOffset: 0,
		heightFrequency: 6.0,
		heightAmp: 0.035,
		heightOctaves: 2,
		heightGain: 0.4,
		waterHeight: 0.0,
		grassHeight: 0.0,
		// Sand-only material — matches the original single-texture sand terrain
		terrainLayers: [
			{
				name: 'sand',
				tint: '#d9bf8c',
				textures: {
					albedo: '/assets/images/ground/sand.jpg',
					normal: '/assets/images/ground/sand_normal.jpg',
				},
				uvScale: 0.04,
				blend: [],
			},
		],
	},

	winter: {
		name: 'Winter',
		description: 'Snow-covered terrain with cold, crisp atmosphere and rounded peaks.',
		sunDirection: [0.3, 0.25, 0.5],
		sunColor: '#eef4f6',
		skyColorZenith: '#4d82b3',
		skyColorHorizon: '#e4edf1',
		erosionScale: 0.13,
		erosionStrength: 0.18,
		erosionGullyWeight: 0.4,
		erosionDetail: 1.2,
		ridgeRounding: 0.5,
		creaseRounding: 0.4,
		roundingInitMult: 0.3,
		onsetInitial: 1.1,
		onsetOctave: 1.1,
		onsetRidgeInitial: 2.5,
		onsetRidgeOctave: 1.3,
		assumedSlopeValue: 0.6,
		assumedSlopeAmount: 0.9,
		erosionOctaves: 4,
		heightOffset: -0.6,
		heightFrequency: 2.8,
		heightAmp: 0.11,
		waterHeight: 0.34,
		grassHeight: 0.42,
		vegetationEnabled: false,
		waterMaxVisibleDepth: 12.0,
		waterColor: '#000d26',
		terrainLayers: [
			{
				name: 'rock',
				tint: '#404047',
				textures: {
					albedo: '/assets/images/ground/dark_rough_rock_albedo.jpg',
					normal: '/assets/images/ground/dark_rough_rock_normal.jpg',
				},
				uvScale: 0.02,
				blend: [{ input: 'height', range: [0.3, 0.42] }],
			},
			{
				name: 'dirt',
				tint: '#807a73',
				textures: {
					albedo: '/assets/images/ground/brown_mud_dry_diff_1k.jpg',
					normal: '/assets/images/ground/brown_mud_dry_nor_gl_1k.jpg',
				},
				uvScale: 0.04,
				blend: [{ input: 'erosion', range: [0.6, 0.0], noise: 1.5 }],
			},
			{
				name: 'snow',
				tint: '#f2f7ff',
				textures: {
					albedo: '/assets/images/ground/snow.jpg',
					normal: '/assets/images/ground/snow_normal.jpg',
				},
				uvScale: 0.04,
				blend: [{ input: 'height', range: [0.36, 0.44], noise: 0.02 }],
			},
			{
				name: 'sand',
				tint: '#b3ad99',
				textures: { albedo: '/assets/images/ground/terrain_sand.jpg' },
				uvScale: 0.021,
				blend: [{ input: 'grassCoverage' }, { input: 'slope', range: [0.25, 0.0], noise: 0.1 }],
			},
			{
				name: 'grass',
				tint: '#40472b',
				textures: { albedo: '/assets/images/ground/terrain_grass.jpg' },
				uvScale: 0.021,
				blend: [{ input: 'grassCoverage' }, { input: 'height', range: [0.34, 0.4] }, { input: 'slope', range: [0.2, 0.0], noise: 0.1 }],
				// No grass vegetation in winter — ground texture only
			},
		],
	},

	subtleErosion: {
		name: 'Subtle Erosion',
		description: 'Nearly smooth terrain with barely visible erosion patterns.',
		erosionStrength: 0.01,
	},

	moderateErosion: {
		name: 'Moderate Erosion',
		description: 'Clearly visible erosion gullies at moderate strength.',
		erosionStrength: 0.1,
	},

	fineGullies: {
		name: 'Fine Gullies',
		description: 'Tightly packed erosion channels with fine-scale detail.',
		erosionScale: 0.08,
	},

	broadValleys: {
		name: 'Broad Valleys',
		description: 'Wide sweeping erosion channels with large-scale features.',
		erosionScale: 0.25,
	},

	complexGullies: {
		name: 'Complex Gullies',
		description: 'Dense branching gully network with high erosion detail.',
		erosionDetail: 3.0,
	},

	cleanGullies: {
		name: 'Clean Gullies',
		description: 'Simple clean gully channels restricted to steep slopes.',
		erosionDetail: 0.7,
	},

	creaseRounding: {
		name: 'Crease Rounding',
		description: 'Rounded valley floors with sharp ridge lines.',
		creaseRounding: 1.0,
	},

	smoothRounded: {
		name: 'Smooth Rounded',
		description: 'Soft weathered terrain with rounded ridges and creases.',
		ridgeRounding: 1.0,
		creaseRounding: 1.0,
	},

	sharpRidges: {
		name: 'Sharp Ridges',
		description: 'Rounded peaks with sharp crease lines between gullies.',
		ridgeRounding: 1.0,
	},
}

export function getBiomePresetList() {
	return Object.entries(biomes).map(([id, b]) => ({ id, name: b.name }))
}
