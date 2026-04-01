/**
 * Mountain Biome Preset
 * Strong erosion with deep gullies, prominent ridges, and alpine vegetation.
 * This is the default preset - matches the reference erosion shader defaults.
 */

import { createGrassMesh } from '../utils/vegetation/grassMesh'

export const mountainPreset = {
	name: 'Mountain',
	description: 'Rugged alpine terrain with deep erosion gullies and snow-capped peaks.',

	// Vegetation (overrides EROSION_BASE — different height range and full pine tree set)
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

	// Water (overrides EROSION_BASE — deeper, more visible for mountain lakes)
	waterShorelineDepthThreshold: 17,
	waterShallowDepthThreshold: 137,
	waterMaxVisibleDepth: 55,
}

export default mountainPreset
