/**
 * Broad Valleys Preset
 * Large erosion scale produces wide, sweeping erosion features.
 * Matches Shadertoy animation at time ~10 (erosion scale at maximum: 0.25).
 */

import { EROSION_BASE } from './erosionBase'

const broadValleysPreset = {
	...EROSION_BASE,
	name: 'Broad Valleys',
	description: 'Wide sweeping erosion channels with large-scale features.',
	erosionScale: 0.25,
}

export default broadValleysPreset
