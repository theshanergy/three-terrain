import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { DepthTexture, HalfFloatType, Matrix4, NearestFilter, ShaderMaterial, Vector2, Vector3, WebGLRenderTarget } from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

import { releaseOnLoss, releaseSceneResources } from '../utils/contextRecovery'
import useTerrainStore from '../store/terrainStore'
import { shadowRotation } from '../hooks/useCSMMaterial'
import { getCloudLayer } from '../utils/environment/cloudReconstruction'
import historyFrag from '../shaders/resolve/history.frag.glsl?raw'
import displayFrag from '../shaders/resolve/display.frag.glsl?raw'

// Eight stratified pixel samples, centered over a complete cycle.
const offsets = [[1, -3], [-3, 3], [5, 5], [-5, -5], [-1, 7], [7, -1], [-7, 1], [3, -7]]
const vertexShader = `
	varying vec2 vUv;
	void main() {
		vUv = uv;
		gl_Position = vec4(position.xy, 0.0, 1.0);
	}
`

function createResolve(camera) {
	const image = new WebGLRenderTarget(1, 1, {
		type: HalfFloatType, minFilter: NearestFilter, magFilter: NearestFilter, depthTexture: new DepthTexture(1, 1),
	})
	image.texture.name = 'Landscape radiance'
	const history = [0, 1].map(() => new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false }))
	const dimensions = new Vector2()
	const pixel = new Vector2()
	const last = new Matrix4()
	const previousPosition = new Vector3()
	const previousDirection = new Vector3()
	const direction = new Vector3()
	const temporal = new ShaderMaterial({
		name: 'Reprojection', vertexShader, fragmentShader: historyFrag,
		uniforms: {
			uScene: { value: image.texture }, uDepth: { value: image.depthTexture },
			uPrevious: { value: null }, uWeight: { value: 0 },
			uPixel: { value: pixel }, uClip: { value: new Vector2() }, uReproject: { value: new Matrix4() },
			uCone: { value: new Vector2() },
		},
		depthTest: false, depthWrite: false, toneMapped: false,
	})
	const display = new ShaderMaterial({
		name: 'Display', vertexShader, fragmentShader: displayFrag,
		uniforms: { uResolved: { value: null }, uPixel: { value: pixel }, ...getCloudLayer(camera) },
		depthTest: false, depthWrite: false,
	})
	const quad = new FullScreenQuad(temporal)
	let frame = 0
	let version = -1
	return {
		reset() { frame = 0 },
		render(gl, scene, camera, seed, degraded) {
			gl.getDrawingBufferSize(dimensions)
			const { x: width, y: height } = dimensions
			if (!width || !height) return
			if (image.width !== width || image.height !== height) {
				for (const target of [image, ...history]) target.setSize(width, height)
				frame = 0
			}
			pixel.set(1 / width, 1 / height)
			camera.getWorldDirection(direction)
			if (seed !== version || previousPosition.distanceToSquared(camera.position) > 64 * 64 ||
				previousDirection.dot(direction) < 0.90) frame = 0
			version = seed
			const dest = gl.getRenderTarget()
			const auto = gl.autoClear
			const proj = camera.projectionMatrix
			const x = proj.elements[8], y = proj.elements[9]
			const offset = offsets[frame % offsets.length]
			const current = history[frame & 1]
			try {
				// History is reconstructed at the pixel center. Reproject between
				// the two unjittered grids to avoid re-filtering a stationary image
				// every frame (especially noticeable in distant tree silhouettes).
				const u = temporal.uniforms
				u.uClip.value.set(camera.near, camera.near / camera.far)
				u.uCone.value.set(degraded ? 0 : 2 / (height * proj.elements[5]), (frame % 8) * 0.375)
				u.uReproject.value.copy(last).multiply(camera.matrixWorld).multiply(camera.projectionMatrixInverse)
				last.multiplyMatrices(proj, camera.matrixWorldInverse)

				// Only jitter the main view. Keep culling, mirrors, picking and
				// cascade framing on the original projection.
				proj.elements[8] = x + pixel.x * offset[0] / 8
				proj.elements[9] = y + pixel.y * offset[1] / 8
				camera.projectionMatrixInverse.copy(proj).invert()
				shadowRotation.value = u.uCone.value.y
				gl.setRenderTarget(image)
				gl.render(scene, camera)
				u.uPrevious.value = history[(frame + 1) & 1].texture
				u.uWeight.value = 1 - 1 / Math.min(frame + 1, offsets.length)
				previousPosition.copy(camera.position)
				previousDirection.copy(direction)

				gl.autoClear = false
				gl.setRenderTarget(current)
				quad.material = temporal
				quad.render(gl)
				gl.setRenderTarget(dest)
				display.uniforms.uResolved.value = current.texture
				quad.material = display
				quad.render(gl)
				frame++
			} finally {
				shadowRotation.value = 0
				proj.elements[8] = x
				proj.elements[9] = y
				camera.projectionMatrixInverse.copy(proj).invert()
				gl.setRenderTarget(dest)
				gl.autoClear = auto
			}
		},
		dispose() {
			image.dispose()
			for (const target of history) target.dispose()
			temporal.dispose()
			display.dispose()
			quad.dispose()
		},
	}
}

export default function SceneResolve() {
	const gl = useThree(s => s.gl)
	const camera = useThree(s => s.camera)
	const scene = useThree(s => s.scene)
	const pass = useMemo(() => createResolve(camera), [camera])
	useEffect(() => {
		const detach = releaseOnLoss(gl, () => {
			releaseSceneResources(scene)
			pass.dispose()
		})
		gl.domElement.addEventListener('webglcontextrestored', pass.reset)
		return () => {
			detach()
			gl.domElement.removeEventListener('webglcontextrestored', pass.reset)
			pass.dispose()
		}
	}, [gl, scene, pass])
	useFrame(({ scene, camera }) => {
		const state = useTerrainStore.getState()
		if (gl.getContext().isContextLost()) return
		pass.render(gl, scene, camera, state.worldSeed, state.performanceDegraded)
	}, 1)
	return null
}
