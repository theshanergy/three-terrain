// Separate from timed runs. Readback waits on the GPU, so it must be excluded
// from both the frame benchmark and the draw profiler.
export async function inspectFrames({ frames, speed, motion }) {
	const root = window.__three.get()
	const { gl, camera, scene, clock } = root
	const ctx = gl.getContext()
	const terrain = scene.getObjectByName('TerrainSurface')
	const original = terrain.onAfterRender
	const auto = gl.info.autoReset
	const loop = root.frameloop
	let t = clock.elapsedTime
	const report = { checked: 0, missed: 0, blank: 0 }
	const rgb = new Float32Array(4)
	const srgb = new Uint8Array(4)
	let touched
	// Look down into the lower third of a settled terrain view. Check multiple
	// sites to avoid treating a horizon pixel or silhouette as a missing draw.
	terrain.onAfterRender = (renderer, sc, cam) => {
		if (cam !== camera) return
		touched = true
		report.checked++
		const clear = ctx.getParameter(ctx.COLOR_CLEAR_VALUE)
		const linear = gl.getRenderTarget()?.texture.name === 'Landscape radiance'
		const w = ctx.drawingBufferWidth
		const y = Math.floor(ctx.drawingBufferHeight * 0.15)
		for (const u of [0.42, 0.67, 0.13]) {
			const data = linear ? rgb : srgb
			ctx.readPixels(Math.floor(w * u), y, 1, 1, ctx.RGBA, linear ? ctx.FLOAT : ctx.UNSIGNED_BYTE, data)
			for (let c = 0; c < 3; c++) {
				if (Math.abs(data[c] / (linear ? 1 : 255) - clear[c]) > (linear ? 0.001 : 0.003)) return
			}
		}
		report.blank++
	}
	root.setFrameloop('never')
	gl.info.autoReset = false
	try {
		for (let i = 0; i < Math.max(frames, 1); i++) {
			await window.surveyWait(1)
			gl.info.reset()
			touched = false
			root.advance(t += 1 / 60)
			if (!touched) report.missed++
		}
		report.render = { ...gl.info.render }
		const err = ctx.getError()
		if (err) throw new Error('WebGL error during readback ' + err)
		terrain.onAfterRender = original
		if (motion) {
			const yaw = camera.rotation.y
			const dx = -(speed / 60) * Math.sin(yaw)
			const dz = -(speed / 60) * Math.cos(yaw)
			for (let i = 0; i < 48; i++) {
				await window.surveyWait(1)
				camera.position.x += dx
				camera.position.z += dz
				camera.updateMatrixWorld()
				root.advance(t += 1 / 60)
			}
			report.image = gl.domElement.toDataURL('image/png').split(',')[1]
		}
		return report
	} finally {
		gl.info.autoReset = auto
		terrain.onAfterRender = original
		root.setFrameloop(loop)
		clock.elapsedTime = t
	}
}

// Exercise quality changes and WEBGL_lose_context on this test canvas only.
// Sample one pixel per visible atlas slot before and after a driver reset.
export async function inspectRecovery({ toggle = true } = {}) {
	const { gl, camera, scene } = window.__three.get()
	const { domElement: canvas } = gl
	const store = window.__terrainStore
	const initial = store.getState().performanceDegraded
	const textures = []
	const check = step => {
		const error = gl.getContext().getError()
		if (error) throw new Error('WebGL error ' + error + ' after ' + step)
	}
	const mesh = scene.getObjectByName('TerrainSurface')
	const rt = mesh.material.uniforms.uHeightmapAtlas.value.renderTarget
	const sites = new Map()
	const uv = mesh.geometry.attributes.aAtlasRect
	for (let i = 0; i < mesh.geometry.instanceCount; i++) {
		const x = Math.floor(rt.width * uv.getX(i))
		const y = Math.floor(rt.height * uv.getY(i))
		sites.set(Math.floor(y / 128) * 16 + Math.floor(x / 128), [x, y])
	}
	const read = () => {
		const pixel = new Float32Array(4)
		return Array.from(sites.values(), ([x, y]) => {
			gl.readRenderTargetPixels(rt, x, y, 1, 1, pixel)
			return pixel[0]
		})
	}
	const pre = read()
	if (sites.size < 4 || !pre.some(h => h > 0.1)) throw new Error('Atlas not resident before reset')
	const here = camera.position.clone()
	let maxHeightError = 0
	let moved = 0
	const resets = 2
	for (let i = 0; i < resets; ++i) {
		const extension = gl.getContext().getExtension('WEBGL_lose_context')
		if (!extension) throw new Error('WebGL context reset not available')
		await new Promise((resolve, reject) => {
			const limit = setTimeout(() => { reject(new Error('Timed out restoring WebGL')) }, 10000)
			canvas.addEventListener('webglcontextrestored', () => { clearTimeout(limit); resolve() }, { once: true })
			canvas.addEventListener('webglcontextlost', () => setTimeout(() => extension.restoreContext(), 150), { once: true })
			extension.loseContext()
		})
		await window.surveyWait(75)
		const scale = store.getState().terrainHeightScale
		maxHeightError = Math.max(maxHeightError, ...read().map((v, j) => Math.abs(v - pre[j]) * scale))
		moved = Math.max(moved, camera.position.distanceTo(here))
		check('context restore ' + (i + 1))
	}
	if (!(maxHeightError < 0.01) || !(moved < 0.05)) throw new Error('Changed after restoration ' + JSON.stringify({ maxHeightError, moved }))

	// Resizing or unloading restored resources exercises old dispose callbacks.
	// A successful atlas readback alone cannot detect stale buffer handles.
	if (toggle) {
		for (let i = 0; i < 3; ++i) {
			for (const performanceDegraded of [!initial, initial]) {
				store.setState({ performanceDegraded })
				await window.surveyWait(45)
				if (Boolean(store.getState().csm) === performanceDegraded) throw new Error('Shadow settings did not apply')
				textures.push(gl.info.memory.textures)
				check('quality change')
			}
		}
		if (textures[5] > textures[3]) throw new Error('Texture leak across repeated quality changes ' + textures.join(', '))
	}
	return { textures, slots: sites.size, maxHeightError, moved, resets }
}

