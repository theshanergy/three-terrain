// Renderer and LOD engine constants.
// These control how the world is rendered and tiled — not how the terrain looks.
// No biome preset ever overrides these values.

// GPU compute render target resolution. Shared between useErosionCompute and
// useTerrainMaterial. Both the render target size and the GLSL texelSize
// constant must use this value.
export const BUFFER_SIZE = 1024

// Per-root terrain material blend-map resolution. Every quadtree child within a
// root samples the same cached texture, which keeps layer blending stable
// across LOD transitions without tying terrain shading to the camera-centered
// sliding heightmap.
export const ROOT_BLEND_MAP_SIZE = 128

// Objects on this layer are skipped by secondary render passes (water
// reflection). The main camera enables it; the reflection mirror camera keeps
// the default layer mask. The grass patch lives here — its mirror image is
// invisible after wave distortion at half resolution, but rendering it costs
// 4M triangles plus a per-frame shader program switch between render-target
// and screen color spaces.
export const NO_REFLECTION_LAYER = 1

// LOD / Quadtree defaults — camera-driven infinite terrain tiling.
export const LOD_DEFAULTS = {
	tileResolution: 32,
	minTileSize: 32,
	rootSize: 2048,
	viewRange: 5,
	lodSplitFactor: 2.5,
	lodHysteresis: 1.3,
}
