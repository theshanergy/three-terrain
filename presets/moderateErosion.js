/**
 * Moderate Erosion Preset
 * Mid-range erosion strength with clearly visible but not dominant gully patterns.
 * Matches Shadertoy animation at time ~4 (erosion strength at medium: 0.10).
 */

import { EROSION_BASE } from './erosionBase'

const moderateErosionPreset = {
	...EROSION_BASE,
	name: 'Moderate Erosion',
	description: 'Clearly visible erosion gullies at moderate strength.',
	erosionStrength: 0.10,
}

export default moderateErosionPreset
