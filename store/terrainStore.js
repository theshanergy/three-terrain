import { create } from 'zustand'
import { normalizeDirection } from '../utils/vectorHelpers'
import { createGrassMesh } from '../utils/vegetation/grassMesh'
import desertPreset from '../presets/desert'
import mountainPreset from '../presets/mountain'
import winterPreset from '../presets/winter'
import subtleErosionPreset from '../presets/subtleErosion'
import moderateErosionPreset from '../presets/moderateErosion'
import fineGulliesPreset from '../presets/fineGullies'
import broadValleysPreset from '../presets/broadValleys'
import complexGulliesPreset from '../presets/complexGullies'
import cleanGulliesPreset from '../presets/cleanGullies'
import creaseRoundingPreset from '../presets/creaseRounding'
import smoothRoundedPreset from '../presets/smoothRounded'
import sharpRidgesPreset from '../presets/sharpRidges'

const BASE_DEFAULTS = {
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
	waterShorelineDepthThreshold: 2.5,
	waterShallowDepthThreshold: 20.0,
	waterMaxVisibleDepth: 8.0,
	waterEdgeFadeDistance: 0.25,
	waterColor: [0.0, 0.12, 0.06],
}

const BIOME_PRESETS = {
	mountain: mountainPreset,
	desert: desertPreset,
	winter: winterPreset,
	subtleErosion: subtleErosionPreset,
	moderateErosion: moderateErosionPreset,
	fineGullies: fineGulliesPreset,
	broadValleys: broadValleysPreset,
	complexGullies: complexGulliesPreset,
	cleanGullies: cleanGulliesPreset,
	creaseRounding: creaseRoundingPreset,
	smoothRounded: smoothRoundedPreset,
	sharpRidges: sharpRidgesPreset,
}

export function getBiomePresetList() {
	return Object.entries(BIOME_PRESETS).map(([key, preset]) => ({
		id: key,
		name: preset.name,
		description: preset.description,
	}))
}

const defaultPreset = { ...BASE_DEFAULTS, ...mountainPreset }

