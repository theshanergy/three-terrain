// Renderer and LOD engine constants.
// These control how the world is rendered and tiled — not how the terrain looks.

// Static tiling detail noise texture resolution (rendered once at startup).
export const DETAIL_TEXTURE_SIZE = 1024

// Unified GPU Root Terrain Atlas configuration.
// All active roots share a single pooled 2048×2048 RGBA32F heightmap atlas and
// a companion 2048×2048 RGBA16F normal and climate atlas (16×16 = 256 root slots).
// Each 128×128 slot reserves a 1-texel apron on all four sides so bilinear
// filtering and central-difference normals are 100% seamless across root edges
// with zero cross-slot bleeding.
export const ROOT_SLOT_SIZE = 128
export const ROOT_APRON_TEXELS = 1
export const ATLAS_GRID_SIZE = 16
export const ATLAS_SIZE = ROOT_SLOT_SIZE * ATLAS_GRID_SIZE // 2048
export const ATLAS_MAX_SLOTS = ATLAS_GRID_SIZE * ATLAS_GRID_SIZE // 256

// Objects on this layer are skipped by secondary render passes (water
// reflection). The main camera enables it; the reflection mirror camera keeps
// the default layer mask.
export const NO_REFLECTION_LAYER = 1

// Wheel speed in metres per second. Low speeds allow a standing viewpoint
// for close inspection, with extra clearance as the viewer accelerates.
export const MIN_SPEED = 1.4
export const DEFAULT_SPEED = 150
export const MAX_SPEED = 10000
// Beyond this distance use the atmospheric reflection only. Keep this within
// the innermost ring so unknown, GPU-only horizon tiles cannot trigger mirrors.
export const MIRROR_RANGE = 3800

// LOD / Quadtree defaults — camera-driven infinite-horizon nested root clipmap.
// - Near-field Detail Tier (tier = DETAIL_TIER_ID): 4×4 grid of 512m roots
//   (16 slots, 4.1m/texel — 4× linear / 16× area sharper than Tier 0) covering
//   a guaranteed 512–1024m radius around the camera for Nyquist-matched geometry.
// - Tiers 0..6 double root size (2048m → 4096m → 8192m → ... → 131072m) in a 6×6
//   grid with a 3×3 inner cutout, guaranteeing at least 1.875×S_k margin on every side
//   and strict 2:1 max ratio across all tier seams.
// At viewRange = 7 tiers: 16 + 36 + 6×27 = 214 roots (fits in 256 atlas slots
// with 42 LRU cache slots), covering at least 245 km in every direction.
export const NESTED_GRID_SIZE = 6
export const NESTED_CUTOUT_SIZE = 3
export const MAX_HORIZON_TIERS = 7

// Near-field high-resolution Detail Tier (overlays Tier 0 around camera)
export const DETAIL_TIER_ID = MAX_HORIZON_TIERS
export const DETAIL_ROOT_SIZE = 512
// Keep the transition within the guaranteed margin of the 4x4 detail grid,
// leaving room for a few frames of travel while new atlas slots stream in.
export const DETAIL_BLEND_START = 292
export const DETAIL_BLEND_END = 470
export const DETAIL_GRID_SIZE = 4 // 4×4 = 16 slots (2048m × 2048m around camera)

// Camera-centered Macro Terrain Self-Shadow map (seamless across root boundaries)
export const MACRO_SHADOW_SIZE = 256
export const MACRO_SHADOW_EXTENT = 16384 // 16 km × 16 km (8 km radius, 64m/texel)
export const MACRO_SHADOW_REBUILD_DIST = 1500

export const LOD_DEFAULTS = {
	tileResolution: 16,
	minTileSize: 32,
	rootSize: 2048,
	viewRange: 7,
	lodSplitFactor: 2.5,
	lodHysteresis: 1.15,
}
