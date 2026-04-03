// Utilities for reading terrain layer config at runtime.
// Handles the bridge between CPU code (vegetation, store) and the data
// encoded in terrainLayers / GPU heightmap channels.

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
