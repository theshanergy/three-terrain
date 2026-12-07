// Renderer and LOD engine constants.
// These control how the world is rendered and tiled — not how the terrain looks.

// Static tiling detail noise texture resolution (rendered once at startup).
export const DETAIL_TEXTURE_SIZE = 1024
export const BUFFER_SIZE = DETAIL_TEXTURE_SIZE

// Unified GPU Root Terrain Atlas configuration.
// All active roots share a single pooled 2048×2048 RGBA32F heightmap atlas and
// a companion 2048×2048 RGBA16F normal+slope atlas (16×16 = 256 root slots).
// Each 128×128 slot reserves a 1-texel apron on all four sides so bilinear
// filtering and central-difference normals are 100% seamless across root edges
// with zero cross-slot bleeding.
export const ROOT_SLOT_SIZE = 128
export const ROOT_BLEND_MAP_SIZE = ROOT_SLOT_SIZE
export const ROOT_APRON_TEXELS = 1
export const ATLAS_GRID_SIZE = 16
export const ATLAS_SIZE = ROOT_SLOT_SIZE * ATLAS_GRID_SIZE // 2048
export const ATLAS_MAX_SLOTS = ATLAS_GRID_SIZE * ATLAS_GRID_SIZE // 256

// Objects on this layer are skipped by secondary render passes (water
// reflection). The main camera enables it; the reflection mirror camera keeps
// the default layer mask.
export const NO_REFLECTION_LAYER = 1

// LOD / Quadtree defaults — camera-driven infinite-horizon nested root clipmap.
// Each tier doubles root size (2048m → 4096m → 8192m → ... → 131072m) in a 6×6
// grid with a 3×3 inner cutout, guaranteeing at least 2×S_k margin on every side
// and strict 2:1 max ratio across all tier seams.
// At viewRange = 7 tiers: 36 + 6×27 = 198 roots (fits in 256 atlas slots with 58
// LRU cache slots), covering 262–524 km in every direction with only 36 Tier-0
// CPU readbacks.
export const NESTED_GRID_SIZE = 6
export const NESTED_CUTOUT_SIZE = 3
export const MAX_HORIZON_TIERS = 7

export const LOD_DEFAULTS = {
	tileResolution: 32,
	minTileSize: 32,
	rootSize: 2048,
	viewRange: 7,
	lodSplitFactor: 2.5,
	lodHysteresis: 1.3,
}
