// Renderer and LOD engine constants.
// These control how the world is rendered and tiled — not how the terrain looks.
// No biome preset ever overrides these values.

// GPU compute render target resolution. Shared between useErosionCompute and
// useTerrainMaterial. Both the render target size and the GLSL texelSize
// constant must use this value.
export const BUFFER_SIZE = 1024

// LOD / Quadtree defaults — camera-driven infinite terrain tiling.
export const LOD_DEFAULTS = {
	tileResolution: 32,
	minTileSize: 32,
	rootSize: 2048,
	viewRange: 5,
	lodSplitFactor: 2.5,
	lodHysteresis: 1.3,
}
