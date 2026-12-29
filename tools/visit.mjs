// Shared by single-build captures and paired runs. Use a separate browser
// context for each copy of the production build.
export async function loadScene(page, port, report) {
	const seen = new Set()
	page.on('console', msg => {
		if (msg.location().url.endsWith('/favicon.ico')) return
		if (msg.type() === 'error') report.errors.push(msg.text())
		if (seen.has(msg.text())) return
		seen.add(msg.text())
		if (msg.type() === 'warning' || msg.type() === 'error') console.warn(msg.text().slice(0, 2048))
	})
	page.on('pageerror', error => { console.error(error); report.errors.push(error.message) })
	await page.goto('http://127.0.0.1:' + port + '/?perf', { waitUntil: 'domcontentloaded' })
	await page.waitForFunction(() => window.__three && window.__terrainStore)
	const gpu = await page.evaluate(degraded => {
		const ctx = window.__three.gl.getContext()
		const debug = ctx.getExtension('WEBGL_debug_renderer_info')
		window.__terrainStore.setState({ performanceDegraded: degraded, setPerformanceDegraded() {} })
		return {
			renderer: debug && ctx.getParameter(debug.UNMASKED_RENDERER_WEBGL),
			timers: !!ctx.getExtension('EXT_disjoint_timer_query_webgl2'),
			msaa: ctx.getContextAttributes().antialias,
		}
	}, report.degraded)
	console.log(gpu)
	if (/swiftshader|llvmpipe/i.test(gpu.renderer) && report.frames) throw new Error('Hardware WebGL required for benchmarking')
	await page.waitForFunction(() => window.__terrainStore.getState().sceneLoaded && window.__three.scene.getObjectByName('TerrainSurface'))
	await page.addStyleTag({ content: '#leva__root, .App > :not(#canvas) { display: none !important }' })
	await page.evaluate(() => {
		window.surveyWait = n => new Promise(resolve => {
			const tick = () => --n <= 0 ? resolve() : requestAnimationFrame(tick)
			requestAnimationFrame(tick)
		})
		return window.surveyWait(90)
	})
	return gpu
}

export async function visit(view) {
	const state = window.__three.get()
	const camera = state.camera
	const store = window.__terrainStore.getState()
	const env = window.__environmentStore.getState()
	if (view.time && view.time !== env.timePreset) env.applyTimePreset(view.time)
	if (view.weather && view.weather !== env.weather) env.setWeather(view.weather)
	const newSeed = view.seed !== undefined && view.seed !== store.worldSeed
	if (newSeed) store.setValue('worldSeed', view.seed)
	if (view.x !== undefined) {
		const go = y => store.requestCameraTeleport({
			x: view.x, z: view.z, y, yaw: view.yaw, pitch: view.pitch, speed: view.agl < 3 ? 1.4 : 150,
		})
		go(view.y ?? 0)
		// Cover the time-based LOD throttle, then the atlas upload queue.
		await new Promise(resolve => setTimeout(resolve, 140))
		await window.surveyWait(72)
		if (view.agl !== undefined) {
			go(0)
			await window.surveyWait(3)
			go(camera.position.y + view.agl - (camera.userData.terrainClearance ?? 3))
		} else if (newSeed) {
			// The previous world's collision floor may have clamped the
			// requested altitude on the first frame after reseeding.
			go(view.y ?? 0)
		}
	} else if (view.scenic) store.requestCameraTeleport('scenic')
	if (view.weather) {
		// High refresh rates can leave a new preset almost unevaluated
		// at capture time. Let the actual light, sky and wetness systems
		// converge in simulated time before the normal frame warmup.
		const loop = state.frameloop
		let t = state.clock.elapsedTime
		state.setFrameloop('never')
		try {
			for (let i = 0; i < 180; i++) {
				await window.surveyWait(1)
				state.advance(t += 0.1)
			}
		} finally {
			state.setFrameloop(loop)
			state.clock.elapsedTime = t
		}
	}
	await window.surveyWait(view.settle ?? 36)
	return {
		name: view.name, position: camera.position.toArray(), rotation: camera.rotation.toArray(),
		memory: { ...state.gl.info.memory },
		degraded: window.__terrainStore.getState().performanceDegraded,
	}
}
