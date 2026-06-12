import { create } from 'zustand'
import { TERRAIN_DEFAULTS } from '../config/terrain'
import { LOD_DEFAULTS } from '../config/renderer'
import { biomes, DEFAULT_BIOME } from '../config/biomes'
import { getGrassVegetation } from '../utils/terrain/layerUtils'
import { normalizeDirection } from '../utils/math'

// Extract grass vegetation props from terrainLayers into flat store values.
// This avoids mutating terrainLayers (which would recompile shaders) when
// the user tweaks grass color or wind in the GUI.
const _defaultGrass = getGrassVegetation(TERRAIN_DEFAULTS.terrainLayers)
function extractGrassProps(layers) {
	const gv = getGrassVegetation(layers)
	return {
		grassColor: gv?.color ?? _defaultGrass?.color,
		grassWindIntensity: gv?.windIntensity ?? _defaultGrass?.windIntensity,
		grassEnabled: gv !== null,
	}
}

// Strip non-state keys (name, description) from merged biome defaults
const { name: _, description: __, ...defaults } = { ...TERRAIN_DEFAULTS, ...LOD_DEFAULTS, ...biomes[DEFAULT_BIOME] }

const useTerrainStore = create((set, get) => ({
	// All terrain parameter defaults
	...defaults,
	sunDirection: normalizeDirection(defaults.sunDirection),
	// Grass props extracted from terrainLayers for live editing
	...extractGrassProps(defaults.terrainLayers),

	// Generic setter for any store key (used by GUI controls)
	setValue: (key, value) => set({ [key]: value }),

	// Scene state
	sceneLoaded: false,
	setSceneLoaded: (v) => set({ sceneLoaded: v }),
	performanceDegraded: false,
	setPerformanceDegraded: (v) => set({ performanceDegraded: v }),

	// Cascaded Shadow Maps — set by Sun component, consumed by useCSMMaterial hook.
	csm: null,
	setCSM: (v) => set({ csm: v }),

	// Shadow maps render on demand (camera/sun movement is detected by Sun
	// directly). Shadow casters must bump this when their content changes so
	// the next frame re-renders the cascades.
	shadowVersion: 0,
	invalidateShadows: () => set((state) => ({ shadowVersion: state.shadowVersion + 1 })),

	// Preset application
	applyPreset: (preset) => {
		const { name, description, sunDirection, ...rest } = { ...TERRAIN_DEFAULTS, ...preset }
		const updates = { ...rest }
		if (sunDirection !== undefined) updates.sunDirection = normalizeDirection(sunDirection)
		// Extract grass props from the incoming terrainLayers
		Object.assign(updates, extractGrassProps(updates.terrainLayers))
		set(updates)
	},

	applyPresetById: (presetId) => {
		const biome = biomes[presetId]
		if (biome) get().applyPreset(biome)
	},
}))

export default useTerrainStore
