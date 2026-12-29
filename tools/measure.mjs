// Executes inside the page. Step the *whole* Fiber frame, including off-screen
// passes and streaming, once per real rAF at a fixed simulated 60 Hz.
export async function measure({ frames, speed, profile }) {
	const root = window.__three.get()
	const { gl, camera } = root
	const ctx = gl.getContext()
	const ext = ctx.getExtension('EXT_disjoint_timer_query_webgl2')
	const pending = []
	const gpu = [], cpu = [], wall = [], triangles = [], draws = []
	const passes = {}
	let frameIndex
	const draw = gl.renderBufferDirect
	const shadows = window.__terrainStore.getState().csm?.lights.map(light => light.shadow.camera) ?? []
	const enqueue = (query, pass) => pending.push({ query, pass, frameIndex })
	// Time each draw in a separate profiling run. Queries cannot be nested.
	function profileDraw(cam, scene, geometry, material, object, group) {
		const cascade = shadows.indexOf(cam)
		const stage = cascade >= 0 ? 'shadow' + cascade : cam === camera ? 'main' : cam.isPerspectiveCamera ? 'mirror' : 'offscreen'
		const parent = object.parent?.name
		const label = parent === 'Vegetation' ? (object.isInstancedMesh ? 'trees' : 'impostors')
			: parent === 'Grass' ? parent : object.name || parent || material.name || object.type
		const key = stage + '/' + label
		const pass = passes[key] ??= { draws: 0, triangles: 0, timings: new Array(frames) }
		const before = gl.info.render.triangles
		const q = ext && ctx.createQuery()
		if (q) ctx.beginQuery(ext.TIME_ELAPSED_EXT, q)
		try {
			draw.call(gl, cam, scene, geometry, material, object, group)
		} finally {
			if (q) {
				ctx.endQuery(ext.TIME_ELAPSED_EXT)
				enqueue(q, pass)
			}
		}
		pass.triangles += gl.info.render.triangles - before
		pass.draws++
	}
	const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
	const poll = () => {
		if (!ext) return
		if (ctx.getParameter(ext.GPU_DISJOINT_EXT)) {
			for (const q of pending) ctx.deleteQuery(q.query)
			pending.length = 0
			return
		}
		let n = 0
		while (n < pending.length && ctx.getQueryParameter(pending[n].query, ctx.QUERY_RESULT_AVAILABLE)) {
			const { query, pass, frameIndex } = pending[n++]
			const ms = ctx.getQueryParameter(query, ctx.QUERY_RESULT) / 1e6
			if (pass) pass.timings[frameIndex] = (pass.timings[frameIndex] ?? 0) + ms
			else gpu.push(ms)
			ctx.deleteQuery(query)
		}
		if (n) pending.splice(0, n)
	}

	const yaw = camera.rotation.y
	const dx = -(speed / 60) * Math.sin(yaw)
	const dz = -(speed / 60) * Math.cos(yaw)
	const auto = gl.info.autoReset
	const time = root.clock.elapsedTime
	const loop = root.frameloop
	const warm = 24
	root.setFrameloop('never')
	gl.info.autoReset = false
	try {
		let last
		// First frames let shadow and reflection update intervals settle into motion.
		for (let i = 0; i <= warm + frames; i++) {
			await frame()
			const now = performance.now()
			if (i > warm) wall.push(now - last)
			last = now
			poll()
			if (i === warm + frames) break
			camera.position.x += dx
			camera.position.z += dz
			camera.updateMatrixWorld()
			gl.info.reset()
			frameIndex = i - warm
			if (profile && i === warm) gl.renderBufferDirect = profileDraw
			const q = !profile && ext && i >= warm && ctx.createQuery()
			if (q) ctx.beginQuery(ext.TIME_ELAPSED_EXT, q)
			const start = performance.now()
			let dt
			try {
				root.advance(time + (i + 1) / 60)
				dt = performance.now() - start
			} finally {
				if (q) {
					ctx.endQuery(ext.TIME_ELAPSED_EXT)
					enqueue(q)
				}
			}
			if (i >= warm) {
				cpu.push(dt)
				triangles.push(gl.info.render.triangles)
				draws.push(gl.info.render.calls)
			}
		}
		for (let i = 0; i < 60 && pending.length; i++) {
			await frame()
			poll()
		}
	} finally {
		for (const q of pending) ctx.deleteQuery(q.query)
		gl.renderBufferDirect = draw
		gl.info.autoReset = auto
		root.setFrameloop(loop)
		// setFrameloop resets elapsedTime. The terrain's quadtree throttles against
		// it, so changing the clock origin would freeze streaming at the next view.
		root.clock.elapsedTime = time + (warm + frames) / 60
	}
	for (const pass of Object.values(passes)) {
		// The mean includes idle frames. Active percentiles describe a
		// complete pass on the frames where it was actually submitted.
		const active = pass.timings.filter(Number.isFinite).sort((a, b) => a - b)
		delete pass.timings
		pass.triangles /= frames
		pass.draws /= frames
		pass.ms = active.reduce((a, b) => a + b, 0) / frames
		pass.active = active.length
		pass.activeP50 = active[Math.floor(active.length * 0.5)]
		pass.activeP95 = active[Math.floor(active.length * 0.95)]
	}
	return { samples: { wall, gpu, cpu, draws, triangles }, passes }
}

export function summarize(samples) {
	const summary = {}
	for (const [key, values] of Object.entries(samples)) {
		if (!values.length) continue
		values.sort((a, b) => a - b)
		const n = values.length
		summary[key] = {
			n, mean: values.reduce((a, b) => a + b) / n,
			p50: values[Math.floor(n * 0.5)], p95: values[Math.floor(n * 0.95)], p99: values[Math.floor(n * 0.99)],
		}
	}
	summary.fps = 1000 / summary.wall.mean
	return summary
}
