/**
 * Smooth Rounded Preset
 * Maximum rounding on both ridges and creases produces soft, weathered terrain.
 * Matches Shadertoy animation at time ~22 (creaseRounding: 1.0, ridgeRounding: 1.0).
 */

import { EROSION_BASE } from './erosionBase'

const smoothRoundedPreset = {
	...EROSION_BASE,
	name: 'Smooth Rounded',
	description: 'Soft weathered terrain with rounded ridges and creases.',
	ridgeRounding: 1.0,
	creaseRounding: 1.0,
}

export default smoothRoundedPreset
