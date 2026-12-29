# Backcountry field notes

The landscape is fictional. Each seed determines the terrain and habitat fields. The places below are observations of one realization, and the coordinates in [the survey](tools/views.json) only drive the test camera. The application discovers its own tour from loaded terrain. The updated noise and erosion functions change the geography of older seeds.

## Places to visit

Distances are approximate straight lines from the seed 0 opening overlook. Negative Z is north.

| Survey name | X, Z in metres | Distance | What to look for |
| --- | --- | --- | --- |
| wall | −896, 640 | 0 km | Wind-shaped forest layered against the summit |
| pond-flight | −1010, 728 | 0.14 km | A small forest pond below the opening ridge |
| path | −350, −68 | 0.89 km | Pine saplings and leaf litter |
| meadow | 506, 6 | 1.54 km | Lupines and warm seed heads in breaks in the turf |
| coast | 842, 74 | 1.83 km | Sheltered conifers on the sea stacks |
| tarn-shore | −852, −3186 | 3.83 km | A snow-covered peak beyond a high lake |
| tarn-low-shore | −2293, −3380 | 4.26 km | A steep rock face reflected in the valley lake |
| saddle | −2000, −4500 | 5.26 km | Branching spurs descending to a chain of lakes |
| shoals | −1833, −11075 | 11.75 km | A chain of headlands and tidal channels from 694 m above the sea |
| draw | −17956, 2097 | 17.12 km | Red hills and scattered sage |

## References and materials

