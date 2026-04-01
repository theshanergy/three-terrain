import { create } from 'zustand'
import { normalizeDirection } from '../utils/vectorHelpers'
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

const defaultPreset = mountainPreset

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
	meshResolution: defaultPreset.meshResolution,

	setTerrainSize: (v) => set({ terrainSize: v }),
	setTerrainHeightScale: (v) => set({ terrainHeightScale: v }),
	setMeshResolution: (v) => set({ meshResolution: v }),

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
	rootSize: 1024,        // size of each quadtree root chunk in world units
	viewRange: 2,          // number of root chunks to load in each direction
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
	waterMaxDepth: defaultPreset.waterMaxDepth,
	waterShorelineDepthThreshold: defaultPreset.waterShorelineDepthThreshold,
	waterShallowDepthThreshold: defaultPreset.waterShallowDepthThreshold,
	waterMaxVisibleDepth: defaultPreset.waterMaxVisibleDepth,
	waterEdgeFadeDistance: defaultPreset.waterEdgeFadeDistance,
	waterColor: defaultPreset.waterColor,

	setWaterMaxDepth: (v) => set({ waterMaxDepth: v }),
	setWaterShorelineDepthThreshold: (v) => set({ waterShorelineDepthThreshold: v }),
	setWaterShallowDepthThreshold: (v) => set({ waterShallowDepthThreshold: v }),
	setWaterMaxVisibleDepth: (v) => set({ waterMaxVisibleDepth: v }),
	setWaterEdgeFadeDistance: (v) => set({ waterEdgeFadeDistance: v }),
	setWaterColor: (v) => set({ waterColor: v }),

	// ========================================
	// PRESET APPLICATION
	// ========================================
	applyPreset: (preset) => {
		const updates = {}

		// Environment
		if (preset.sunDirection !== undefined) updates.sunDirection = normalizeDirection(preset.sunDirection)
		if (preset.sunColor !== undefined) updates.sunColor = preset.sunColor
		if (preset.skyColorZenith !== undefined) updates.skyColorZenith = preset.skyColorZenith
		if (preset.skyColorHorizon !== undefined) updates.skyColorHorizon = preset.skyColorHorizon

		// Erosion
		const erosionKeys = [
			'erosionScale', 'erosionStrength', 'erosionGullyWeight', 'erosionDetail',
			'ridgeRounding', 'creaseRounding', 'roundingInitMult', 'roundingOctaveMult',
			'onsetInitial', 'onsetOctave', 'onsetRidgeInitial', 'onsetRidgeOctave',
			'assumedSlopeValue', 'assumedSlopeAmount', 'cellScale', 'normalization',
			'erosionOctaves', 'erosionLacunarity', 'erosionGain',
		]
		erosionKeys.forEach((key) => {
			if (preset[key] !== undefined) updates[key] = preset[key]
		})

		// Height noise
		const heightKeys = [
			'heightOffset', 'heightOffsetPreserve', 'heightFrequency', 'heightAmp',
			'heightOctaves', 'heightLacunarity', 'heightGain',
		]
		heightKeys.forEach((key) => {
			if (preset[key] !== undefined) updates[key] = preset[key]
		})

		// Scale
		if (preset.terrainSize !== undefined) updates.terrainSize = preset.terrainSize
		if (preset.terrainHeightScale !== undefined) updates.terrainHeightScale = preset.terrainHeightScale
		if (preset.meshResolution !== undefined) updates.meshResolution = preset.meshResolution

		// Material
		const materialKeys = [
			'waterHeight', 'grassHeight', 'snowHeight',
			'cliffColor', 'dirtColor', 'grassColor1', 'grassColor2', 'sandColor', 'snowColor',
		]
		materialKeys.forEach((key) => {
			if (preset[key] !== undefined) updates[key] = preset[key]
		})

		// Vegetation
		if (preset.vegetation !== undefined) updates.vegetation = preset.vegetation
		if (preset.vegetationEnabled !== undefined) updates.vegetationEnabled = preset.vegetationEnabled
		if (preset.vegetationDensity !== undefined) updates.vegetationDensity = preset.vegetationDensity

		// Water
		const waterKeys = [
			'waterMaxDepth', 'waterShorelineDepthThreshold', 'waterShallowDepthThreshold',
			'waterMaxVisibleDepth', 'waterEdgeFadeDistance', 'waterColor',
		]
		waterKeys.forEach((key) => {
			if (preset[key] !== undefined) updates[key] = preset[key]
		})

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
