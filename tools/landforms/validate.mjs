// Optional probe for tools/survey.mjs. Compile the actual atlas kernel on a
// separate WebGL2 context so probes never evict or mutate the player's roots.
import { readFile } from 'node:fs/promises'
import { ROOT_SLOT_SIZE, ROOT_APRON_TEXELS, DETAIL_ROOT_SIZE, DETAIL_BLEND_START, DETAIL_BLEND_END, LOD_DEFAULTS, NESTED_GRID_SIZE } from '../../config/renderer.js'
import { TERRAIN_DEFAULTS } from '../../config/terrain.js'
import { findBasins } from '../../utils/terrain/basins.js'
import { sampleMoisture } from '../../utils/terrain/climate.js'

export async function validateLandforms(page) {
	const read = name => readFile(new URL('../../shaders/erosion/' + name, import.meta.url), 'utf8')
	const [heightmap, common, climate] = await Promise.all(['heightmap.frag.glsl', 'common.glsl', 'climate.glsl'].map(read))
	// Expose moisture in AO and continentalness in submerged turf. This lets
	// the survey distinguish inland sea-level water from open ocean.
	const source = 'uniform bool probeWaves;\n' + heightmap.replace('COMMON_CODE', common).replace('CLIMATE_CODE', climate)
		.replace('gl_FragColor = Heightmap(p);', `
			if (probeWaves) {
				vec2 across = vec2(TAU * u_cellScale, 0.0);
				result = vec4(PhacelleNoise(p, across, u_normalization).x,
					PhacelleNoise(p, across.yx, u_normalization).x, 0.0, 0.0);
				return;
			}
			result = Heightmap(p);
			p += climateSeedOffset();
			result.g = climateMoisture(p);
			if (result.r < u_waterHeight) result.b = climateContinentVal(p);
		`)
	const atlas = await read('../terrain/atlas.vert.glsl')
	const aliases = { worldSeed: 'seed', erosionOctaves: 'octaves', erosionLacunarity: 'lacunarity', erosionGain: 'gain' }
	const uniforms = {}
	for (const [key, value] of Object.entries(TERRAIN_DEFAULTS)) {
		if (typeof value === 'number') uniforms['u_' + (aliases[key] ?? key)] = value
	}
	const { samples, lakeRoots, ...stats } = await page.evaluate(probe, {
		source, uniforms, size: ROOT_SLOT_SIZE, apron: ROOT_APRON_TEXELS,
		atlas, start: DETAIL_BLEND_START, end: DETAIL_BLEND_END,
		detail: DETAIL_ROOT_SIZE, root: LOD_DEFAULTS.rootSize, grid: NESTED_GRID_SIZE,
	})
	// The submerged habitat count misses lakes held above sea level. Run
	// the production flood over the whole local ring so pools can migrate
	// between roots. Use the nominal grass line to separate elevation bands.
	const settings = { ...TERRAIN_DEFAULTS, worldSeed: 0 }
	const { waterHeight, grassHeight } = settings
	const lakes = { roots: lakeRoots.length, lowland: 0, alpine: 0, areaM2: 0 }
	for (const entry of lakeRoots) {
		for (const b of findBasins(entry, waterHeight, settings)) {
			if (!(waterHeight < b.floor && b.floor < b.level && b.level < b.spill)) {
				throw new Error('Invalid elevated lake: ' + JSON.stringify(b))
			}
			if (b.level < grassHeight) lakes.lowland++
			else lakes.alpine++
			lakes.areaM2 += b.area
		}
	}
	lakes.areaM2 = Math.round(lakes.areaM2)
	if (!lakes.lowland || !lakes.alpine) throw new Error('Missing seed-zero lake habitat: ' + JSON.stringify(lakes))
	let maxMoistureError = 0
	for (const [x, z, worldSeed, gpu] of samples) {
		const cpu = sampleMoisture(x, z, { ...TERRAIN_DEFAULTS, worldSeed })
		maxMoistureError = Math.max(maxMoistureError, Math.abs(cpu - gpu))
	}
	if (!(maxMoistureError < 0.002)) throw new Error('CPU and GPU moisture disagree by ' + maxMoistureError)
	if (!(stats.blend.errorMetres < 0.002 && stats.blend.edgeMetres < 0.002 && stats.blend.rawMetres > 1)) {
		throw new Error('Unexpected cross-tier displacement ' + JSON.stringify(stats.blend))
	}
	if (stats.maxSeamMetres > 0.01) throw new Error('Root seam in metres: ' + stats.maxSeamMetres)
	if (stats.crestErrorMetres > 0.01) throw new Error('Alpine sample mismatch in metres: ' + stats.crestErrorMetres)
	for (const [name, count] of Object.entries(stats.biomes)) {
		if (count < 16) throw new Error('Missing seed-zero habitat: ' + name)
	}
	return { ...stats, lakes, moistureSamples: samples.length, maxMoistureError }
}

