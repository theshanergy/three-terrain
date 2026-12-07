import { create } from 'zustand'
import { TERRAIN_DEFAULTS } from '../config/terrain'
import { LOD_DEFAULTS } from '../config/renderer'
import { getGrassVegetation } from '../utils/terrain/layerUtils'

const gv = getGrassVegetation(TERRAIN_DEFAULTS.terrainLayers)

const useTerrainStore = create((set) => ({
	...TERRAIN_DEFAULTS,
	...LOD_DEFAULTS,
	grassColor: gv?.color,
	grassEnabled: gv !== null,

	setValue: (key, value) => set({ [key]: value }),

	// Scene state
	sceneLoaded: false,
	setSceneLoaded: (v) => set({ sceneLoaded: v }),
	performanceDegraded: false,
	setPerformanceDegraded: (v) => set({ performanceDegraded: v }),

	// One-shot camera teleport request (used by GUI "Find Scenic Vista")
	cameraTeleport: null,
	requestCameraTeleport: (target) => set({ cameraTeleport: target }),
	clearCameraTeleport: () => set({ cameraTeleport: null }),

	// Cascaded Shadow Maps — set by Sun component, consumed by useCSMMaterial hook.
	csm: null,
	setCSM: (v) => set({ csm: v }),

	// On-demand shadow invalidation counter
	shadowVersion: 0,
	invalidateShadows: () => set((state) => ({ shadowVersion: state.shadowVersion + 1 })),
}))

export default useTerrainStore
