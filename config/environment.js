// ---------------------------------------------------------------------------
// Direct port of offroadearth's lighting, atmosphere, cloud, wind, and weather
// configuration (src/config/environment.ts + SKY/FOG/CLOUDS/WIND from terrain.ts).
// ---------------------------------------------------------------------------

export const WORLD_ORIGIN = {
	// Whistler, BC — matches offroadearth's hero lighting calibration latitude/longitude
	lat: 50.1163,
	lon: -122.9574,
}

export const TIME_PRESETS = {
	// Clean, cool raking light from the east; dew-fresh contrast.
	morning: { label: 'Morning', shortLabel: 'Morning', sunElevation: 14, phase: 'rising' },
	// High, bright and neutral — but never overhead.
	noon: { label: 'Midday', shortLabel: 'Midday', sunElevation: 55, phase: 'midday' },
	// Hero look: warm-neutral key at the elevation every intensity knob was calibrated against.
	afternoon: { label: 'Afternoon', shortLabel: 'PM', sunElevation: 26, phase: 'setting' },
	// Golden hour — low amber key, long shadows, glowing horizon.
	evening: { label: 'Golden hour', shortLabel: 'Golden', sunElevation: 11, phase: 'setting' },
	// Moonlit night: brightest, best-placed moon of the hero lunar month.
	night: { label: 'Moonlight', shortLabel: 'Night', sunElevation: -18, phase: 'night' },
}

export const TIME_PRESET_KEYS = Object.keys(TIME_PRESETS)
export const DEFAULT_TIME_PRESET = 'afternoon'

export const LIGHT_SCENE_DAY = {
	year: 2026,
	north: [7, 28],
	south: [1, 26],
}

export const EXPOSURE = {
	adaptation: 0.35,
	min: 0.9,
	max: 1.55,
	glare: 0.14,
	rate: 1.6,
}

export const WEATHER_PRESETS = {
	clear: { label: 'Clear', rain: 0, coverage: -0.12, sunScale: 1, hemisphereScale: 1, envScale: 1, fogScale: 0.85, cloudAmbientScale: 1 },
	fair: { label: 'Fair', rain: 0, coverage: 0.42, sunScale: 1, hemisphereScale: 1, envScale: 1, fogScale: 1, cloudAmbientScale: 1 },
	cloudy: { label: 'Cloudy', rain: 0, coverage: 0.62, sunScale: 0.82, hemisphereScale: 1.15, envScale: 1.1, fogScale: 1.35, cloudAmbientScale: 1.35 },
	overcast: { label: 'Overcast', rain: 0, coverage: 0.8, sunScale: 0.22, hemisphereScale: 1.45, envScale: 1.25, fogScale: 1.9, cloudAmbientScale: 2.2 },
	showers: { label: 'Showers', rain: 0.47, coverage: 0.88, sunScale: 0.14, hemisphereScale: 1.22, envScale: 1.02, fogScale: 4.8, cloudAmbientScale: 1.25 },
	storm: { label: 'Storm', rain: 1, coverage: 1, sunScale: 0.015, hemisphereScale: 0.72, envScale: 0.72, fogScale: 11.5, cloudAmbientScale: 0.56 },
}

export const RAIN_CLOUD_BASE_DROP = 680

export const DEFAULT_WEATHER = 'fair'
export const WEATHER_MODES = ['dynamic', 'clear', 'fair', 'cloudy', 'overcast', 'storm']

export const WIND_SPEED_PRESETS = {
	auto: { label: 'Auto', speed: null },
	calm: { label: 'Calm', speed: 0.15 },
	breezy: { label: 'Breezy', speed: 3.4 },
	windy: { label: 'Windy', speed: 7 },
	gale: { label: 'Gale', speed: 18 },
}
export const WIND_MODES = Object.keys(WIND_SPEED_PRESETS)

export const SKY = {
	exposure: 0.8,
	sunIntensity: 6.2,
	sunRadiance: 12,
	sunGlow: 0.0125,
	multiScatter: 0.06,
	rayleighTint: [0.55, 0.88, 1.35],
	groundAlbedo: [0.12, 0.145, 0.065],
	hemisphereIntensity: 1.18,
	envIntensity: 1.075,
	shaderBounce: 0.86,
}

export const FOG = {
	hazeDensity: 0.00007,
	hazeDensityDegraded: 0.0001,
	hazeHeight: 900,
	hazeAlbedo: 0.9,
	hazeG: 0.8,
	hazeGBroad: 0.15,
	hazeBroadWeight: 0.55,
	skyFill: 0.5,
}

export const CLOUDS = {
	baseAltitude: 2400,
	topAltitude: 3700,
	scale: 9000,
	sigma: 0.012,
	driftSpeed: 12,
	stepsHigh: 16,
	renderScaleHigh: 0.45,
	stepsDegraded: 12,
	renderScaleDegraded: 0.35,
	envMapResolution: 128,
}

export const CLOUD_SHADOWS = {
	enabled: true,
	scale: 520,
	driftSpeed: 9,
	strength: 0.32,
	coverage: [0.6, 0.85],
}

export const WIND = {
	heading: 0.32,
	baseStrength: 1.2,
	directionResponseTime: 0.4,
	gravity: 0.4,
	gustFrequency: 0.11,
	gustStrength: 0.55,
	particleResponse: 1.0,
}

export const GRASS_WIND = {
	windIntensity: 1.18,
	windAdvection: 0.72,
	windFlutterSpeed: 3.1,
	windFlutterStrength: 0.26,
	windHalfLoadSpeed: 3.2,
	windResponseTime: 0.65,
}

export const TREE_WIND = {
	enabled: true,
	maxCrownBend: 8.5,
	maxBendHeightRatio: 0.27,
	halfLoadSpeed: 5.8,
	responseTime: 0.85,
	flutterSpeed: 3.2,
	flutterStrength: 0.18,
}

export const WIND_PARTICLES = {
	enabled: true,
	count: 200,
	countDegraded: 113,
	boxRadius: 12,
	fadeStart: 10,
	size: 0.02,
	color: '#f2f7ff',
	opacity: 0.42,
	turbulence: 1.4,
}

export const WEATHER_PARTICLES = {
	rainCount: 3600,
	rainCountDegraded: 1800,
	groundRainCount: 520,
	groundRainCountDegraded: 240,
}
