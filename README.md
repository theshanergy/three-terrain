# Three Terrain

A GPU-driven infinite procedural terrain engine built with Three.js, React Three Fiber, and WebGL2. Features hydraulic erosion heightfields, multi-biome climate zones, single-draw instanced quadtree LOD terrain and water, chunked dual-LOD grass, instanced LOD forests, and real-time Cascaded Shadow Maps.

## Architecture Highlights

- **Unified GPU Root Terrain Atlas**: Active quadtree roots (`2048m` chunks) share a single pooled `2048×2048` RGBA32F heightmap atlas and companion `2048×2048` RGBA16F normal+slope atlas (`16×16 = 256` slots). Each `128×128` slot carries a 1-texel apron so bilinear height sampling and central-difference normals are seamless across root boundaries with zero per-root FBO/material churn.
- **Single-Draw GPU-Instanced Quadtree Terrain**: All visible terrain tiles render in **1 instanced draw call** using a shared unit grid displaced directly from the Root Atlas in the vertex shader, with exact GPU edge stitching along coarser-LOD seams and tight per-tile 3D AABB frustum culling (for both the main camera and water reflection pass).
- **Single-Draw GPU-Instanced Water & Smart Reflections**: All visible water tiles render in **1 instanced draw call** with Gerstner waves, per-pixel atlas depth for crisp coastlines, animated shoreline foam, Fresnel sky + planar reflections, sun specular glints, and automatic inland reflection skipping when no water is in view.
- **Chunked Dual-LOD Frustum- & Biome-Culled Grass**: `32m × 32m` world-snapped grass cells split across two instanced LOD rings (4-segment near / 2-segment far, single-sided `DoubleSide` geometry), frustum- and biome-culled on CPU from each root's `8×8` occupancy grid, sampling the unified Root Atlas for exact surface anchoring and driven live by the `grass` layer's blend thresholds.
- **Zero-Recompile Live Material Editing**: Terrain layers, blend thresholds, tints, UV scales, opacities, and water parameters update live uniforms without recompiling shaders or re-downloading textures. Includes branch early-out for inactive layers, dual-scale rotated anti-tiling, slope-aware cliff projection, erosion crevice AO, and sun-inscattered aerial perspective fog.
- **Optimized Instanced Forest Streaming**: Pre-baked GLTF child transforms, alpha-cutout foliage/billboards for accurate leaf-shaped CSM shadows, O(1) root and sub-block empty skipping, inline TRS matrix generation, and shadow-range bucket splitting so distant billboard forests outside CSM range don't pay shadow-pass overhead.

## Controls

- **Click Canvas**: Lock pointer for FPS free-fly mode (`Esc` to release)
- **Right-Click Drag**: Look around freely without locking pointer (keeps cursor available for Controls)
- **WASD / Arrow Keys**: Move
- **Q / E / Space**: Descend / Ascend
- **Shift**: Speed boost
- **Scroll Wheel**: Adjust flight speed
- **H**: Toggle telemetry HUD

## Getting Started

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.

```bash
# Production build
npm run build

# Preview production build
npm run preview
```

## Project Structure

```
├── components/          # 3D scene & UI components (Terrain, Grass, Vegetation, Sky, Sun, Camera, HUD, GUI)
├── config/              # Terrain layer/climate defaults & renderer/atlas constants
├── context/             # Unified TerrainContext provider
├── hooks/               # Root atlas cache, quadtree LOD, terrain/water materials, vegetation & CSM hooks
├── shaders/             # GLSL shaders (erosion compute, instanced terrain, water, grass, atmospheric sky)
├── store/               # Zustand state store
└── utils/               # Math, seeded RNG, quadtree, erosion & vegetation generation utilities
```
