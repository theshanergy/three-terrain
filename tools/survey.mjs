// Run after 'npm run build'. Captures the production app with its existing ?perf hook.
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadScene, visit } from './visit.mjs'
import { setupComparison, compareRoute } from './compare.mjs'
import { measure, summarize } from './measure.mjs'
import { inspectFrames, inspectRecovery, flyover } from './stability.mjs'

const { values } = parseArgs({
	options: {
		dist: { type: 'string', default: 'dist' },
		compare: { type: 'string' },
		controls: { type: 'string' },
		rounds: { type: 'string', default: '2' },
		out: { type: 'string', default: '.artifacts/survey' },
		views: { type: 'string' },
		only: { type: 'string' },
		size: { type: 'string', default: '1600x900' },
		frames: { type: 'string', default: '0' },
		landforms: { type: 'boolean' },
		motion: { type: 'boolean' },
		check: { type: 'string', default: '0' },
		recover: { type: 'boolean' },
		profile: { type: 'boolean' },
		degraded: { type: 'boolean' },
		'no-images': { type: 'boolean' },
	},
})
const out = values.out
const [width, height] = values.size.split('x').map(Number)
const frames = Number(values.frames)
const check = Number(values.check)
const rounds = Number(values.rounds)
if (values.compare && (!Number.isInteger(rounds) || rounds < 1 || !frames ||
	values.profile || values.recover || values.motion || check)) {
	throw new Error('Use --compare with a positive --frames count and --rounds. Run profiles and stability checks separately.')
}
if (!Number.isInteger(check) || check < 0 || (frames && (check || values.motion))) {
	throw new Error('Run --check N or --motion separately from --frames')
}
if (!Number.isInteger(frames) || frames < 0 || (values.profile && frames === 0)) {
	throw new Error('Provide a positive integer --frames count for profiling')
}
const views = JSON.parse(await readFile(values.views ?? new URL('./views.json', import.meta.url), 'utf8'))
const selected = views.filter(v => !values.only || values.only.split(',').includes(v.name))
if (!selected.length) throw new Error('No matching views')
await mkdir(out, { recursive: true })
const report = { started: new Date(), width, height, frames, degraded: !!values.degraded, views: [], errors: [] }
const save = () => writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n')
let server, control, chrome, browser
try {
	server = await preview({ build: { outDir: values.dist }, preview: { host: '127.0.0.1', port: 0, open: false } })
	const port = server.httpServer.address().port
	console.log('Survey', report.started, 'pid', process.pid, 'preview port', port, 'output', out)
	chrome = await chromium.launchServer({
		headless: true,
		channel: process.env.CHROME_PATH ? undefined : 'chrome',
		executablePath: process.env.CHROME_PATH,
		chromiumSandbox: true,
		args: [
			'--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit',
			...(process.platform === 'linux' ? ['--use-angle=gl', '--ozone-platform=x11'] : []),
		],
	})
	const child = chrome.process()
	report.processes = {
		node: process.pid, previewPort: port, chrome: child.pid,
		profile: child.spawnargs.find(arg => arg.startsWith('--user-data-dir')),
	}
	console.log('Survey Chrome pid', child.pid, report.processes.profile)
	await save()
	browser = await chromium.connect(chrome.wsEndpoint())
	report.chrome = browser.version()
	const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
	if (values.landforms) {
		const { validateLandforms } = await import('./landforms/validate.mjs')
		report.landforms = await validateLandforms(page)
		console.log('Landforms', report.landforms)
	}
	report.gpu = await loadScene(page, port, report)
	let comparison
	if (values.compare) {
		control = await preview({ build: { outDir: values.compare }, preview: { host: '127.0.0.1', port: 0, open: false } })
		report.processes.controlPort = control.httpServer.address().port
		report.comparison = { control: values.compare, candidate: values.dist, rounds, controls: values.controls }
		console.log('Comparison preview', report.processes.controlPort)
		await save()
		const routes = values.controls ? JSON.parse(await readFile(values.controls, 'utf8')) : views
		comparison = await setupComparison(browser, page, report, routes)
	}
	for (const view of selected) {
		if (comparison) {
			report.views.push(await compareRoute(comparison, view, report, values['no-images'] ? null : out))
			await save()
			continue
		}
		const result = await page.evaluate(visit, view)
		if (report.recovery) {
			const error = await page.evaluate(() => window.__three.gl.getContext().getError())
			if (error) throw new Error('WebGL error ' + error + ' after traveling to ' + view.name)
		}
		if (!values['no-images']) await page.screenshot({ path: join(out, view.name + '.png') })
		console.log(view.name, result.position.map(Math.round), result.rotation.slice(0, 2).map(v => v.toFixed(3)))
		if (values.recover && !report.recovery) {
			await page.setViewportSize({ width: Math.floor(width * 0.72), height })
			await page.evaluate(() => window.surveyWait(16))
			await page.setViewportSize({ width, height })
			await page.evaluate(() => window.surveyWait(20))
			report.recovery = await page.evaluate(inspectRecovery)
			if (!values['no-images']) await page.screenshot({ path: join(out, view.name + '-restored.png') })
			console.log('Recovery', report.recovery)
		}
		if (view.flightFrames) {
			result.flight = await page.evaluate(flyover, { frames: view.flightFrames, speed: view.speed, turn: view.turn, look: view.look })
			console.log('Flight', result.flight)
			if (result.flight.missed || result.flight.longest > 2) report.errors.push(view.name + ' uncovered terrain during flight')
		}
		if (check || values.motion) {
			const { image, ...coverage } = await page.evaluate(inspectFrames, {
				frames: check, speed: view.speed ?? 0, motion: values.motion,
			})
			result.coverage = coverage
			if (image) await writeFile(join(out, view.name + '-moving.png'), Buffer.from(image, 'base64'))
			const { checked, blank, missed } = coverage
			console.log('checked', checked, 'blank', blank, 'missed', missed)
			if (blank || missed) report.errors.push(view.name + ' missed ' + missed + ' draws and ' + blank + ' blank frames')
		}
		if (frames) {
			const session = values.profile && await page.context().newCDPSession(page)
			if (session) {
				await session.send('Profiler.enable')
				await session.send('Profiler.start')
			}
			const { samples, passes } = await page.evaluate(measure, { frames, speed: view.speed ?? 0, profile: values.profile })
			if (session) {
				const { profile } = await session.send('Profiler.stop')
				await session.detach()
				await writeFile(join(out, view.name + '.cpuprofile'), JSON.stringify(profile))
				result.passes = passes
			}
			result.perf = summarize(samples)
			const { fps, gpu, cpu, draws, triangles } = result.perf
			console.log('fps', fps.toFixed(1), 'mean GPU ms', gpu?.mean.toFixed(2) ?? 'per-pass', 'CPU ms', cpu.mean.toFixed(2), 'draws', Math.round(draws.mean), 'tris', Math.round(triangles.mean))
		}
		report.views.push(result)
		await save()
	}
	if (report.errors.length) throw new Error('Errors in scene. See ' + out + '/report.json')
} finally {
	try { await browser?.close() } finally {
		try { await chrome?.close() } finally { await Promise.all([server?.close(), control?.close()]) }
	}
	report.closed = new Date()
	await save()
	console.log('Survey closed', report.closed)
}
