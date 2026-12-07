import { useMemo } from 'react'
import { Box3, Matrix4, MeshDepthMaterial, RGBADepthPacking, Vector3 } from 'three'
import { useGLTF } from '@react-three/drei'

import useTerrainStore from '../store/terrainStore'
import { getModelVegetation } from '../utils/terrain/layerUtils'
import { getMeadowNoiseTexture } from '../utils/grass/meadowNoiseTexture'
import { AP_UNIFORMS } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { applyTreeWind } from '../utils/environment/windField'
import impostorAtlas from '../config/treeImpostorAtlas.json'

const selectTerrainLayers = (state) => state.terrainLayers

// Direct port of offroadearth foliage tuning (treeMaterial.ts & treeMeshAssets.ts):
// - Grazing-angle Fresnel F90 taming prevents dense pine crowns from glowing pale at rims.
// - Near LOD0 uses ORE's 2-pass soft foliage (solid cutout core 0.50 + depth-reading alpha fringe 0.05)
//   so needles look soft and feathery up close.
// - Distant mesh LODs (LOD1/LOD2) use a single 0.24 cutout pass matching the impostor atlas threshold
//   so canopy mass stays continuous across every LOD transition.
const FOLIAGE_SPECULAR_F90 = 0.1
const FOLIAGE_SOLID_ALPHA = 0.5
const FOLIAGE_DISTANT_SOLID_ALPHA = 0.24
const FOLIAGE_FRINGE_ALPHA = 0.05

/**
 * Patch a 3D tree MeshPhysicalMaterial/MeshStandardMaterial with:
 * - ORE grazing Fresnel F90 taming on foliage
 * - ORE altitude-aware drifting cloud shadows (synced with terrain & impostors)
 * Note: Aerial perspective is handled automatically by installAerialPerspective()
 * patching Three.js's built-in #include <fog_fragment> — never override fog_fragment here!
 */
