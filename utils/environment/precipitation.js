import { Vector3, Vector4 } from 'three'
import { smoothstep } from '../math.js'

// Fine, medium and large drops share each velocity and wrap over different
// distances. Fall speeds (m/s) follow the size dependence measured by GPM.
// https://gpm.nasa.gov/resources/faq/how-fast-do-raindrops-fall
const bands = [
	{ extent: 27, fall: 4.8, wind: 0.87 },
	{ extent: 41, fall: 7.1, wind: 0.74 },
	{ extent: 53, fall: 9.1, wind: 0.61 },
]

export function rainColumn(height, base, top) {
	return 1 - smoothstep(base + 0.08 * (top - base), top, height)
}

// Estimate cover and its two horizontal derivatives from the tree suitability
// field. A view from under the canopy can still see rain across a clearing.
export function rainShelter(terrain, camera, density, gradient) {
	gradient.set(0, 0)
	if (!terrain.coreReady || density <= 0) return 0
	const { x, y, z } = camera
	const height = y - terrain.getHeight(x, z)
	if (height >= 27) return 0
	const canopy = (px, pz) => smoothstep(0.55, 0.9, terrain.sampleChannel(px, pz, 3))
	const west = canopy(x - 7, z), east = canopy(x + 7, z)
	const south = canopy(x, z - 7), north = canopy(x, z + 7)
	const scale = (1 - smoothstep(6, 27, height)) * Math.min(1, density)
	gradient.set(east - west, north - south).multiplyScalar(scale / 14)
	return (0.44 * canopy(x, z) + 0.14 * (west + east + south + north)) * scale
}

// Integrate the local wind and wrap the observer-relative phase in double
// precision. Only small offsets reach the GPU, including on distant flights.
export function createRainMotion() {
	const last = new Vector3()
	const rate = new Vector3()
	const observer = new Vector3()
	const phases = bands.map(({ extent }) => new Vector4(0, 0, 0, extent))
	const velocities = bands.map(() => new Vector3())
	let previousTime = -Infinity
	let travelX = 0, travelZ = 0

	function update(eye, time, direction, speed) {
		const elapsed = time - previousTime
		const dt = elapsed > 0 && elapsed < 0.2 ? elapsed : 0
		if (dt) {
			rate.subVectors(eye, last).multiplyScalar(1 / dt)
			// A camera jump does not drag a frame of long streaks behind it.
			if (rate.lengthSq() > 600 ** 2) observer.set(0, 0, 0)
			else observer.lerp(rate, -Math.expm1(-dt * 35))
		} else observer.set(0, 0, 0)
		previousTime = time
		last.copy(eye)
		const vx = speed * direction.x
		const vz = speed * direction.y
		travelX += vx * dt
		travelZ += vz * dt
		for (let i = 0; i < bands.length; i++) {
			const { extent, fall, wind } = bands[i]
			velocities[i].set(vx * wind, -fall, vz * wind)
			phases[i].set(
				((travelX * wind - eye.x) % extent) / extent,
				((-time * fall - eye.y) % extent) / extent,
				((travelZ * wind - eye.z) % extent) / extent,
				extent,
			)
		}
	}
	return { observer, phases, velocities, update }
}
