/**
 * Fine Gullies Preset
 * Small erosion scale produces tightly packed, detailed gully channels.
 * Matches Shadertoy animation at time ~8 (erosion scale at minimum: 0.08).
 */

import { EROSION_BASE } from './erosionBase'

const fineGulliesPreset = {
	...EROSION_BASE,
	name: 'Fine Gullies',
	description: 'Tightly packed erosion channels with fine-scale detail.',
	erosionScale: 0.08,
}

export default fineGulliesPreset
