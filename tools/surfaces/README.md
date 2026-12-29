# Terrain surface library

The engine samples two mipmapped KTX2 texture arrays. A layer in
`config/terrain.js` picks a surface by name. The order of
`config/surfaces.json` selects the same slice of each array. Each location
then mixes the dominant deposits according to elevation, slope, moisture,
erosion, forest suitability and local variation. Every biome can use the
same arrays without switching shaders at a tile edge.

The first array stores 1024² sRGB albedo (ETC1S). The second stores 512²
linear data (UASTC). Red and green are the X and Y components of a centered
tangent-space normal. Blue is the relative relief of the scan. Alpha is
roughness. The scans keep their original top-first row order. The shader
flips the bitangent and projects gradients back onto the terrain tangent
plane. Three's Basis decoder ships locally with the build.

## Source scans

All original maps are [Poly Haven CC0 assets](https://polyhaven.com/license).
The game uses the processed arrays in `public/assets/surfaces`.

| Surface | Scan | Contributors |
| --- | --- | --- |
| Duff | [Forest Leaves 04](https://polyhaven.com/a/forest_leaves_04) | Rob Tuytel |
| Granite | [Marble Cliff 05](https://polyhaven.com/a/marble_cliff_05) | Amal Kumar |
| Beach | [Coast Sand 03](https://polyhaven.com/a/coast_sand_03) | Rob Tuytel |
| Sand | [Dense Sand](https://polyhaven.com/a/dense_sand) | Dimitrios Savva |
| Straw | [Withered Grass](https://polyhaven.com/a/withered_grass) | Charlotte Baglioni |
| Turf | [Grass Ground](https://polyhaven.com/a/grass_ground) | Charlotte Baglioni |
| Earth | [Dry Ground Rocks](https://polyhaven.com/a/dry_ground_rocks) | Rob Tuytel |
| Heath | [Aerial Grass Rock](https://polyhaven.com/a/aerial_grass_rock) | Rob Tuytel |
| Snow | [Snow 02](https://polyhaven.com/a/snow_02) | Rob Tuytel |
| Scree | [Gray Rocks](https://polyhaven.com/a/gray_rocks) | Dimitrios Savva |
| Shingle | [River Small Rocks](https://polyhaven.com/a/river_small_rocks) | Rob Tuytel and Rico Cilliers |
| Lichen | [Mossy Rock](https://polyhaven.com/a/mossy_rock) | Rob Tuytel |
| Sandstone | [Rock Face 03](https://polyhaven.com/a/rock_face_03) | Dario Barresi and Rico Cilliers |
| Talus | [Aerial Rocks 04](https://polyhaven.com/a/aerial_rocks_04) | Rob Tuytel |
| Jointed | [Marble Cliff 06](https://polyhaven.com/a/marble_cliff_06) | Amal Kumar |
| Beds | [Cliff Side](https://polyhaven.com/a/cliff_side) | James Ray Cock and Jenelle van Heerden and Dario Barresi |
| Woodland moss | [Forest Leaves 02](https://polyhaven.com/a/forest_leaves_02) | Rob Tuytel |
| Leaf litter | [Forest Leaves 03](https://polyhaven.com/a/forest_leaves_03) | Rob Tuytel and Dimitrios Savva |

## Optional offline bake

Run `node tools/surfaces/bake.mjs` from the project root with curl,
ImageMagick 7 and Basis Universal 1.16.3 available. Set `BASISU` to the
encoder path if needed. Downloads and intermediate maps stay under
`.artifacts/tex`. The regular Vite build uses the checked-in arrays.