- [Mount Rainier wildflowers](https://www.nps.gov/mora/learn/nature/wildflowers.htm) and [forest zones](https://www.nps.gov/mora/learn/nature/trees.htm) informed the treeline, meadow openings, lupine, bistort, paintbrush and arnica. [Grand Teton plant communities](https://www.nps.gov/grte/learn/nature/plants.htm) informed the transitions to willow and sage.
- [Olympic coastal forests](https://www.nps.gov/olym/learn/nature/coastal-forest.htm) and [Olympic beaches](https://www.nps.gov/thingstodo/olympicbeaches.htm) informed the mix of wind-pruned headlands, bare rock, shingle and driftwood.
- [Jasper glacial landforms](https://parks.canada.ca/pn-np/ab/jasper/nature/environment/ecosys/glaciers) and [Olympic tarns](https://www.nps.gov/articles/tarns.htm) informed the alpine troughs, moraines and variation in water colour. [The White Rim](https://www.nps.gov/cany/learn/nature/whiterim.htm) and [Great Sand Dunes](https://www.nps.gov/grsa/learn/nature/dune-types.htm) informed the dry benches, layered cliffs and sand fields.
- The [surface archive](tools/surfaces/README.md), [forest bake](tools/forest/README.md), [understory atlas](public/assets/understory/CREDITS.md) and [ground scans](public/assets/ground-detail/CREDITS.md) describe sources and preparation. Geometry and textures include [Poly Haven CC0 material](https://polyhaven.com/license), project assets and procedural geometry. The runtime uses the bundled assets. Rebuilding the bakes is optional.

## Scope and limits

The height shader approximates erosion in one pass. A broad trough guides the valley walls while smaller bends steer the channel along the floor. Each finer cut follows the slope of its parent. The sampling grid rotates between scales and each cell gets its own seeded wave phase. The result depends only on world coordinates and terrain settings, so neighbouring roots can be generated in any order. Changing the erosion model moves ridges, waterlines and survey viewpoints for existing seeds.

The [Priority-Flood](https://arxiv.org/abs/1511.04463) search runs on each 2 km root readback. It keeps up to two suitable depressions per root and rejects those crossing the edges or lacking a dry perimeter. Water sits below the estimated spill saddle. Sediment colour is inferred from elevation and relief. There is no time-varying watershed or outlet flow. Inland water fades between 2.78 and 3.64 km from the eye, within the high-resolution root ring. Other visible planes use atmospheric reflections while the selected surface receives the scene mirror.

Rapid flights, context restoration, different seeds and quality settings are part of the survey. Procedural placement can still encounter unusually steep slopes, coarse distant silhouettes or differences during a large teleport. Performance depends on habitat, resolution and hardware.

## Repeating the survey

Run from the repository root with Chrome, a hardware WebGL2 device and the dependencies installed. Build the production app first. The survey starts a local preview and an isolated Chrome session, and closes both on exit. Frame timings use a fixed simulation step and a moving camera. The profiler uses a separate run because WebGL time queries cannot nest.

```sh
node --test tests/*.test.mjs
npm run build
npm run survey -- --only range,saddle,trough,north,pond-flight,tarn-shore,shoals,sound --landforms --out .artifacts/landforms
npm run survey -- --size 1920x1080 --only wall,path,meadow,coast,tarn-shore,draw --out .artifacts/gallery
npm run survey -- --size 1920x1080 --only forest,meadow,coast,tarn-shore --frames 90 --profile --out .artifacts/profile
npm run survey -- --only forest,coast,valley-shore,alpine-shore --recover --check 100 --landforms --out .artifacts/recovery
npm run survey -- --views tools/flights.json --no-images --out .artifacts/flights
```

Add `--degraded` for reduced quality. For comparisons supply `--compare` with a second production build. The runner alternates builds in one browser, pauses the other renderer during measurement, reverses order on the second round and keeps per-round and pooled statistics in report.json.

## Erosion checks

The `--landforms` probe measures the fraction of erosion wave power at one cycle per cell on two uniform slopes. With the new shader it was below 0.03% on both axes, down from about 41% before the change. The probe also runs the basin finder over the 36 roots around the origin. Seed 0 produced 17 lowland and 2 alpine lakes covering about 1.11 km². The earlier shader produced 18 and 2 covering 1.00 km². The grass line separates the two elevation bands.

Rocky shores follow the inland bedrock into the shallows. Increasing depth narrows each outcrop, and fractures cut more deeply into the cliff face than the top. In the 2 km tile off the `shoals` coast, the probe counts dry samples higher than all eight neighbours at 16.4 m spacing. Replacing the repeated slabs reduced that fraction from 7.9% to 1.7%. The probe also checks that the tile still contains open water and substantial relief.

Before the shoreline revision, the erosion changes were compared with `ce47b23` at 1920 × 1080 on an RTX 3090 Ti. The average of the 12 route medians below changed from 1.94 to 1.96 ms GPU and 1.00 to 0.98 ms CPU. GPU p95 averaged 3.16 and 3.12 ms respectively. Both builds used the same routes for two rounds of 140 frames each. Changed terrain also changes the vegetation and water visible on a route.

## Earlier production measurements

These measurements and the verification results below describe the ecology branch at `ce47b23`, before the erosion revision. Use that revision’s shaders and routes to reproduce them.

Chrome 159.0.8154.112 on an RTX 3090 Ti, hardware ANGLE OpenGL, 1920 × 1080, full quality, headless with vsync off. Each pair ran two rounds of 140 measured frames per build per route after warm-up. Speeds span 9 to 160 m/s. Each row below averages the 12 route statistics with equal weight. CPU measures frame submission, including any stalls. GPU measures elapsed time via WebGL timer queries. Timings overlap and should not be added.

The first comparison uses the unmodified starting commit `3835177` and [reference routes](tools/baseline.json) with the same camera heights above ground and speeds in comparable habitats. The second keeps the old renderer but copies the two new heightfield shader files into that checkout and uses identical [camera routes](tools/views.json) for both builds. The latter is a diagnostic control. Terrain refinement and vegetation still differ. The new build is identical in the two runs. GPU clocks and background load vary.

| Route averages | Original | New | Original on new terrain | New, second run |
| --- | ---: | ---: | ---: | ---: |
| GPU median (ms) | 2.51 | 1.60 | 3.02 | 1.72 |
| GPU p95 (ms) | 3.98 | 2.75 | 5.22 | 3.63 |
| CPU median (ms) | 1.17 | 1.02 | 1.73 | 1.28 |
| CPU p95 (ms) | 5.43 | 3.15 | 8.23 | 3.79 |
| Mean draw calls | 49.47 | 42.45 | 77.93 | 42.45 |
| Mean triangles (millions) | 7.96 | 1.34 | 8.92 | 1.34 |

| Median GPU ms | Original | New | Original on new terrain | New, second run |
| --- | ---: | ---: | ---: | ---: |
| forest | 5.60 | 2.40 | 5.94 | 2.83 |
| canopy | 5.42 | 1.97 | 4.42 | 2.14 |
| glade | 6.49 | 3.22 | 5.39 | 2.62 |
| meadow | 1.74 | 1.55 | 3.87 | 1.82 |
| steppe | 2.10 | 1.15 | 1.91 | 1.29 |
| scree | 1.85 | 1.73 | 3.24 | 1.93 |
| summit | 1.13 | 1.32 | 1.76 | 1.41 |
| snow | 1.50 | 1.35 | 1.79 | 1.43 |
| beach | 1.22 | 1.31 | 2.23 | 1.52 |
| sand | 1.00 | 1.09 | 2.01 | 1.24 |
| coast | 1.23 | 1.17 | 2.28 | 1.28 |
| aerial | 0.89 | 0.99 | 1.36 | 1.14 |

The largest savings are in dense stands. Some open views cost more. These are short traversal measurements on one desktop GPU. They exclude asset load and shader compilation time.

To repeat the comparisons, build `3835177` in a separate directory with its locked dependencies. Use that production output as `.artifacts/base`. For `.artifacts/same-map-compatible`, rebuild the same checkout after replacing `shaders/erosion/heightmap.frag.glsl` and `shaders/erosion/climate.glsl` in that directory with this branch’s versions.

```sh
routes=forest,canopy,glade,meadow,steppe,scree,summit,snow,beach,sand,coast,aerial
npm run survey -- --compare .artifacts/base --controls tools/baseline.json --size 1920x1080 --only "$routes" --frames 140 --rounds 2 --no-images --out .artifacts/original
npm run survey -- --compare .artifacts/same-map-compatible --size 1920x1080 --only "$routes" --frames 140 --rounds 2 --no-images --out .artifacts/pair
```

## Verification

- All 68 tests passed. The production shader probe measured zero height difference at the sampled root seams and coincident mountain crests. The maximum CPU and GPU moisture difference across 1,536 samples was 0.000015 or less.
- During development, seven flight routes at each quality level covered 1,097 frames per level without a missed terrain sample. The graphics recovery check restored 94 resident slots after each of two forced context losses with zero measured camera or height drift. All 240 coverage frames across six post-recovery views contained terrain.
- The final checks include shoreline and cliff views from ground level, travel at canopy height and above the snow line, distant seeds and rain. The tests cover a finite set of generated landscapes and camera paths.
