/**
 * Clean Gullies Preset
 * Low erosion detail restricts higher-frequency gullies to steep slopes only,
 * producing cleaner, simpler channel patterns.
 * Matches Shadertoy animation at time ~16 (erosion detail at minimum: 0.7).
 */
const cleanGulliesPreset = {
	name: 'Clean Gullies',
	description: 'Simple clean gully channels restricted to steep slopes.',
	erosionDetail: 0.7,
}

export default cleanGulliesPreset
