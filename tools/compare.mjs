// Alternate the two builds in a single browser. Only the build being
// measured submits frames. Reverse the order on each repeat, to counter
// changes in clocks and background load. Report every round independently
// as well as pooled frame distributions per route.
import { join } from 'node:path'
import { loadScene, visit } from './visit.mjs'
import { measure, summarize } from './measure.mjs'

function toggle(active) {
	const state = window.__three.get()
	const elapsed = state.clock.elapsedTime
	state.setFrameloop(active ? 'always' : 'never')
	state.clock.elapsedTime = elapsed
}

export async function setupComparison(browser, page, report, routes) {
	await page.evaluate(toggle, false)
	const control = await browser.newPage({ viewport: { width: report.width, height: report.height }, deviceScaleFactor: 1 })
	report.comparison.gpu = await loadScene(control, report.processes.controlPort, report)
	await control.evaluate(toggle, false)
	return { control, candidate: page, routes }
}

export async function compareRoute(pages, view, report, out) {
	const ref = pages.routes.find(v => v.name === view.name)
	if (!ref) throw new Error('Missing control route ' + view.name)
	const result = { name: view.name, rounds: [] }
	const data = { control: {}, candidate: {} }
	for (let round = 0; round < report.comparison.rounds; round++) {
		const order = (report.views.length + round) % 2 ? ['candidate', 'control'] : ['control', 'candidate']
		for (const key of order) {
			const page = pages[key]
			const route = key === 'control' ? ref : view
			await page.bringToFront()
			await page.evaluate(toggle, true)
			try {
				const info = await page.evaluate(visit, route)
				if (out && !round) await page.screenshot({ path: join(out, view.name + '-' + key + '.png') })
				const { samples } = await page.evaluate(measure, { frames: report.frames, speed: route.speed ?? 0 })
				for (const [metric, values] of Object.entries(samples)) {
					const bucket = data[key][metric] ??= []
					bucket.push(...values)
				}
				const perf = summarize(samples)
				if (!perf.gpu) throw new Error('Paired timings require GPU timer queries')
				result.rounds.push({ key, ...info, perf })
			} finally {
				await page.evaluate(toggle, false)
			}
		}
	}
	result.control = summarize(data.control)
	result.perf = summarize(data.candidate)
	const timing = ({ gpu, cpu }) => [gpu.p50, cpu.p50].map(x => x.toFixed(2)).join('/')
	console.log(view.name, 'GPU/CPU median ms', timing(result.control), '→', timing(result.perf))
	return result
}
