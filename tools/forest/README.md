# Woodland assets

The live forest uses the original `pine_trees.glb` and two matching WebP
atlases from commit `3835177`. The shared bounds in that atlas are stored as
per-row half widths in `config/treeImpostorAtlas.json`. The medium pine also
supplies saplings and sheltered groves. The dead pine supplies snags.
The local Draco WASM decoder and wrapper in `public/assets/draco` come from
`three/examples/jsm/libs/draco/gltf` and load the original compressed meshes.

## Optional alternate assets

The offline tools below build the alternate bark and aspen models. These
are not the shipped pine assets. Use a staging directory to preview them.
Only species configured in `config/terrain.js` are baked into the atlas.

## Provenance

* Pine geometry and needle textures come from this project's previous
  `pine_trees.glb`, imported from offroadearth in commit `baf6123`.
  The bake preserves its four trees and three geometry levels, replaces
  the trunk material and repacks the original geometry.
* [Pine Bark](https://polyhaven.com/a/pine_bark) by Dimitrios Savva and
  the leaf textures from [Tree Small 02](https://polyhaven.com/a/tree_small_02)
  by Rico Cilliers are [Poly Haven CC0 assets](https://polyhaven.com/license).
* [Birch Tree Bark, Wood 0027](https://www.texturecan.com/details/221/) by
  TextureCan supplies the pale, papery bark base for aspens. The maps are
  [CC0](https://www.texturecan.com/terms/).
* `aspen.mjs` grows two crown forms from seeded branching skeletons.
  `boughs.mjs` samples individual leaf textures onto branching shoots.
  The clonal groves, open growth and changing conifer density draw on
  Rocky Mountain National Park's [deciduous trees](https://www.nps.gov/romo/learn/nature/deciduous_trees.htm)
  and [conifer communities](https://www.nps.gov/romo/learn/nature/conifers.htm).

## Rebuilding

From a checkout with `npm ci` complete, install the optional offline tools
in this directory and prepare the 1K source maps in a temporary folder.

```sh
npm install --prefix tools/forest --no-save --no-package-lock \
  @gltf-transform/core@4.5.1 @gltf-transform/extensions@4.5.1 sharp@0.35.6 \
  draco3d@1.5.7 meshoptimizer@0.22.0
src=$(mktemp -d)
git show 3835177:public/assets/models/environment/pine_trees.glb > "$src/pine-original.glb"
ph=https://dl.polyhaven.org/file/ph-assets
for map in diff nor_gl; do
  curl -fL "$ph/Models/png/1k/tree_small_02/tree_small_02_leaves_${map}_1k.png" -o "$src/leaves_$map.png"
done
pine="$ph/Textures/jpg/1k/pine_bark"
curl -fL "$pine/pine_bark_diff_1k.jpg" -o "$src/pine_bark_Diffuse.jpg"
curl -fL "$pine/pine_bark_nor_gl_1k.jpg" -o "$src/pine_bark_nor_gl.jpg"
curl -fL https://www.texturecan.com/downloads/wood_0027/wood_0027_1k_RX4LjN.zip -o "$src/bark.zip"
unzip -j "$src/bark.zip" '*wood_0027_color_1k.jpg' '*wood_0027_normal_opengl_1k.png' -d "$src"

node tools/forest/bake.mjs "$src" "$src/preview"
```

The atlas baker reads the compressed mesh
for each configured species, renders eight azimuths at four elevations with
4×4 samples per texel, and records frame transforms and source hashes.
Regenerate all outputs together whenever geometry, materials or the list of
species changes.
