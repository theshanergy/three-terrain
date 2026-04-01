/**
 * Crease Rounding Preset
 * Creases (valleys/gullies) are rounded while ridges remain sharp,
 * producing terrain with soft valley floors and crisp ridge lines.
 * Matches Shadertoy animation at time ~20 (creaseRounding: 1.0, ridgeRounding: 0.1).
 */

import { EROSION_BASE } from './erosionBase'

const creaseRoundingPreset = {
	...EROSION_BASE,
	name: 'Crease Rounding',
	description: 'Rounded valley floors with sharp ridge lines.',
	creaseRounding: 1.0,
}

export default creaseRoundingPreset
