// Offline packaging only. The game loads the two local arrays as one material
// library. Run from the project root. See README.md for tools and sources.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ids = Object.values(JSON.parse(readFileSync('config/surfaces.json', 'utf8')))
const cache = '.artifacts/tex'
const output = 'public/assets/surfaces'
const encoder = process.env.BASISU ?? 'basisu'
const color = []
const detail = []
mkdirSync(cache, { recursive: true })
mkdirSync(output, { recursive: true })

function original(id, type) {
	const path = join(cache, id + '_' + type + '.jpg')
	if (!existsSync(path)) {
		const suffix = id === 'forest_leaves_02' && type === 'diff' ? 'diffuse' : type
		const url = 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/' + id + '/' + id + '_' + suffix + '_1k.jpg'
		execFileSync('curl', ['--retry', '3', '--max-time', '75', '-fsSL', '-A',
			'ThreeTerrain/1.0 (offline materials; github.com/theshanergy/three-terrain)', url, '-o', path])
	}
	return path
}

console.log('Baking surface arrays', process.pid, new Date())
for (const id of ids) {
	color.push(original(id, 'diff'))
	const normal = original(id, 'nor_gl')
	const height = original(id, 'disp')
	const rough = original(id, 'rough')
	const [mean, deviation] = execFileSync('magick', ['identify', '-format',
		'%[fx:mean] %[fx:standard_deviation]', height]).toString().split(' ').map(Number)
	const scale = Math.min(3, 0.13 / deviation)
	const [r, g] = execFileSync('magick', ['identify', '-format',
		'%[fx:mean.r] %[fx:mean.g]', normal]).toString().split(' ').map(Number)
	const packed = join(cache, id + '_detail.png')
	// A relative height centered near 0.5 allows crossfades between scans
	// captured with different vertical ranges. All four channels are linear.
	execFileSync('magick', [
		'(', normal, '-channel', 'RG', '-separate', '+channel', ')',
		'(', height, '-function', 'Polynomial', scale + ',' + (0.5 - mean * scale), ')',
		rough, '-channel', 'RGBA', '-combine', '+channel',
		'-channel', 'R', '-evaluate', 'Add', ((0.5 - r) * 100) + '%',
		'-channel', 'G', '-evaluate', 'Add', ((0.5 - g) * 100) + '%', '+channel',
		'-filter', 'Lanczos', '-resize', '512x512!', '-depth', '8', '-strip', 'PNG32:' + packed,
	])
	detail.push(packed)
}

function bake(file, sources, settings) {
	const args = ['-ktx2', '-tex_array', '-tex_type', '2darray', '-max_threads', '6', '-mipmap',
		'-mip_scale', '0.95', ...settings, '-output_file', join(output, file)]
	for (const path of sources) args.push('-file', path)
	console.log('Encoding', file, new Date())
	execFileSync(encoder, args, { stdio: 'inherit' })
}
if (!process.argv.includes('--detail-only')) bake('albedo.ktx2', color, ['-q', '225', '-comp_level', '2', '-no_alpha'])
bake('detail.ktx2', detail, ['-linear', '-uastc', '-uastc_level', '2', '-uastc_rdo_l', '1.6'])
