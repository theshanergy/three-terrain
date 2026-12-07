export const ATMOSPHERE_MOODS = {
	'Golden Hour': {
		sunDirection: [0.78, 0.27, 0.56],
		sunColor: '#ffd394',
		skyColorZenith: '#1d56a8',
		skyColorHorizon: '#b9cfe3',
		waterColor: '#063345',
	},
	'Alpine Dawn': {
		sunDirection: [-0.82, 0.22, 0.53],
		sunColor: '#ffc290',
		skyColorZenith: '#21488e',
		skyColorHorizon: '#d6bfd0',
		waterColor: '#093044',
	},
	'Highland Noon': {
		sunDirection: [0.42, 0.72, 0.55],
		sunColor: '#fff5e4',
		skyColorZenith: '#246ec2',
		skyColorHorizon: '#b8d7ee',
		waterColor: '#063a4d',
	},
	'Nordic Mist': {
		sunDirection: [0.62, 0.24, -0.75],
		sunColor: '#f2d9be',
		skyColorZenith: '#335378',
		skyColorHorizon: '#b4c5d4',
		waterColor: '#0b2936',
	},
}

export const TERRAIN_DEFAULTS = {
	// Environment — Golden-Hour Pacific-Alpine Wilderness (hero default)
	sunDirection: [0.78, 0.27, 0.56],
	sunColor: '#ffd394',
	skyColorZenith: '#1d56a8',
	skyColorHorizon: '#b9cfe3',

	// World / climate — one seed-deterministic infinite world. Continentalness
	// lays out oceans → shorelines → broad continents & mountain ranges; moisture
	// drives expansive regional biomes (vast deserts/dunes vs multi-range forests).
	// Frequencies are in noise space (worldPos / terrainSize).
	worldSeed: 0,
	continentFrequency: 0.34,
	moistureFrequency: 0.30,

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

	// Material thresholds (used by erosion compute + water/grass systems)
	waterHeight: 0.36,
	grassHeight: 0.465,

	// Global vegetation controls
	vegetationEnabled: true,
	vegetationDensity: 1.0,

	// Config-driven terrain layers — composited bottom-to-top.
	// Each layer has textures (full PBR), an optional tint, uvScale, and blend conditions.
	// Blend conditions multiply together; each is a smoothstep on a shader input.
	// Available inputs: height, slope, erosion, grassCoverage, trees, cameraDistance.
	// Biome/climate fields intentionally are not layer inputs; when climate
	// matters, it should be baked into terrain-property masks such as trees.
	// range: [a, b] → smoothstep(a, b, input). If a > b, transition is inverted.
	// noise: adds breakup * noise to the input before smoothstep.
	// opacity: caps the final blend weight (default 1.0).
	// Layers may include an optional vegetation array. Vegetation types:
	//   type: 'grass' — instanced grass blades (color, windIntensity)
	//   (default)     — GLTF model instances (model, meshes, scale, density)
	// Model vegetation inherits placement from the parent layer's blend conditions
	// — the layer is the single source of truth for where vegetation can appear.
	terrainLayers: [
		{
			name: 'soil',
			tint: '#b1a288',
			textures: {
				albedo: '/assets/images/ground/forest_loam_diff_512.webp',
				normal: '/assets/images/ground/forest_loam_normal_512.webp',
			},
			uvScale: 0.25,
			coarseUvScale: 1 / 36,
			antiTile: true,
			blend: [],
		},
		{
			name: 'rock',
			tint: '#b8bfc7',
			textures: {
				albedo: '/assets/images/ground/slatecliffrock_albedo.jpg',
				normal: '/assets/images/ground/slatecliffrock_normal.jpg',
			},
			uvScale: 0.016,
			blend: [
				{ input: 'slope', range: [0.09, 0.22], noise: 0.05 },
			],
		},
		// Natural sandy beaches & shallow seafloor: uses the same clean sand albedo
		// as dunes without a normal map so wave-washed shorelines stay smooth.
		{
			name: 'beach',
			tint: '#ffffff',
			textures: {
				albedo: '/assets/images/ground/sand.jpg',
			},
			uvScale: 0.25,
			blend: [
				{ input: 'height', range: [0.388, 0.375], noise: 0.008 },
				{ input: 'slope', range: [0.28, 0.12], noise: 0.04 },
			],
		},
		// Open desert & wind-sculpted sand dunes: pure sand.jpg + sand_normal.jpg
		// at 0.33x normal scale (matching 4x4builder). Stays spotless on open
		// dunes while climbing partway up foothills before handing off to gritty
		// weathered desert slopes and sandstone ridges.
		{
			name: 'sand',
			tint: '#ffffff',
			textures: {
				albedo: '/assets/images/ground/sand.jpg',
				normal: '/assets/images/ground/sand_normal.jpg',
			},
			uvScale: 0.25,
			normalUvScale: 0.33,
			opacity: 1.0,
			blend: [
				{ input: 'grassCoverage', range: [0.98, 0.45] },
				{ input: 'height', range: [0.365, 0.374], noise: 0.003 },
				{ input: 'height', range: [0.445, 0.402], noise: 0.025 },
				{ input: 'slope', range: [0.20, 0.065], noise: 0.055 },
			],
		},
		// Dry meadow patches where grass thins out — shares the woven meadow texture
		// under a warm straw tint (matching offroadearth's dryMeadow layer).
		{
			name: 'dryMeadow',
			tint: '#f2e0a8',
			textures: {
				albedo: '/assets/images/ground/terrain_grass_desat_512.webp',
			},
			uvScale: 1 / 1.9,
			coarseUvScale: 1 / 16.5,
			opacity: 0.48,
			antiTile: true,
			blend: [
				{ input: 'grassCoverage', range: [0.55, 0.12] },
				{ input: 'height', range: [0.360, 0.365], noise: 0.002 },
				{ input: 'height', range: [0.465, 0.415], noise: 0.02 },
				{ input: 'slope', range: [0.30, 0.08], noise: 0.08 },
			],
		},
		{
			name: 'grass',
			tint: '#ffffff',
			textures: {
				albedo: '/assets/images/ground/terrain_grass_desat_512.webp',
			},
			uvScale: 1 / 1.9,
			coarseUvScale: 1 / 16.5,
			antiTile: true,
			blend: [
				{ input: 'grassCoverage' },
				{ input: 'height', range: [0.359, 0.3615], noise: 0.002 },
				{ input: 'slope', range: [0.30, 0.06], noise: 0.08 },
			],
			vegetation: [
				{
					type: 'grass',
					color: '#8da647',
					windIntensity: 1.35,
				},
			],
		},
		// Subtle near-camera forest dirt showing through close grass blades
		{
			name: 'grassDirt',
			tint: '#a59b7f',
			textures: {
				albedo: '/assets/images/ground/trail_dirt_diff_1k.webp',
				normal: '/assets/images/ground/trail_dirt_normal_512.webp',
			},
			uvScale: 1 / 2.2,
			coarseUvScale: 1 / 21,
			antiTile: true,
			roughnessValue: 1.0,
			opacity: 0.20,
			blend: [
				{ input: 'grassCoverage' },
				{ input: 'height', range: [0.359, 0.3615], noise: 0.002 },
				{ input: 'slope', range: [0.30, 0.06], noise: 0.08 },
				{ input: 'cameraDistance', range: [36, 4] },
			],
		},
		// Forest floor — compact pine-needle dirt under dense tree cover (exact ORE layer)
		{
			name: 'forestFloor',
			tint: '#91856d',
			textures: {
				albedo: '/assets/images/ground/trail_dirt_diff_1k.webp',
				normal: '/assets/images/ground/trail_dirt_normal_512.webp',
			},
			uvScale: 1 / 4,
			coarseUvScale: 1 / 36,
			antiTile: true,
			opacity: 0.60,
			blend: [
				{ input: 'trees', range: [0.32, 0.78] },
				{ input: 'grassCoverage', range: [0.25, 0.65] },
				{ input: 'slope', range: [0.24, 0.06], noise: 0.04 },
			],
		},
		// Slope-aware alpine snow: blankets high saddles & ridges while sheer
		// eroded cliff walls shed snow to reveal dramatic dark slate granite.
		{
			name: 'snow',
			tint: '#f6f8fc',
			textures: {
				albedo: '/assets/images/ground/snow.jpg',
				normal: '/assets/images/ground/snow_normal.jpg',
			},
			uvScale: 0.032,
			blend: [
				{ input: 'height', range: [0.478, 0.548], noise: 0.032 },
				{ input: 'slope', range: [0.38, 0.16], noise: 0.08 },
			],
		},
		// Tree carrier layer — no textures, purely hosts forest vegetation.
		// Strictly gated to vegetated humid ground above beaches/water and below snowfields
		// so pines never sprout on open desert dunes, beaches, cliffs, or snowpacks.
		{
			name: 'trees',
			blend: [
				{ input: 'trees', range: [0.12, 0.82] },
				{ input: 'grassCoverage', range: [0.38, 0.72] },
				{ input: 'height', range: [0.365, 0.372] },
				{ input: 'height', range: [0.490, 0.455] },
				{ input: 'slope', range: [0.18, 0.035] },
			],
			vegetation: [
				{
					name: 'pine_large',
					model: '/assets/models/environment/pine_trees.glb',
					meshes: { lod0: 'SM_Pine01', lod1: 'SM_Pine01_lod1', lod2: 'SM_Pine01_lod2' },
					maxLod: 2,
					impostor: true,
					scale: { min: 1.05, max: 2.15 },
					edgeScaleMin: 0.68,
					edgeScalePower: 0.65,
					radialScaleJitter: 0.11,
					heightScaleJitter: 0.18,
					density: 860,
				},
				{
					name: 'pine_large_02',
					model: '/assets/models/environment/pine_trees.glb',
					meshes: { lod0: 'SM_Pine02', lod1: 'SM_Pine02_lod1', lod2: 'SM_Pine02_lod2' },
					maxLod: 2,
					impostor: true,
					scale: { min: 1.05, max: 2.2 },
					edgeScaleMin: 0.68,
					edgeScalePower: 0.65,
					radialScaleJitter: 0.11,
					heightScaleJitter: 0.18,
					density: 820,
				},
				{
					name: 'pine_dead',
					model: '/assets/models/environment/pine_trees.glb',
					meshes: { lod0: 'SM_PineDead01', lod1: 'SM_PineDead01_lod1', lod2: 'SM_PineDead01_lod2' },
					maxLod: 2,
					impostor: true,
					scale: { min: 0.9, max: 1.65 },
					edgeScaleMin: 0.62,
					edgeScalePower: 0.75,
					radialScaleJitter: 0.08,
					heightScaleJitter: 0.14,
					density: 32,
				},
				{
					name: 'pine_medium',
					model: '/assets/models/environment/pine_trees.glb',
					meshes: { lod0: 'SM_PineMedium01', lod1: 'SM_PineMedium01_lod1', lod2: 'SM_PineMedium01_lod2' },
					maxLod: 2,
					impostor: true,
					scale: { min: 0.9, max: 1.5 },
					edgeScaleMin: 0.72,
					edgeScalePower: 0.7,
					radialScaleJitter: 0.12,
					heightScaleJitter: 0.2,
					density: 240,
				},
			],
		},
	],

	// Water — depth thresholds sized for real oceans (world units)
	waterShorelineDepthThreshold: 17,
	waterShallowDepthThreshold: 137,
	waterMaxVisibleDepth: 68,
	waterEdgeFadeDistance: 0.28,
	waterColor: '#063345',
}
