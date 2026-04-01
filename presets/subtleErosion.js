/**
 * Subtle Erosion Preset
 * Minimal erosion strength - terrain is nearly smooth with barely visible gully patterns.
 * Matches Shadertoy animation at time ~2 (erosion strength at minimum: 0.01).
 */

import { EROSION_BASE } from './erosionBase'

const subtleErosionPreset = {
	...EROSION_BASE,
	name: 'Subtle Erosion',
	description: 'Nearly smooth terrain with barely visible erosion patterns.',
	erosionStrength: 0.01,
}

export default subtleErosionPreset
