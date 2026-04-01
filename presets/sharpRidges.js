/**
 * Sharp Ridges Preset
 * Ridge rounding with no crease rounding produces softened peaks
 * but sharp, well-defined crease lines where gullies meet.
 * Matches Shadertoy animation at time ~24 (creaseRounding: 0.0, ridgeRounding: 1.0).
 */
const sharpRidgesPreset = {
	name: 'Sharp Ridges',
	description: 'Rounded peaks with sharp crease lines between gullies.',
	ridgeRounding: 1.0,
}

export default sharpRidgesPreset
