/**
 * Complex Gullies Preset
 * High erosion detail allows sub-gullies to form even on gentler slopes,
 * producing a dense network of branching channels.
 * Matches Shadertoy animation at time ~14 (erosion detail at maximum: 3.0).
 */

import { EROSION_BASE } from './erosionBase'

const complexGulliesPreset = {
	...EROSION_BASE,
	name: 'Complex Gullies',
	description: 'Dense branching gully network with high erosion detail.',
	erosionDetail: 3.0,
}

export default complexGulliesPreset
