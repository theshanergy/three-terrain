export const TERRAIN_DEFAULTS = {
	// Environment
	sunDirection: [0.545, 0.365, 0.4],
	sunColor: '#fff1db',
	skyColorZenith: '#5b99d2',
	skyColorHorizon: '#bfdaf2',

	// World / climate — one seed-deterministic infinite world. Continentalness
	// lays out oceans → shorelines → inland highlands; moisture changes landform
	// relief and baked forest suitability.
	// Frequencies are in noise space (worldPos / terrainSize).
	worldSeed: 0,
	continentFrequency: 0.5,
	moistureFrequency: 0.35,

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
			tint: '#8f7a5f',
			textures: {
				albedo: '/assets/images/ground/brown_mud_dry_diff_1k.jpg',
				normal: '/assets/images/ground/brown_mud_dry_nor_gl_1k.jpg',
			},
			uvScale: 0.035,
			blend: [],
		},
		{
			name: 'rock',
			textures: {
				albedo: '/assets/images/ground/dark_rough_rock_albedo.jpg',
				normal: '/assets/images/ground/dark_rough_rock_normal.jpg',
			},
			uvScale: 0.02,
			blend: [
				{ input: 'height', range: [0.43, 0.505], noise: 0.012 },
				{ input: 'slope', range: [0.11, 0.32], noise: 0.06 },
			],
		},
		// Shoreline + seafloor sand: covers everything from below the waterline
		// up through the beach band, restricted to gentle slopes so cliff coasts
		// stay rocky. Independent of moisture — beaches ring every landmass.
		{
			name: 'beach',
			tint: '#cbb98f',
			textures: {
				albedo: '/assets/images/ground/sand.jpg',
				normal: '/assets/images/ground/sand_normal.jpg',
			},
			uvScale: 0.03,
			blend: [
				{ input: 'height', range: [0.39, 0.374], noise: 0.015 },
				{ input: 'slope', range: [0.3, 0.1], noise: 0.1 },
			],
		},
		{
			name: 'snow',
			tint: '#ffffff',
			textures: {
				albedo: '/assets/images/ground/snow.jpg',
				normal: '/assets/images/ground/snow_normal.jpg',
			},
			uvScale: 0.04,
			blend: [{ input: 'height', range: [0.51, 0.58], noise: 0.02 }],
		},
		{
			name: 'sand',
			tint: '#bfa86f',
			textures: { albedo: '/assets/images/ground/terrain_sand.jpg' },
			uvScale: 0.021,
			opacity: 0.68,
			blend: [
				{ input: 'grassCoverage', range: [0.58, 0.05] },
				{ input: 'height', range: [0.382, 0.405] },
				{ input: 'height', range: [0.455, 0.415], noise: 0.015 },
				{ input: 'slope', range: [0.22, 0.02], noise: 0.08 },
			],
		},
		{
			name: 'grass',
			tint: '#638a3b',
			textures: { albedo: '/assets/images/ground/terrain_grass.jpg' },
			uvScale: 0.021,
			blend: [
				{ input: 'grassCoverage' },
				{ input: 'height', range: [0.375, 0.415] },
				{ input: 'slope', range: [0.28, 0.035], noise: 0.1 },
			],
			vegetation: [
				{
					type: 'grass',
					color: '#556c0b',
					windIntensity: 1.5,
				},
			],
		},
		// Near-camera dirt: blends dirt over grass within the grass blade radius,
		// so looking straight down you see dirt through the blades rather than the grass texture.
		// cameraDistance range [150, 0] → 0 weight at 150 world units, 1 weight at the camera.
		// The other conditions mirror the grass layer so it only activates where grass would appear.
		{
			name: 'grassDirt',
			tint: '#382b1f',
			textures: {
				albedo: '/assets/images/ground/brown_mud_dry_diff_1k.jpg',
				normal: '/assets/images/ground/brown_mud_dry_nor_gl_1k.jpg',
			},
			uvScale: 0.04,
			roughnessValue: 1.0,
			opacity: 0.85,
			blend: [
				{ input: 'grassCoverage' },
				{ input: 'height', range: [0.375, 0.415] },
				{ input: 'slope', range: [0.28, 0.035], noise: 0.1 },
				{ input: 'cameraDistance', range: [100, 0] },
			],
		},
		// Tree carrier layer — no textures, purely hosts forest vegetation.
		// Placement follows the GPU-baked forest suitability channel, with a
		// final CPU slope gate to prevent bilinear mask bleed onto cliff faces.
		{
			name: 'trees',
			blend: [
				{ input: 'trees', range: [0.1, 0.85] },
				{ input: 'slope', range: [0.18, 0.035] },
			],
			vegetation: [
				{
					name: 'pine_large',
					model: '/assets/models/environment/pine_trees.glb',
					meshes: { lod0: 'SM_Pine01', lod1: 'SM_Pine01_lod1', lod2: 'SM_Pine01_lod2', lod3: 'SM_Pine01_lod3' },
					sphericalNormals: { lod3: true },
					maxLod: 3,
					scale: { min: 1.05, max: 2.05 },
					edgeScaleMin: 0.68,
					edgeScalePower: 0.65,
					radialScaleJitter: 0.1,
					heightScaleJitter: 0.18,
					density: 720,
				},
				{
					name: 'pine_large_02',
					model: '/assets/models/environment/pine_trees.glb',
					meshes: { lod0: 'SM_Pine02', lod1: 'SM_Pine02_lod1', lod2: 'SM_Pine02_lod2', lod3: 'SM_Pine02_lod3' },
					sphericalNormals: { lod3: true },
					maxLod: 3,
					scale: { min: 1.05, max: 2.1 },
					edgeScaleMin: 0.68,
					edgeScalePower: 0.65,
					radialScaleJitter: 0.1,
					heightScaleJitter: 0.18,
					density: 680,
				},
				{
					name: 'pine_dead',
					model: '/assets/models/environment/pine_trees.glb',
					meshes: { lod0: 'SM_PineDead01', lod1: 'SM_PineDead01_lod1', lod2: 'SM_PineDead01_lod2', lod3: 'SM_PineDead01_lod3' },
					sphericalNormals: { lod3: true },
					maxLod: 3,
					scale: { min: 0.9, max: 1.65 },
					edgeScaleMin: 0.62,
					edgeScalePower: 0.75,
					radialScaleJitter: 0.08,
					heightScaleJitter: 0.14,
					density: 26,
				},
				{
					name: 'pine_medium',
					model: '/assets/models/environment/pine_trees.glb',
					meshes: { lod0: 'SM_PineMedium01', lod1: 'SM_PineMedium01_lod1', lod2: 'SM_PineMedium01_lod2', lod3: 'SM_PineMedium01_lod3' },
					sphericalNormals: { lod3: true },
					maxLod: 3,
					scale: { min: 0.9, max: 1.45 },
					edgeScaleMin: 0.72,
					edgeScalePower: 0.7,
					radialScaleJitter: 0.12,
					heightScaleJitter: 0.2,
					density: 180,
				},
			],
		},
	],

	// Water — depth thresholds sized for real oceans (world units)
	waterShorelineDepthThreshold: 17,
	waterShallowDepthThreshold: 137,
	waterMaxVisibleDepth: 55,
	waterEdgeFadeDistance: 0.25,
	waterColor: '#001f0f',
}
