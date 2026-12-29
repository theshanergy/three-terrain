// CPU mirror of shaders/erosion/climate.glsl for coarse ecological placement.
// Integer mixing and 16-bit gradients match the GPU even far from the origin.
function gradientDot(x, z, dx, dz) {
	let h = (Math.imul(x, 0x9e3779b9) + Math.imul(z, 0x85ebca77) + 0xc2b2ae35) | 0
	h = Math.imul(h ^ (h >>> 16), 0x7feb352d)
	h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
	h ^= h >>> 16
	return ((h & 65535) - 32767.5) * dx / 32768 + ((h >>> 16) - 32767.5) * dz / 32768
}

function noise(x, z) {
	const ix = Math.floor(x)
	const iz = Math.floor(z)
	const fx = x - ix
	const fz = z - iz
	const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
	const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
	const a = gradientDot(ix, iz, fx, fz)
	const b = gradientDot(ix + 1, iz, fx - 1, fz)
	const c = gradientDot(ix, iz + 1, fx, fz - 1)
	const d = gradientDot(ix + 1, iz + 1, fx - 1, fz - 1)
	return a + u * (b - a) + v * (c - a) + u * v * (a - b - c + d)
}

// World metres to arid (< -0.20), steppe, and humid (> 0.10) climate.
export function sampleMoisture(x, z, { worldSeed, terrainSize, moistureFrequency }) {
	const px = x / terrainSize + ((worldSeed * 3423) & 16383) / 256 - 1.625
	const pz = z / terrainSize + ((worldSeed * 7979) & 16383) / 256 - 1.5625
	const f = moistureFrequency * 0.57
	const qx = px * f - 71.3 + ((worldSeed * 1467) & 32767) / 256
	const qz = pz * f + 41.9 + ((worldSeed * 2891) & 32767) / 256
	const wx = qx + noise(qx * 0.85 + 19.3, qz * 0.85 - 47.1) * 0.45
	const wz = qz + noise(qx * 0.85 - 63.2, qz * 0.85 + 28.4) * 0.45
	const front = noise(wx, wz) + noise(wx * 2.03 + 13.7, wz * 2.03 + 13.7) * 0.32
	const pocket = noise(wx * 5.12 + 37.6, wz * 5.12 - 39.5)
	return 0.065 + (front + pocket * 0.13) / 0.64
}
