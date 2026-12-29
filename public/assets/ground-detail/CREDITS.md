# Ground scans

The meshes and maps packed in `field.glb` and `minerals.webp` are [Poly Haven CC0 assets](https://polyhaven.com/license).

| Source | Artists |
| --- | --- |
| [Rock Moss Set 02](https://polyhaven.com/a/rock_moss_set_02) | Kless Gyzen |
| [Namaqualand Boulders 01](https://polyhaven.com/a/namaqualand_boulders_01) | Greg Zaal and Jenelle van Heerden |
| [Namaqualand Boulder 03](https://polyhaven.com/a/namaqualand_boulder_03) | Jenelle van Heerden and Dario Barresi |
| [Namaqualand Boulder 05](https://polyhaven.com/a/namaqualand_boulder_05) | Jenelle van Heerden and Dario Barresi |
| [Namaqualand Boulder 06](https://polyhaven.com/a/namaqualand_boulder_06) | Greg Zaal and Jenelle van Heerden |
| [Namaqualand Boulder 04](https://polyhaven.com/a/namaqualand_boulder_04) | Jenelle van Heerden |
| [Dead Tree Trunk](https://polyhaven.com/a/dead_tree_trunk) | Rob Tuytel |
| [Dead Tree Trunk 02](https://polyhaven.com/a/dead_tree_trunk_02) | Jenelle van Heerden and Rico Cilliers |
| [Dead Quiver Trunk](https://polyhaven.com/a/dead_quiver_trunk) | James Ray Cock, Dario Barresi and Rico Cilliers |
| [Dry Branches Medium 01](https://polyhaven.com/a/dry_branches_medium_01) | Rico Cilliers |
| [Rock Surface](https://polyhaven.com/a/rock_surface) | Amal Kumar |

The offline bake simplifies the scans with meshoptimizer, repacks their diffuse, ambient occlusion and tangent normal maps into two WebP atlases and calculates resting poses for crooked branches. A separate tileable map combines Rock Surface's granular normal and high-frequency diffuse detail. The runtime generates every grouping, scale, rotation and finish from the seed and local surface conditions.

To rebuild after installing project dependencies, run `node tools/ground-detail/bake.mjs /tmp/ground-sources` from the project root with ImageMagick 7 (including WebP support) and curl on the path. The optional directory caches the original downloads outside the project.