// Sample three columns of downward rays immediately after the opaque
// terrain draw. This catches even one-frame holes during clipmap hand-offs,
// including gaps concealed by the clouds in the finished image.
export async function flyover({ speed = 175, frames = 150, turn = 0, look = 0 }) {
	const root = window.__three.get()
	const { gl, camera, scene, clock } = root
	const terrain = scene.getObjectByName('TerrainSurface')
	const ctx = gl.getContext()
	const original = terrain.onAfterRender
	const loop = root.frameloop
	const report = { frames, missed: 0, uncovered: 0, longest: 0, rays: 0 }
	let t = clock.elapsedTime
	let drawn = false
	const w = ctx.drawingBufferWidth
	const pixels = new Float32Array(ctx.drawingBufferHeight * 4)
	const yaw = camera.rotation.y
	const pitch = camera.rotation.x
	root.setFrameloop('never')
	try {
		terrain.onAfterRender = (renderer, sc, cam) => {
			if (cam !== camera) return
			const clear = ctx.getParameter(ctx.COLOR_CLEAR_VALUE)
			// Three may leave a pack buffer bound between an async root
			// readback and its fence. Preserve the renderer's binding.
			const pack = ctx.getParameter(ctx.PIXEL_PACK_BUFFER_BINDING)
			if (pack) ctx.bindBuffer(ctx.PIXEL_PACK_BUFFER, null)
			const tangent = Math.tan(-camera.rotation.x - 0.075) / Math.tan(camera.fov * Math.PI / 360)
			const height = Math.floor(ctx.drawingBufferHeight * Math.min(1, 0.5 + 0.5 * tangent))
			for (const col of [0.2, 0.5, 0.8]) {
				ctx.readPixels(Math.floor(w * col), 0, 1, height, ctx.RGBA, ctx.FLOAT, pixels)
				let run = 0
				for (let row = 0; row < height; ++row) {
					const k = row * 4
					const error = Math.abs(pixels[k] - clear[0]) + Math.abs(pixels[k + 1] - clear[1]) + Math.abs(pixels[k + 2] - clear[2])
					run = error < 0.0015 ? run + 1 : 0
					if (run > 0) report.uncovered++
					report.longest = Math.max(run, report.longest)
					report.rays++
				}
			}
			if (pack) ctx.bindBuffer(ctx.PIXEL_PACK_BUFFER, pack)
			drawn = true
		}
		for (let i = 0; i < frames; ++i) {
			await window.surveyWait(1)
			const sweep = 0.5 - 0.5 * Math.cos(i / 120 * 2 * Math.PI)
			camera.rotation.y = yaw + turn * sweep
			camera.rotation.x = pitch + look * sweep
			camera.position.x -= speed / 60 * Math.sin(camera.rotation.y)
			camera.position.z -= speed / 60 * Math.cos(camera.rotation.y)
			camera.updateMatrixWorld()
			drawn = false
			root.advance(t += 1 / 60)
			if (!drawn) report.missed++
		}
		const err = ctx.getError()
		if (err) throw new Error('Flight readback failed ' + err)
		return report
	} finally {
		terrain.onAfterRender = original
		root.setFrameloop(loop)
		clock.elapsedTime = t
	}
}
