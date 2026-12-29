import { sampleMeadowNoise as noise } from '../grass/meadowNoiseTexture.js'
import { smoothstep } from '../math.js'

// The tour can look for likely flowering patches without generating plants or
// consuming any site random numbers. Only open meadows need the finer drift.
export const meadowOasis = (x, z) => noise(x / 57, z / 57)
export const meadowGap = (x, z) => noise(x / 202 + 0.33, z / 202 + 0.68)
export const meadowPatch = (oasis, gap) => smoothstep(0.365, 0.642, 0.61 * oasis + 0.39 * gap)

// Match the wildflower density in grass.vert.glsl.
export function bloomWeight(x, z) {
	const drift = noise(x * 0.036 + 0.19, z * 0.036 + 0.83)
	const detail = noise(x * 0.047 + 0.37, z * 0.047 + 0.71)
	return smoothstep(0.48, 0.70, 0.75 * drift + 0.25 * detail) * 0.85
}
