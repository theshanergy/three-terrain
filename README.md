# Three Terrain

Explore a seeded backcountry world in Three.js, React Three Fiber and WebGL2. Terrain, water, weather and vegetation share the same elevation and climate fields. The reference world starts near forest, coastal stacks, alpine meadows and glacial lakes. Changing the seed creates new landforms and habitats.

## Exploring

Open **World → Find Scenic Vista** to move through the current region. The tour looks for ridgelines, forest openings, wildflowers and views across water. Changing regions, the seed or terrain settings starts a new search. Scroll down to walking speed for a 1.72 m eye height. The minimum speed is 1.4 m/s.

See the [backcountry field notes](BACKCOUNTRY.md) for locations, sources, performance measurements and test commands.

## Rendering

- Nested 2 km terrain roots and 512 m detail windows share a pool of 256 GPU atlas slots. The terrain grid stitches adjacent levels, blends between fine and coarse surfaces, and draws near slopes first. The same bed supplies the main view and reflection.
- The terrain material selects the three strongest local deposits from 18 scanned surfaces. It projects grain across cliffs, varies strata with geology, and uses moisture, erosion, snow and canopy cover to distribute the surface layers.
- A flood search finds enclosed basins. All water surfaces share one instanced draw. A single planar mirror follows the closest visible water with hysteresis. Wave response depends on wind, depth and shelter.
- Seeded tree stands retain their species and dimensions across detail levels. Near meshes transition to view-dependent crowns. Grass, reeds, wildflowers, fallen wood and stones use smaller patches anchored to terrain triangles.
- Filtered cascaded shadows, atmospheric scattering, cloud cover and precipitation respond to environmental controls. A temporal resolve combines jittered linear HDR frames and contact shading before tone mapping.

## Controls

| Input | Action |
| --- | --- |
| Click canvas / Esc | Lock / release pointer |
| Right-drag | Look without pointer lock |
| WASD or arrows | Move |
| Q / E or Space | Descend / ascend |
| Shift | Speed boost |
| Scroll wheel | Adjust travel speed |
| H | Toggle telemetry |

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
