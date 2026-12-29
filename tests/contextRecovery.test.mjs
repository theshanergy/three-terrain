import test from 'node:test'
import assert from 'node:assert/strict'
import {
	BufferAttribute, BufferGeometry, DataTexture, DirectionalLight, InstancedMesh,
	Mesh, MeshDepthMaterial, Scene, ShaderMaterial, WebGLRenderTarget,
} from 'three'

import { disposeWithContext, releaseOnLoss, releaseSceneResources } from '../utils/contextRecovery.js'

test('loss releases shared scene resources once and retains the CPU data for the next upload', () => {
	const scene = new Scene()
	const geometry = new BufferGeometry()
	const data = new Float32Array([1, 2, 3])
	geometry.setAttribute('position', new BufferAttribute(data, 3))
	const texture = new DataTexture(new Uint8Array(4), 1, 1)
	const material = new ShaderMaterial({ uniforms: { maps: { value: [texture] } } })
	const mesh = new InstancedMesh(geometry, material, 3)
	mesh.customDepthMaterial = new MeshDepthMaterial({ map: texture })
	mesh.visible = false
	const light = new DirectionalLight()
	light.shadow.map = new WebGLRenderTarget(1, 1)
	scene.add(mesh, new Mesh(geometry, [material]), light)
	const instances = mesh.instanceMatrix.array

	const resources = [geometry, texture, material, mesh, mesh.customDepthMaterial, light.shadow.map]
	const calls = resources.map(() => 0)
	for (let i = 0; i < resources.length; ++i) resources[i].addEventListener('dispose', () => calls[i]++)
	const gl = { domElement: new EventTarget() }
	const detach = releaseOnLoss(gl, () => releaseSceneResources(scene))
	for (let reset = 1; reset <= 2; reset++) {
		gl.domElement.dispatchEvent(new Event('webglcontextlost'))
		assert.deepEqual(calls, resources.map(() => reset))
		assert.equal(mesh.parent, scene)
		assert.equal(geometry.attributes.position.array, data)
		assert.equal(mesh.instanceMatrix.array, instances)
		assert.equal(mesh.count, 3)
	}
	detach()
	gl.domElement.dispatchEvent(new Event('webglcontextlost'))
	assert.deepEqual(calls, resources.map(() => 2))
})

test('a detached pass releases its GPU allocation on loss and removes the callback on unmount', () => {
	const gl = { domElement: new EventTarget() }
	const target = new WebGLRenderTarget(2, 2)
	const image = target.texture
	let calls = 0
	target.addEventListener('dispose', () => calls++)
	const unmount = disposeWithContext(gl, target)
	gl.domElement.dispatchEvent(new Event('webglcontextlost'))
	assert.equal(calls, 1)
	assert.equal(target.texture, image)
	unmount()
	gl.domElement.dispatchEvent(new Event('webglcontextlost'))
	assert.equal(calls, 2)
})
