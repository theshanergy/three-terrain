import { create } from 'zustand'
import { TERRAIN_DEFAULTS, getGrassVegetation } from '../config/terrain'
import { biomes } from '../config/biomes'

export const normalizeDirection = (arr) => {
	const len = Math.sqrt(arr[0] * arr[0] + arr[1] * arr[1] + arr[2] * arr[2])
	return len > 0 ? [arr[0] / len, arr[1] / len, arr[2] / len] : [0, 1, 0]
}

export function getBiomePresetList() {
	return Object.entries(biomes).map(([id, b]) => ({ id, name: b.name }))
}

// Extract grass vegetation props from terrainLayers into flat store values.
// This avoids mutating terrainLayers (which would recompile shaders) when
// the user tweaks grass color or wind in the GUI.
function extractGrassProps(layers) {
	const gv = getGrassVegetation(layers)
	return {
		grassColor: gv?.color ?? [0.39, 0.54, 0.23],
		grassWindIntensity: gv?.windIntensity ?? 1.5,
		grassEnabled: gv !== null,
	}
}

// Strip non-state keys (name, description) from merged biome defaults
const { name: _, description: __, ...defaults } = { ...TERRAIN_DEFAULTS, ...biomes.mountain }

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

	// LOD / Quadtree
	tileResolution: 32,
	minTileSize: 32,
	rootSize: 2048,
	viewRange: 5,
	lodSplitFactor: 2.5,
	lodHysteresis: 1.3,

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