function enhanceTreeMaterial(material, isFoliage) {
	const prevCompile = material.onBeforeCompile
	material.onBeforeCompile = function (shader, renderer) {
		prevCompile?.call(this, shader, renderer)
		Object.assign(shader.uniforms, AP_UNIFORMS)
		shader.uniforms.uMeadowNoise = { value: getMeadowNoiseTexture() }

		if (shader.fragmentShader.includes('// tree-ore-shading')) return

		if (isFoliage) {
			shader.fragmentShader = shader.fragmentShader.replace(
				'#include <lights_physical_fragment>',
				`#include <lights_physical_fragment>
// tree-foliage-specular
material.specularF90 = ${FOLIAGE_SPECULAR_F90.toFixed(2)};`,
			)
		}

		// Inject ORE cloud shadows right after fog_pars_fragment (where installAerialPerspective
		// defines uApSunDir & vFogWorldPos, and UniformsLib.fog binds uApCloudShadow/uWindFrame/uApWaterLevel).
		// Attenuate direct sun/moon lighting right before lights_fragment_end so it composes cleanly with CSM.
		shader.fragmentShader = shader.fragmentShader
			.replace(
				'#include <fog_pars_fragment>',
				`#include <fog_pars_fragment>
// tree-ore-shading
uniform sampler2D uMeadowNoise;
${CLOUD_SHADOW_GLSL}`,
			)
			.replace(
				'#include <lights_fragment_end>',
				`#ifdef FOG_EXP2
{
	float treeCloudVis = cloudShadow( vFogWorldPos, uApSunDir, uMeadowNoise );
	reflectedLight.directDiffuse *= treeCloudVis;
	reflectedLight.directSpecular *= treeCloudVis;
}
#endif
#include <lights_fragment_end>`,
			)
	}
	const prevKey = material.customProgramCacheKey?.bind(material)
	material.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|treeore:${isFoliage ? 1 : 0}`
	material.needsUpdate = true
}

/**
 * useVegetation Hook
 *
 * Loads and caches cleaned 3-LOD tree models from pine_trees.glb and binds each
 * species to its multi-angle baked impostor row in treeImpostorAtlas.json.
 * Matches offroadearth's exact tree shader stack:
 * - Automatic ORE analytic aerial perspective via installAerialPerspective()
 * - Live ORE drifting cloud shadows
 * - Unified ORE trunk/bough squall wind sway (core, soft fringe, and shadow depth pass)
 * - 2-pass soft foliage fringe on near LOD0 + 0.24 mass-preserving cutout on LOD1/LOD2
 */
const useVegetation = () => {
	const terrainLayers = useTerrainStore(selectTerrainLayers)

	const vegConfigKey = useMemo(() => {
		const types = getModelVegetation(terrainLayers)
		return JSON.stringify(types)
	}, [terrainLayers])

	const vegetationTypes = useMemo(() => JSON.parse(vegConfigKey), [vegConfigKey])

	const uniqueModels = useMemo(() => {
		const models = new Set()
		vegetationTypes.forEach((type) => {
			if (type.model && typeof type.model === 'string') {
				models.add(type.model)
			}
		})
		return Array.from(models)
	}, [vegetationTypes])

	const gltfs = useGLTF(uniqueModels)

	return useMemo(() => {
		if (uniqueModels.length > 0 && gltfs.some((gltf) => !gltf || !gltf.scene)) return null

		const modelMap = new Map()
		uniqueModels.forEach((modelPath, index) => {
			modelMap.set(modelPath, gltfs[index])
		})

		return vegetationTypes
			.map((type) => {
				const lods = {}
				const gltf = modelMap.get(type.model)
				if (!gltf) {
					console.warn(`[useVegetation] Could not load model for ${type.name}`)
					return null
				}

				gltf.scene.updateMatrixWorld(true)

				const lodLevels = ['lod0', 'lod1', 'lod2']
				let lastValidMeshName = null

				lodLevels.forEach((lodKey, lodIndex) => {
					const meshName = type.meshes?.[lodKey]
					const actualMeshName = meshName || lastValidMeshName
					if (!actualMeshName) return

					const vegetation = gltf.scene.getObjectByName(actualMeshName)
					if (!vegetation) {
						console.warn(`[useVegetation] Could not find ${actualMeshName} in model for ${type.name}`)
						return
					}

					const near = lodIndex === 0
					const nodeInv = vegetation.matrixWorld.clone().invert()
					const parts = []
					const treeBounds = new Box3()
					const partBounds = new Box3()

					vegetation.traverse((child) => {
						if (!child.isMesh || child.name.startsWith('UCX_')) return
						if (!child.geometry.boundingBox) child.geometry.computeBoundingBox()
						const transform =
							child === vegetation ? vegetation.matrix.clone() : nodeInv.clone().multiply(child.matrixWorld)
						treeBounds.union(partBounds.copy(child.geometry.boundingBox).applyMatrix4(transform))
						parts.push({ geometry: child.geometry, material: child.material, transform })
					})

					const meshes = parts.map(({ geometry, material: srcMat, transform }) => {
						const inverse = transform.clone().invert()
						const windRoot = new Vector3().applyMatrix4(inverse)
						const min = new Vector3(0, treeBounds.min.y, 0).applyMatrix4(inverse)
						const max = new Vector3(0, treeBounds.max.y, 0).applyMatrix4(inverse)
						const windBounds = [min.y, max.y]

						const isFoliage = Boolean(srcMat.transparent)
						const mat = srcMat.clone()
						let fringeMaterial = null
						let alphaCutoff = 0

						if (isFoliage) {
							alphaCutoff = near ? FOLIAGE_SOLID_ALPHA : FOLIAGE_DISTANT_SOLID_ALPHA
							mat.transparent = false
							mat.depthWrite = true
							mat.alphaTest = alphaCutoff
							if (near) {
								fringeMaterial = srcMat.clone()
								fringeMaterial.depthWrite = false
								fringeMaterial.alphaTest = FOLIAGE_FRINGE_ALPHA
								fringeMaterial.forceSinglePass = true
							}
						}

						for (const m of fringeMaterial ? [mat, fringeMaterial] : [mat]) {
							enhanceTreeMaterial(m, isFoliage)
							applyTreeWind(m, windRoot, windBounds)
						}

						const depthMaterial = new MeshDepthMaterial({
							depthPacking: RGBADepthPacking,
							map: isFoliage ? srcMat.map : null,
							alphaTest: isFoliage ? alphaCutoff : 0,
							side: srcMat.side,
						})
						applyTreeWind(depthMaterial, windRoot, windBounds)

						return {
							geometry,
							material: mat,
							fringeMaterial,
							depthMaterial,
							transform: transform.elements,
						}
					})

					if (meshes.length > 0) {
						lods[lodIndex] = meshes
						if (meshName) lastValidMeshName = meshName
					}
				})

				const lodKeys = Object.keys(lods).map(Number)
				const maxAvailableLod = lodKeys.length > 0 ? Math.max(...lodKeys) : -1
				const impostorTypeIndex = type.impostor ? impostorAtlas.types.findIndex((t) => t.name === type.name) : -1

				return {
					name: type.name,
					definition: type,
					lods,
					maxAvailableLod,
					impostorTypeIndex,
				}
			})
			.filter(Boolean)
	}, [gltfs, vegetationTypes, uniqueModels])
}

export default useVegetation
