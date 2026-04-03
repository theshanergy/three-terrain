// GPU compute configuration shared between useErosionCompute and useTerrainMaterial.
// Both the render target size and the GLSL texelSize constant must use this value.
export const BUFFER_SIZE = 1024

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

	// Material thresholds (used by erosion compute + water/grass systems)
	waterHeight: 0.36,
	grassHeight: 0.465,

	// Global vegetation controls
	vegetationEnabled: true,
	vegetationDensity: 1.0,

	// Config-driven terrain layers — composited bottom-to-top.
	// Each layer has textures (full PBR), a tint, uvScale, and blend conditions.
	// Blend conditions multiply together; each is a smoothstep on a shader input.
	// Available inputs: height, slope, erosion, grassCoverage, trees.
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
			name: 'rock',
			tint: [0.22, 0.2, 0.2],
			textures: {
				albedo: '/assets/images/ground/dark_rough_rock_albedo.jpg',
				normal: '/assets/images/ground/dark_rough_rock_normal.jpg',
			},
			uvScale: 0.02,
			blend: [{ input: 'height', range: [0.3, 0.42] }],
		},
		{
			name: 'dirt',
			tint: [0.6, 0.5, 0.4],
			textures: {
				albedo: '/assets/images/ground/brown_mud_dry_diff_1k.jpg',
				normal: '/assets/images/ground/brown_mud_dry_nor_gl_1k.jpg',
			},
			uvScale: 0.04,
			blend: [{ input: 'erosion', range: [0.6, 0.0], noise: 1.5 }],
		},
		{
			name: 'snow',
			tint: [1.0, 1.0, 1.0],
			textures: {
				albedo: '/assets/images/ground/snow.jpg',
				normal: '/assets/images/ground/snow_normal.jpg',
			},
			uvScale: 0.04,
			blend: [{ input: 'height', range: [0.49, 0.57], noise: 0.02 }],
		},
		{
			name: 'trees',
			tint: [0.12, 0.26, 0.1],
			blend: [{ input: 'trees', range: [0.36, 0.82] }],
			opacity: 0.6,
		},
		{
			name: 'sand',
			tint: [0.76, 0.7, 0.5],
			textures: { albedo: '/assets/images/ground/terrain_sand.jpg' },
			uvScale: 0.021,
			blend: [
				{ input: 'grassCoverage' },
				{ input: 'slope', range: [0.25, 0.0], noise: 0.1 },
			],
		},
		{
			name: 'grass',
			tint: [0.39, 0.54, 0.23],
			textures: { albedo: '/assets/images/ground/terrain_grass.jpg' },
			uvScale: 0.021,
			blend: [
				{ input: 'grassCoverage' },
				{ input: 'height', range: [0.36, 0.42] },
				{ input: 'slope', range: [0.2, 0.0], noise: 0.1 },
			],
			vegetation: [
				{
					type: 'grass',
					color: [0.39, 0.54, 0.23],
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
			tint: [0.22, 0.17, 0.12],
			textures: {
				albedo: '/assets/images/ground/brown_mud_dry_diff_1k.jpg',
				normal: '/assets/images/ground/brown_mud_dry_nor_gl_1k.jpg',
			},
			uvScale: 0.04,
			roughnessValue: 1.0,
			opacity: 0.85,
			blend: [
				{ input: 'grassCoverage' },
				{ input: 'height', range: [0.36, 0.42] },
				{ input: 'slope', range: [0.2, 0.0], noise: 0.1 },
				{ input: 'cameraDistance', range: [150, 0] },
			],
		},
	],

	// Water
	waterShorelineDepthThreshold: 2.5,
	waterShallowDepthThreshold: 20.0,
	waterMaxVisibleDepth: 8.0,
	waterEdgeFadeDistance: 0.25,
	waterColor: [0.0, 0.12, 0.06],
}

// ---------------------------------------------------------------------------
// Blend channel mapping — bridges GPU heightmap channels to CPU blend evaluation.
// The heightmap stores vec4(height, erosionOcclusion, grassCoverage, trees).
// These constants let vegetation placement evaluate layer blend conditions on CPU
// using the same data the material shader uses on GPU.
// ---------------------------------------------------------------------------

// Maps blend input names to RGBA channel indices in the heightmap texture.
export const BLEND_CHANNEL_MAP = {
	height: 0,
	erosion: 1,
	grassCoverage: 2,
	trees: 3,
}

// Remap raw [0,1] channel values to match the material shader's interpretation.
// Must stay in sync with useTerrainMaterial's hmData decode.
export const BLEND_CHANNEL_REMAP = {
	// height: identity — normalizedHeight ≈ raw R channel
	erosion: (v) => Math.max(0, Math.min(1, v * 2 - 0.5)),
	trees: (v) => v * 2 - 1,
	// grassCoverage: identity — raw B channel
}

// ---------------------------------------------------------------------------
// Terrain layer utilities — extract vegetation from terrainLayers
// ---------------------------------------------------------------------------

/** Collect all model-based (non-grass) vegetation entries from terrain layers.
 *  Each entry is augmented with the parent layer's blend conditions so vegetation
 *  placement can use the layer as the single source of truth. */
export function getModelVegetation(layers) {
	const result = []
	for (const layer of layers) {
		if (!layer.vegetation) continue
		for (const veg of layer.vegetation) {
			if (veg.type !== 'grass') {
				result.push({
					...veg,
					layerBlend: layer.blend || [],
				})
			}
		}
	}
	return result
}

/** Find the grass vegetation entry from terrain layers (if any). */
export function getGrassVegetation(layers) {
	for (const layer of layers) {
		if (!layer.vegetation) continue
		for (const veg of layer.vegetation) {
			if (veg.type === 'grass') return veg
		}
	}
	return null
}
