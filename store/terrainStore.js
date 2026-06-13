import { create } from 'zustand'
import { TERRAIN_DEFAULTS } from '../config/terrain'
import { LOD_DEFAULTS } from '../config/renderer'
import { getGrassVegetation } from '../utils/terrain/layerUtils'
import { normalizeDirection } from '../utils/math'

// Extract grass vegetation props from terrainLayers into flat store values.
// This avoids mutating terrainLayers (which would recompile shaders) when
// the user tweaks grass color or wind in the GUI.
function extractGrassProps(layers) {
	const gv = getGrassVegetation(layers)
	return {
		grassColor: gv?.color,
		grassWindIntensity: gv?.windIntensity,
		grassEnabled: gv !== null,
	}
}

const defaults = { ...TERRAIN_DEFAULTS, ...LOD_DEFAULTS }

const useTerrainStore = create((set) => ({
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
}))

export default useTerrainStore
