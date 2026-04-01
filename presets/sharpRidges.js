/**
 * Sharp Ridges Preset
 * Ridge rounding with no crease rounding produces softened peaks
 * but sharp, well-defined crease lines where gullies meet.
 * Matches Shadertoy animation at time ~24 (creaseRounding: 0.0, ridgeRounding: 1.0).
 */

import { EROSION_BASE } from './erosionBase'

const sharpRidgesPreset = {
	...EROSION_BASE,
	name: 'Sharp Ridges',
	description: 'Rounded peaks with sharp crease lines between gullies.',
	ridgeRounding: 1.0,
}

export default sharpRidgesPreset
