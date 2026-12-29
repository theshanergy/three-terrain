# Understory atlas

The colour and tangent detail textures are derived from [Poly Haven's CC0 assets](https://polyhaven.com/license).

| Original | Contributors | Part used |
| --- | --- | --- |
| [Fern 02](https://polyhaven.com/a/fern_02) | Rob Tuytel and Rico Cilliers | Four fronds |
| [Shrub 01](https://polyhaven.com/a/shrub_01) | Rico Cilliers | Serrated leaves |
| [Shrub 02](https://polyhaven.com/a/shrub_02) | Rico Cilliers | Narrow leaves |
| [Shrub 04](https://polyhaven.com/a/shrub_04) | Rico Cilliers | Small oval leaves |
| [Flower Ursinia](https://polyhaven.com/a/flower_ursinia) | Jenelle van Heerden and Rico Cilliers | Golden ray florets |

These are visual ingredients for mixed fictional habitats. The arrangements, woody branches, fruit, reeds, dry seed grasses and other flower heads are generated from a fixed seed. The game builds the growth habit and placement separately in world space.

The offline baker requires Node, curl and ImageMagick 7. Run `node tools/understory/bake.mjs` at the project root to rebuild the 32 panels. It caches the original 1K diffuse, opacity and OpenGL normal maps under `.artifacts/flora-src`. Normal builds use the bundled atlases and need no network connection for these assets.