const useTerrainStore = create((set, get) => ({
	// Scene state
	sceneLoaded: false,
	setSceneLoaded: (loaded) => set({ sceneLoaded: loaded }),
	performanceDegraded: false,
	setPerformanceDegraded: (degraded) => set({ performanceDegraded: degraded }),
	notification: null,
	showNotification: (data) => set({ notification: { ...data, id: Date.now() } }),
	hideNotification: () => set({ notification: null }),

	// ========================================
	// ENVIRONMENT
	// ========================================
	sunDirection: normalizeDirection(defaultPreset.sunDirection),
	sunColor: defaultPreset.sunColor,
	skyColorZenith: defaultPreset.skyColorZenith,
	skyColorHorizon: defaultPreset.skyColorHorizon,
	setSunDirection: (d) => set({ sunDirection: d }),
	setSunColor: (c) => set({ sunColor: c }),
	setSkyColorZenith: (c) => set({ skyColorZenith: c }),
	setSkyColorHorizon: (c) => set({ skyColorHorizon: c }),

	// ========================================
	// EROSION PARAMETERS
	// ========================================
	erosionScale: defaultPreset.erosionScale,
	erosionStrength: defaultPreset.erosionStrength,
	erosionGullyWeight: defaultPreset.erosionGullyWeight,
	erosionDetail: defaultPreset.erosionDetail,
	ridgeRounding: defaultPreset.ridgeRounding,
	creaseRounding: defaultPreset.creaseRounding,
	roundingInitMult: defaultPreset.roundingInitMult,
	roundingOctaveMult: defaultPreset.roundingOctaveMult,
	onsetInitial: defaultPreset.onsetInitial,
	onsetOctave: defaultPreset.onsetOctave,
	onsetRidgeInitial: defaultPreset.onsetRidgeInitial,
	onsetRidgeOctave: defaultPreset.onsetRidgeOctave,
	assumedSlopeValue: defaultPreset.assumedSlopeValue,
	assumedSlopeAmount: defaultPreset.assumedSlopeAmount,
	cellScale: defaultPreset.cellScale,
	normalization: defaultPreset.normalization,
	erosionOctaves: defaultPreset.erosionOctaves,
	erosionLacunarity: defaultPreset.erosionLacunarity,
	erosionGain: defaultPreset.erosionGain,

	setErosionScale: (v) => set({ erosionScale: v }),
	setErosionStrength: (v) => set({ erosionStrength: v }),
	setErosionGullyWeight: (v) => set({ erosionGullyWeight: v }),
	setErosionDetail: (v) => set({ erosionDetail: v }),
	setRidgeRounding: (v) => set({ ridgeRounding: v }),
	setCreaseRounding: (v) => set({ creaseRounding: v }),
	setRoundingInitMult: (v) => set({ roundingInitMult: v }),
	setRoundingOctaveMult: (v) => set({ roundingOctaveMult: v }),
	setOnsetInitial: (v) => set({ onsetInitial: v }),
	setOnsetOctave: (v) => set({ onsetOctave: v }),
	setOnsetRidgeInitial: (v) => set({ onsetRidgeInitial: v }),
	setOnsetRidgeOctave: (v) => set({ onsetRidgeOctave: v }),
	setAssumedSlopeValue: (v) => set({ assumedSlopeValue: v }),
	setAssumedSlopeAmount: (v) => set({ assumedSlopeAmount: v }),
	setCellScale: (v) => set({ cellScale: v }),
	setNormalization: (v) => set({ normalization: v }),
	setErosionOctaves: (v) => set({ erosionOctaves: v }),
	setErosionLacunarity: (v) => set({ erosionLacunarity: v }),
	setErosionGain: (v) => set({ erosionGain: v }),

	// ========================================
	// BASE HEIGHT NOISE
	// ========================================
	heightOffset: defaultPreset.heightOffset,
	heightOffsetPreserve: defaultPreset.heightOffsetPreserve,
	heightFrequency: defaultPreset.heightFrequency,
	heightAmp: defaultPreset.heightAmp,
	heightOctaves: defaultPreset.heightOctaves,
	heightLacunarity: defaultPreset.heightLacunarity,
	heightGain: defaultPreset.heightGain,

	setHeightOffset: (v) => set({ heightOffset: v }),
	setHeightOffsetPreserve: (v) => set({ heightOffsetPreserve: v }),
	setHeightFrequency: (v) => set({ heightFrequency: v }),
	setHeightAmp: (v) => set({ heightAmp: v }),
	setHeightOctaves: (v) => set({ heightOctaves: v }),
	setHeightLacunarity: (v) => set({ heightLacunarity: v }),
	setHeightGain: (v) => set({ heightGain: v }),

	// ========================================
	// TERRAIN SCALE
	// ========================================
	terrainSize: defaultPreset.terrainSize,
	terrainHeightScale: defaultPreset.terrainHeightScale,

	setTerrainSize: (v) => set({ terrainSize: v }),
	setTerrainHeightScale: (v) => set({ terrainHeightScale: v }),

	// ========================================
	// MATERIAL THRESHOLDS & COLORS
	// ========================================
	waterHeight: defaultPreset.waterHeight,
	grassHeight: defaultPreset.grassHeight,
	snowHeight: defaultPreset.snowHeight,
	cliffColor: defaultPreset.cliffColor,
	dirtColor: defaultPreset.dirtColor,
	grassColor1: defaultPreset.grassColor1,
	grassColor2: defaultPreset.grassColor2,
	sandColor: defaultPreset.sandColor,
	snowColor: defaultPreset.snowColor,

	setWaterHeight: (v) => set({ waterHeight: v }),
	setGrassHeight: (v) => set({ grassHeight: v }),
	setSnowHeight: (v) => set({ snowHeight: v }),
	setCliffColor: (v) => set({ cliffColor: v }),
	setDirtColor: (v) => set({ dirtColor: v }),
	setGrassColor1: (v) => set({ grassColor1: v }),
	setGrassColor2: (v) => set({ grassColor2: v }),
	setSandColor: (v) => set({ sandColor: v }),
	setSnowColor: (v) => set({ snowColor: v }),

	// ========================================
	// LOD / QUADTREE
	// ========================================
	tileResolution: 32,    // segments per tile (same for all LOD levels)
	minTileSize: 32,       // smallest tile size in world units
	rootSize: 2048,        // size of each quadtree root chunk in world units
	viewRange: 5,          // number of root chunks to load in each direction
	lodSplitFactor: 2.5,   // distance multiplier that triggers subdivision
	lodHysteresis: 1.3,    // hysteresis to prevent LOD popping

	// ========================================
	// VEGETATION
	// ========================================
	vegetation: defaultPreset.vegetation,
	vegetationEnabled: defaultPreset.vegetationEnabled,
	vegetationDensity: defaultPreset.vegetationDensity,

	setVegetation: (updater) =>
		set((state) => ({
			vegetation: typeof updater === 'function' ? updater(state.vegetation) : updater,
		})),
	setVegetationEnabled: (v) => set({ vegetationEnabled: v }),
	setVegetationDensity: (v) => set({ vegetationDensity: v }),

	// ========================================
	// WATER
	// ========================================
	waterShorelineDepthThreshold: defaultPreset.waterShorelineDepthThreshold,
	waterShallowDepthThreshold: defaultPreset.waterShallowDepthThreshold,
	waterMaxVisibleDepth: defaultPreset.waterMaxVisibleDepth,
	waterEdgeFadeDistance: defaultPreset.waterEdgeFadeDistance,
	waterColor: defaultPreset.waterColor,

	setWaterShorelineDepthThreshold: (v) => set({ waterShorelineDepthThreshold: v }),
	setWaterShallowDepthThreshold: (v) => set({ waterShallowDepthThreshold: v }),
	setWaterMaxVisibleDepth: (v) => set({ waterMaxVisibleDepth: v }),
	setWaterEdgeFadeDistance: (v) => set({ waterEdgeFadeDistance: v }),
	setWaterColor: (v) => set({ waterColor: v }),

	// ========================================
	// PRESET APPLICATION
	// ========================================
	applyPreset: (preset) => {
		// Merge base defaults with preset overrides, then normalize sunDirection
		const { name, description, sunDirection, ...rest } = { ...BASE_DEFAULTS, ...preset }
		const updates = { ...rest }
		if (sunDirection !== undefined) updates.sunDirection = normalizeDirection(sunDirection)
		set(updates)
	},

	applyPresetById: (presetId) => {
		const preset = BIOME_PRESETS[presetId]
		if (preset) {
			get().applyPreset(preset)
		}
	},
}))

export default useTerrainStore
