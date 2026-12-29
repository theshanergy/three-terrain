import { useEffect, useMemo } from 'react'
import { Box3, MeshDepthMaterial, Vector3 } from 'three'
import { useGLTF } from '@react-three/drei'

import useTerrainStore from '../store/terrainStore'
import { getModelVegetation } from '../utils/terrain/layerUtils'
import { AP_UNIFORMS } from '../utils/environment/aerialPerspective'
import { CLOUD_SHADOW_GLSL } from '../utils/environment/cloudShadowGlsl'
import { applyTreeWind, windFrameUniform, windUniforms } from '../utils/environment/windField'
import { CROWN_WIND } from '../utils/forest/crown'
import impostorAtlas from '../config/treeImpostorAtlas.json'
import illumination from '../shaders/vegetation/illumination.glsl?raw'

function applyCrownWind(material, root, bounds) {
	material.onBeforeCompile = shader => {
		Object.assign(shader.uniforms, windUniforms, {
			uWindFrame: windFrameUniform,
			uRoot: { value: root },
			uSpan: { value: [bounds[0], bounds[1] - bounds[0]] },
		})
		shader.vertexShader = shader.vertexShader
			.replace('#include <common>', `#include <common>
${CROWN_WIND}
uniform vec3 uRoot;
uniform vec2 uSpan;`)
			.replace('#include <begin_vertex>', `#include <begin_vertex>
mat3 basis = mat3(instanceMatrix);
vec3 origin = (instanceMatrix * vec4(uRoot, 1.0)).xyz;
float h = clamp((position.y - uSpan.x) / uSpan.y, 0.0, 1.0);
vec2 sway = crownSway(origin.xz, length(basis[1]) * uSpan.y, h);
transformed += transpose(basis) * vec3(sway.x, 0.0, sway.y) / max(dot(basis[0], basis[0]), 1e-6);`)
	}
	material.customProgramCacheKey = () => 'crownWind'
}

function enhanceTreeMaterial(material, foliage, lighting) {
	const windCompile = material.onBeforeCompile
	const windKey = material.customProgramCacheKey()
	material.defines = { ...material.defines, USE_MACRO_SHADOW: !!lighting.uMacroShadow }
	material.onBeforeCompile = function (shader, renderer) {
		windCompile.call(this, shader, renderer)
		Object.assign(shader.uniforms, AP_UNIFORMS, lighting)
		if (foliage) {
			shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_fragment>',
				`#include <lights_physical_fragment>
material.specularF90 = 0.10;`)
		}

		shader.fragmentShader = shader.fragmentShader
			.replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>
${CLOUD_SHADOW_GLSL}
${illumination}`)
			.replace('#include <lights_fragment_end>', `
#ifdef FOG_EXP2
	float visibility = treeVisibility(vFogWorldPos, uApSunDir);
	reflectedLight.directDiffuse *= visibility;
	reflectedLight.directSpecular *= visibility;
#endif
#include <lights_fragment_end>`)
	}
	material.customProgramCacheKey = () => `${windKey}|canopy:${foliage}`
}

function buildLod(node, lod, lighting) {
	const nodeInv = node.matrixWorld.clone().invert()
	const parts = []
	const bounds = new Box3()
	node.traverse(child => {
		if (!child.isMesh || child.name.startsWith('UCX_')) return
		if (!child.geometry.boundingBox) child.geometry.computeBoundingBox()
		const transform = child === node ? node.matrix.clone() : nodeInv.clone().multiply(child.matrixWorld)
		bounds.union(child.geometry.boundingBox.clone().applyMatrix4(transform))
		parts.push({ geometry: child.geometry, source: child.material, transform })
	})

	return parts.flatMap(({ geometry, source, transform }) => {
		const inverse = transform.clone().invert()
		const root = new Vector3().applyMatrix4(inverse)
		const span = [bounds.min.y, bounds.max.y].map(y => new Vector3(0, y, 0).applyMatrix4(inverse).y)
		const foliage = Boolean(source.transparent || source.alphaTest > 0)
		const material = source.clone()
		const applyWind = lod === 0 ? applyTreeWind : applyCrownWind
		if (foliage) {
			material.transparent = false
			material.depthWrite = true
			material.alphaTest = lod === 0 ? 0.5 : 0.24
		}
		applyWind(material, root, span)
		enhanceTreeMaterial(material, foliage, lighting)

		const depthMaterial = lod === 0 ? new MeshDepthMaterial({
			map: foliage ? source.map : null,
			alphaTest: material.alphaTest,
			side: source.side,
		}) : null
		if (depthMaterial) applyWind(depthMaterial, root, span)
		const core = { geometry, material, depthMaterial, transform }
		if (!foliage || lod !== 0) return [core]

		// A translucent edge pass softens close needles without casting another shadow.
		const fringe = source.clone()
		fringe.transparent = true
		fringe.depthWrite = false
		fringe.alphaTest = 0.05
		fringe.forceSinglePass = true
		applyWind(fringe, root, span)
		enhanceTreeMaterial(fringe, true, lighting)
		return [core, { geometry, material: fringe, transform, fringe: true }]
	})
}

export default function useVegetation(lighting) {
	const terrainLayers = useTerrainStore(state => state.terrainLayers)
	const config = useMemo(() => JSON.stringify(getModelVegetation(terrainLayers)), [terrainLayers])
	const definitions = useMemo(() => JSON.parse(config), [config])
	const paths = useMemo(() => [...new Set(definitions.map(type => type.model))], [definitions])
	const gltfs = useGLTF(paths, '/assets/draco/')
	const models = useMemo(() => {
		const result = []
		let unbaked = impostorAtlas.types.length
		for (const definition of definitions) {
			const scene = gltfs[paths.indexOf(definition.model)].scene
			scene.updateMatrixWorld(true)
			const index = definition.impostor ? impostorAtlas.types.findIndex(t => t.name === definition.name) : -1
			const row = index >= 0 ? index : unbaked++
			const lods = []
			let last
			for (let lod = 0; lod <= Math.min(2, definition.maxLod ?? 2); ++lod) {
				const name = definition.meshes?.['lod' + lod] ?? last
				const node = name && scene.getObjectByName(name)
				if (!node) break
				lods.push(buildLod(node, lod, lighting))
				last = name
			}
			if (lods.length) result.push({ row, definition, lods })
		}
		return result
	}, [gltfs, definitions, paths, lighting])

	useEffect(() => () => {
		for (const model of models) {
			if (!model) continue
			for (const parts of model.lods) {
				for (const { material, depthMaterial } of parts) {
					material.dispose()
					depthMaterial?.dispose()
				}
			}
		}
	}, [models])
	return models
}