function probe({ source, uniforms, size, apron, detail, root, grid, atlas, start, end }) {
	const gl = document.createElement('canvas').getContext('webgl2')
	if (!gl) throw new Error('WebGL2 unavailable')
	try {
		if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('Float render targets unavailable')
		let program = gl.createProgram()
		function compile(stage, shaderSource) {
			const shader = gl.createShader(stage)
			gl.shaderSource(shader, '#version 300 es\nprecision highp float;\nprecision highp int;\n' + shaderSource)
			gl.compileShader(shader)
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader))
			gl.attachShader(program, shader)
		}
		compile(gl.VERTEX_SHADER, 'void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}')
		compile(gl.FRAGMENT_SHADER, 'out vec4 result;\n' + source)
		gl.linkProgram(program)
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
		gl.useProgram(program)
		const loc = name => gl.getUniformLocation(program, name)
		for (const [name, value] of Object.entries(uniforms)) {
			if (name === 'u_octaves' || name === 'u_heightOctaves') gl.uniform1i(loc(name), value)
			else gl.uniform1f(loc(name), value)
		}
		gl.uniform3f(loc('iResolution'), size, size, 1)
		gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer())
		gl.bindRenderbuffer(gl.RENDERBUFFER, gl.createRenderbuffer())
		gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA32F, size, size)
		gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, gl.getParameter(gl.RENDERBUFFER_BINDING))
		if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete atlas probe')
		gl.viewport(0, 0, size, size)
		const last = size - 1 - apron
		const index = (x, z) => (z * size + x) * 4
		const readbacks = new Map()
		function bake(x, z, extent, seed) {
			const step = extent / (last - apron)
			const offset = (apron + 0.5) * step
			gl.uniform1f(loc('u_seed'), seed)
			gl.uniform2f(loc('u_coverageOrigin'), x - offset, z - offset)
			gl.uniform1f(loc('u_coverageSize'), size * step)
			gl.uniform1f(loc('u_texelWorldSize'), step)
			gl.drawArrays(gl.TRIANGLES, 0, 3)
			const data = new Float32Array(size * size * 4)
			gl.readPixels(0, 0, size, size, gl.RGBA, gl.FLOAT, data)
			if (gl.getError() !== gl.NO_ERROR || !data.every(Number.isFinite)) throw new Error('Invalid atlas data')
			if (seed === 0 && extent === root) readbacks.set(x + ',' + z, data)
			return data
		}

		// On a uniform slope, cell centres used to line up with the crests.
		// Sample four phases per cell and measure the fraction of wave power
		// at exactly one cycle per cell, along each lattice axis.
		gl.uniform1i(loc('probeWaves'), 1)
		const waves = bake(0, 0, (last - apron) * uniforms.u_terrainSize / 4, 0)
		gl.uniform1i(loc('probeWaves'), 0)
		const gridPower = [0, 1].map(axis => {
			const sums = [0, 0, 0, 0]
			let energy = 0
			for (let z = 0; z < size; z++) {
				for (let x = 0; x < size; x++) {
					const value = waves[index(x, z) + axis]
					sums[(axis ? z : x) % 4] += value
					energy += value * value
				}
			}
			return 2 * ((sums[0] - sums[2]) ** 2 + (sums[1] - sums[3]) ** 2) / (size * size * energy)
		})
		if (!gridPower.every(fraction => fraction < 0.02)) throw new Error('Periodic erosion grid: ' + gridPower)

		// The outer headland in the shoals view used to have a local
		// maximum at nearly 8% of dry samples. Keep a rocky coast here
		// while checking for a return of the closely spaced mounds.
		const shelf = bake(-root, -7 * root, root, 0)
		const shore = { land: 0, peaks: 0, highestMetres: 0 }
		const neighbours = [-size - 1, -size, -size + 1, -1, 1, size - 1, size, size + 1]
		for (let z = apron; z <= last; z++) {
			for (let x = apron; x <= last; x++) {
				const k = index(x, z)
				const h = shelf[k]
				if (h <= uniforms.u_waterHeight) continue
				shore.land++
				shore.highestMetres = Math.max(shore.highestMetres, (h - uniforms.u_waterHeight) * uniforms.u_terrainHeightScale)
				if (neighbours.every(offset => shelf[k + 4 * offset] < h)) shore.peaks++
			}
		}
		const landFraction = shore.land / (last - apron + 1) ** 2
		if (landFraction < 0.1 || landFraction > 0.9 || shore.highestMetres < 30 || shore.peaks > 0.03 * shore.land) {
			throw new Error('Unexpected coastal relief: ' + JSON.stringify(shore))
		}

		const sites = [[-root, -root, root, 0], [0, 0, root, 0], [-detail, 0, detail, 0], [-9 * root, 0, root, 0],
			[-65536, 131072, detail, 7], [262144, -262144, root, 9999]]
		const samples = []
		const biomes = { water: 0, inlandWater: 0, forest: 0, alpine: 0, desert: 0 }
		let first
		let maxSeamMetres = 0
		for (const [x, z, extent, seed] of sites) {
			const a = bake(x, z, extent, seed)
			first ??= a
			const east = bake(x + extent, z, extent, seed)
			const south = bake(x, z + extent, extent, seed)
			for (let i = apron; i <= last; i++) {
				const dx = Math.abs(a[index(last, i)] - east[index(apron, i)])
				const dz = Math.abs(a[index(i, last)] - south[index(i, apron)])
				maxSeamMetres = Math.max(maxSeamMetres, Math.max(dx, dz) * uniforms.u_terrainHeightScale)
			}
			const step = extent / (last - apron)
			for (let j = apron; j <= last; j += 8) {
				for (let i = apron; i <= last; i += 8) {
					const k = index(i, j)
					samples.push([x + (i - apron) * step, z + (j - apron) * step, seed, a[k + 1]])
					if (seed !== 0) continue
					const altitude = (a[k] - uniforms.u_waterHeight) * uniforms.u_terrainHeightScale
					if (altitude < 0) {
						biomes.water++
						if (a[k + 2] > 0.08) biomes.inlandWater++
						continue
					}
					if (altitude > 600) biomes.alpine++
					if (a[k + 2] > 0.5 && a[k + 3] > 0.65) biomes.forest++
					if (altitude > 0 && a[k + 1] < -0.20 && a[k + 2] < 0.2) biomes.desert++
				}
			}
		}
		const repeat = bake(...sites[0])
		if (!first.every((v, i) => v === repeat[i])) throw new Error('Revisiting the first root changed its atlas')
		// The first root crosses a steep alpine divide. Samples at the same
		// world position must match before any cross-tier interpolation.
		const crest = bake(-root, -root, detail, 0)
		const stride = root / detail
		let crestErrorMetres = 0
		for (let j = 0; j * stride <= last - apron; ++j) {
			for (let i = 0; i * stride <= last - apron; ++i) {
				const high = crest[index(apron + i * stride, apron + j * stride)]
				const low = first[index(apron + i, apron + j)]
				crestErrorMetres = Math.max(crestErrorMetres, Math.abs(high - low) * uniforms.u_terrainHeightScale)
			}
		}
		const lakeRoots = []
		for (let i = -grid / 2; i < grid / 2; i++) {
			for (let j = -grid / 2; j < grid / 2; j++) {
				const x = i * root, z = j * root
				const pixels = readbacks.get(x + ',' + z) ?? bake(x, z, root, 0)
				lakeRoots.push({ origin: [x, z], tier: 0, size: root, pixels })
			}
		}
		// Render the actual transition code over the coastal fault at (1024,752).
		// Put two resolutions side by side in a texture. Sweep the same boundary
		// from close, through the blend, and beyond the guaranteed detail grid.
		const coarse = readbacks.get('0,0')
		const fine = bake(detail, detail, detail, 0)
		if (!gl.getExtension('OES_texture_float_linear')) throw new Error('Filtered float textures unavailable')
		gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
		gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, size * 2, size * 2)
		gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RGBA, gl.FLOAT, fine)
		gl.texSubImage2D(gl.TEXTURE_2D, 0, size, 0, size, size, gl.RGBA, gl.FLOAT, coarse)
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
		program = gl.createProgram()
		compile(gl.VERTEX_SHADER, `
			#define DETAIL_BLEND_START ${start}
			#define DETAIL_BLEND_END ${end}
			uniform sampler2D uHeightmapAtlas;
			uniform vec4 aTileRect, aAtlasRect;
			uniform float uTerrainHeightScale, uWaterLevel;
			out vec4 checkHeight;
			${atlas.replace('attribute vec4', 'in vec4').replace('varying vec3', 'out vec3')}
			void main() {
				vec2 i = vec2(gl_VertexID % ${size}, gl_VertexID / ${size});
				vec2 uv = i / ${size - 1}.0;
				float blended = atlasHeight(uv, vParentAtlas);
				float fine = textureLod(uHeightmapAtlas, aAtlasRect.xy + uv * aAtlasRect.z, 0.0).r;
				float coarse = textureLod(uHeightmapAtlas, aParentRect.xy + uv * aParentRect.z, 0.0).r;
				checkHeight = vec4(fine, coarse, blended, vParentAtlas.z);
				gl_Position = vec4((i + 0.5) * (2.0 / ${size}.0) - 1.0, 0.0, 1.0);
				gl_PointSize = 1.0;
			}
		`)
		compile(gl.FRAGMENT_SHADER, 'in vec4 checkHeight; out vec4 result; void main() { result = checkHeight; }')
		gl.linkProgram(program)
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
		gl.useProgram(program)
		const scale = uniforms.u_terrainHeightScale
		const water = uniforms.u_waterHeight * scale
		gl.uniform1f(loc('uTerrainHeightScale'), scale)
		gl.uniform1f(loc('uWaterLevel'), water)
		// The packed test texture is square in texel UV units on both axes.
		const uv0 = (apron + 0.5) / (size * 2)
		const span = (last - apron) / (size * 2)
		gl.uniform4f(loc('aAtlasRect'), uv0, uv0, span, 0)
		const parent = span * detail / root
		gl.vertexAttrib4f(gl.getAttribLocation(program, 'aParentRect'), 0.5 + uv0 + parent, uv0 + parent, parent, water + 18)
		const pixels = new Float32Array(size * size * 4)
		const blend = { rawMetres: 0, edgeMetres: 0, errorMetres: 0, samples: 0 }
		for (const x of [-detail, -180, 0, detail]) {
			gl.uniform4f(loc('aTileRect'), x, -240, detail, 0)
			gl.drawArrays(gl.POINTS, 0, size * size)
			gl.readPixels(0, 0, size, size, gl.RGBA, gl.FLOAT, pixels)
			if (gl.getError() !== gl.NO_ERROR || !pixels.every(Number.isFinite)) throw new Error('Invalid detail blend')
			for (let i = 0; i < size * size; ++i) {
				const k = i * 4
				const dx = x + (i % size) / (size - 1) * detail
				const dz = -240 + Math.floor(i / size) / (size - 1) * detail
				const dy = Math.max(water, pixels[k] * scale) - (water + 18)
				const radius = Math.hypot(dx, dy, dz)
				const t = Math.max(0, Math.min(1, (radius - start) / (end - start)))
				const expected = pixels[k] + (pixels[k + 1] - pixels[k]) * t * t * (3 - 2 * t)
				blend.rawMetres = Math.max(blend.rawMetres, Math.abs(pixels[k] - pixels[k + 1]) * scale)
				blend.errorMetres = Math.max(blend.errorMetres, Math.abs(pixels[k + 2] - expected) * scale)
				if (radius >= end) blend.edgeMetres = Math.max(blend.edgeMetres, Math.abs(pixels[k + 2] - pixels[k + 1]) * scale)
				blend.samples++
			}
		}
		return { samples, lakeRoots, gridPower, shore, biomes, maxSeamMetres, crestErrorMetres, blend }
	} finally {
		gl.getExtension('WEBGL_lose_context')?.loseContext()
	}
}
