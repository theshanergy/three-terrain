// Gerstner wave configuration
export const WAVES = [
	{ direction: 0, steepness: 0.15, wavelength: 100 },
	{ direction: 30, steepness: 0.15, wavelength: 50 },
	{ direction: 60, steepness: 0.15, wavelength: 25 },
]

// Pre-calculated wave parameters for shader uniforms
export const getWaveUniforms = () => {
	return {
		waveA: [Math.sin((WAVES[0].direction * Math.PI) / 180), Math.cos((WAVES[0].direction * Math.PI) / 180), WAVES[0].steepness, WAVES[0].wavelength],
		waveB: [Math.sin((WAVES[1].direction * Math.PI) / 180), Math.cos((WAVES[1].direction * Math.PI) / 180), WAVES[1].steepness, WAVES[1].wavelength],
		waveC: [Math.sin((WAVES[2].direction * Math.PI) / 180), Math.cos((WAVES[2].direction * Math.PI) / 180), WAVES[2].steepness, WAVES[2].wavelength],
	}
}


