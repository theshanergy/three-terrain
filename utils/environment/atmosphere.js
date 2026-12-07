import { Color, Vector3 } from 'three'
import { CLOUDS, EXPOSURE, SKY } from '../../config/environment'

/**
 * Physically-based single-scattering atmosphere shared by the sky dome shader
 * and the CPU (exact port of offroadearth src/scene/atmosphere/atmosphere.ts).
 * Bruneton-style Rayleigh + Mie + ozone with analytical segment transmittance.
 */

const RG = 6360e3
const RT = 6460e3
export const HR = 8500
export const HM = 1200
export const BETA_R = [5.802e-6, 13.558e-6, 33.1e-6]
export const BETA_MS = 3.996e-6
export const BETA_ME = 4.44e-6
const BETA_O = [0.65e-6, 1.881e-6, 0.085e-6]
export const MIE_G = 0.8
export const CAMERA_ALTITUDE = 600

export const ATMOSPHERE_GLSL = /* glsl */ `
const float ATM_RG = 6360000.0;
const float ATM_RT = 6460000.0;
const float ATM_HR = 8500.0;
const float ATM_HM = 1200.0;
const vec3 ATM_BETA_R = vec3(5.802e-6, 13.558e-6, 33.1e-6);
const vec3 ATM_RAYLEIGH_TINT = vec3(${SKY.rayleighTint.join(', ')});
const float ATM_BETA_MS = 3.996e-6;
const float ATM_BETA_ME = 4.44e-6;
const vec3 ATM_BETA_O = vec3(0.65e-6, 1.881e-6, 0.085e-6);
uniform float uAtmCamAlt;

vec3 atmSegmentTransmittance(vec3 opticalDepth) {
	return (vec3(1.0) - exp(-opticalDepth)) / max(opticalDepth, vec3(1e-8));
}

float atmRaySphere(vec3 o, vec3 d, float r) {
	float b = dot(o, d);
	float disc = b * b - (dot(o, o) - r * r);
	if (disc < 0.0) return -1.0;
	return -b + sqrt(disc);
}

vec3 atmDensities(float h) {
	h = max(h, 0.0);
	return vec3(
		exp(-h / ATM_HR),
		exp(-h / ATM_HM),
		max(0.0, 1.0 - abs(h - 25000.0) / 15000.0)
	);
}

vec3 atmExtinction(vec3 densities) {
	return ATM_BETA_R * densities.x + ATM_BETA_ME * densities.y + ATM_BETA_O * densities.z;
}

vec3 atmSunTau(vec3 p, vec3 sunDir) {
	float t = atmRaySphere(p, sunDir, ATM_RT);
	float ds = t / 16.0;
	vec3 d = vec3(0.0);
	for (int i = 0; i < 16; i++) {
		vec3 q = p + sunDir * ((float(i) + 0.5) * ds);
		d += atmDensities(length(q) - ATM_RG) * ds;
	}
	return atmExtinction(d);
}
`

function raySphere(o, d, r) {
	const b = o.dot(d)
	const disc = b * b - (o.lengthSq() - r * r)
	if (disc < 0) return -1
	return -b + Math.sqrt(disc)
}

function densities(h) {
	h = Math.max(h, 0)
	return [
		Math.exp(-h / HR),
		Math.exp(-h / HM),
		Math.max(0, 1 - Math.abs(h - 25000) / 15000),
	]
}

function extinction(d) {
	return [
		BETA_R[0] * d[0] + BETA_ME * d[1] + BETA_O[0] * d[2],
		BETA_R[1] * d[0] + BETA_ME * d[1] + BETA_O[1] * d[2],
		BETA_R[2] * d[0] + BETA_ME * d[1] + BETA_O[2] * d[2],
	]
}

const origin = (altitude) => new Vector3(0, RG + Math.max(altitude, 1), 0)

function sunTau(p, sunDir) {
	const t = raySphere(p, sunDir, RT)
	const steps = 16
	const ds = t / steps
	const acc = [0, 0, 0]
	const q = new Vector3()
	for (let i = 0; i < steps; i++) {
		q.copy(sunDir).multiplyScalar((i + 0.5) * ds).add(p)
		const d = densities(q.length() - RG)
		acc[0] += d[0] * ds
		acc[1] += d[1] * ds
		acc[2] += d[2] * ds
	}
	return extinction(acc)
}

export function sunTransmittance(sunDir, altitude) {
	const tau = sunTau(origin(altitude), sunDir)
	return new Vector3(Math.exp(-tau[0]), Math.exp(-tau[1]), Math.exp(-tau[2]))
}

const phaseRayleigh = (mu) => 0.0596831 * (1 + mu * mu)
const phaseMie = (mu, g) =>
	(0.0795775 * (1 - g * g)) / Math.pow(1 + g * g - 2 * g * mu, 1.5)

export function skyRadiance(dir, sunDir, altitude = CAMERA_ALTITUDE) {
	const o = origin(altitude)
	let tEnd = raySphere(o, dir, RT)
	if (dir.y < 0) {
		const b = o.dot(dir)
		const discG = b * b - (o.lengthSq() - RG * RG)
		if (discG > 0) {
			const tG = -b - Math.sqrt(discG)
			if (tG > 0) tEnd = tG
		}
	}
	const steps = 32
	const ds = tEnd / steps
	const p = new Vector3()
	const tauView = [0, 0, 0]
	const sumR = [0, 0, 0]
	const sumM = [0, 0, 0]
	for (let i = 0; i < steps; i++) {
		p.copy(dir).multiplyScalar((i + 0.5) * ds).add(o)
		const d = densities(p.length() - RG)
		const ext = extinction(d)
		const tauS = sunTau(p, sunDir)
		for (let c = 0; c < 3; c++) {
			const segmentTau = ext[c] * ds
			const segmentT = -Math.expm1(-segmentTau) / Math.max(segmentTau, 1e-8)
			const T = Math.exp(-tauView[c] - tauS[c]) * segmentT
			sumR[c] += T * d[0] * ds
			sumM[c] += T * d[1] * ds
			tauView[c] += segmentTau
		}
	}
	const mu = dir.dot(sunDir)
	const phR = phaseRayleigh(mu) + SKY.multiScatter
	const phM = phaseMie(mu, MIE_G)
	return new Vector3(
		(sumR[0] * BETA_R[0] * phR * SKY.rayleighTint[0] + sumM[0] * BETA_MS * phM) * SKY.sunRadiance,
		(sumR[1] * BETA_R[1] * phR * SKY.rayleighTint[1] + sumM[1] * BETA_MS * phM) * SKY.sunRadiance,
		(sumR[2] * BETA_R[2] * phR * SKY.rayleighTint[2] + sumM[2] * BETA_MS * phM) * SKY.sunRadiance,
	)
}

function skyIrradiance(sunDir, altitude = CAMERA_ALTITUDE) {
	const result = new Vector3()
	const direction = new Vector3()
	const rings = 8
	const sectors = 8
	for (let ring = 0; ring < rings; ring++) {
		const y = Math.sqrt((ring + 0.5) / rings)
		const radius = Math.sqrt(1 - y * y)
		for (let sector = 0; sector < sectors; sector++) {
			const azimuth = ((sector + 0.5 * (ring % 2)) * 2 * Math.PI) / sectors
			direction.set(radius * Math.cos(azimuth), y, radius * Math.sin(azimuth))
			result.add(skyRadiance(direction, sunDir, altitude))
		}
	}
	return result.multiplyScalar(Math.PI / (rings * sectors))
}

function toneMap(c, exposure) {
	const e = exposure / 0.6
	const r0 = c.r * e
	const g0 = c.g * e
	const b0 = c.b * e

	let r = 0.59719 * r0 + 0.35458 * g0 + 0.04823 * b0
	let g = 0.076 * r0 + 0.90834 * g0 + 0.01566 * b0
	let b = 0.0284 * r0 + 0.13383 * g0 + 0.83777 * b0

	const fit = (v) =>
		(v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081)
	r = fit(r)
	g = fit(g)
	b = fit(b)

	const or = 1.60475 * r - 0.53108 * g - 0.07367 * b
	const og = -0.10208 * r + 1.10813 * g - 0.00605 * b
	const ob = -0.00327 * r - 0.07276 * g + 1.07602 * b

	const sat = (v) => Math.min(1, Math.max(0, v))
	return new Color(sat(or), sat(og), sat(ob))
}

const MOON_COLOR = new Color(0.58, 0.68, 0.85)

const normalized = (v) => {
	const m = Math.max(v.x, v.y, v.z)
	if (m < 1e-7) return new Color(0.45, 0.55, 0.75)
	return new Color(v.x / m, v.y / m, v.z / m)
}

const luminance = (v) => v.x * 0.2126 + v.y * 0.7152 + v.z * 0.0722

const smoothstep = (e0, e1, x) => {
	const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
	return t * t * (3 - 2 * t)
}

const REF_DIR = new Vector3(0.88, Math.sin(28 * (Math.PI / 180)), 0).normalize()
const REF_SUN_LUM = luminance(sunTransmittance(REF_DIR, CAMERA_ALTITUDE))
const REF_ZENITH = skyRadiance(new Vector3(0, 1, 0), REF_DIR)
const REF_AMBIENT_LUM = luminance(skyIrradiance(REF_DIR))

function horizonAverage(sunDir, altitude) {
	const acc = new Vector3()
	const dir = new Vector3()
	const n = 8
	for (let i = 0; i < n; i++) {
		const a = (i / n) * Math.PI * 2
		dir.set(Math.cos(a), 0.035, Math.sin(a)).normalize()
		acc.add(skyRadiance(dir, sunDir, altitude))
	}
	return acc.divideScalar(n)
}

const REF_GROUND_LUM =
	luminance(sunTransmittance(REF_DIR, CAMERA_ALTITUDE).multiplyScalar(SKY.sunRadiance * REF_DIR.y)) + REF_AMBIENT_LUM
const REF_HORIZON_LUM = luminance(horizonAverage(REF_DIR, CAMERA_ALTITUDE))

export function computeLighting(sunDir, night, altitude = CAMERA_ALTITUDE) {
	const sunDirection = new Vector3(...sunDir).normalize()
	const sunT = sunTransmittance(sunDirection, altitude)
	const sunLightColor = normalized(sunT)

	const fogAcc = horizonAverage(sunDirection, altitude)
	const horizonRadiance = new Color(fogAcc.x, fogAcc.y, fogAcc.z)

	const zenithRadiance = skyRadiance(new Vector3(0, 1, 0), sunDirection, altitude)
	const diffuseSky = skyIrradiance(sunDirection, altitude)

	const y = sunDirection.y
	const nightK = 1 - smoothstep(-0.18, -0.03, y)
	const moonDirection = new Vector3(...(night?.moonDirection ?? [0, -1, 0]))
	const moonIllum = night?.moonIllumination ?? 0
	const moonUp = smoothstep(0.03, 0.12, moonDirection.y)
	const moonIntensity = (0.07 + 0.13 * moonIllum) * moonUp * (1 - smoothstep(-0.15, -0.06, y))

	const floorScale = nightK * (0.13 + 0.09 * moonIllum * moonUp)
	const zenithFloor = REF_ZENITH.clone().multiplyScalar(floorScale)
	const nightSky = zenithFloor.clone()
	zenithRadiance.add(zenithFloor)
	diffuseSky.addScaledVector(zenithFloor, Math.PI * (1.45 - (0.65 * 2) / 3))
	fogAcc.addScaledVector(zenithFloor, 1.5)
	horizonRadiance.setRGB(fogAcc.x, fogAcc.y, fogAcc.z)

	const sunIntensity = Math.min(luminance(sunT) / REF_SUN_LUM, 1.15) * smoothstep(-0.03, 0.01, y)
	const moonIsLight = moonIntensity > sunIntensity
	const lightDirection = moonIsLight ? moonDirection.clone() : sunDirection.clone()
	const lightColor = moonIsLight ? MOON_COLOR.clone() : sunLightColor
	const lightIntensity = moonIsLight ? moonIntensity : sunIntensity

	const ambientScale = Math.min(1.2, Math.max(0.22, luminance(diffuseSky) / REF_AMBIENT_LUM))

	const moonE = new Vector3(MOON_COLOR.r, MOON_COLOR.g, MOON_COLOR.b).multiplyScalar(
		SKY.sunRadiance * moonIntensity,
	)

	const cloudSunE = sunTransmittance(sunDirection, (CLOUDS.baseAltitude + CLOUDS.topAltitude) / 2)
		.multiplyScalar(SKY.sunRadiance)
		.addScaledVector(moonE, 0.12)

	const cloudAmbient = fogAcc.clone().multiplyScalar(0.35).addScaledVector(zenithRadiance, 0.9)

	const groundIrradiance = sunT
		.clone()
		.multiplyScalar(SKY.sunRadiance * Math.max(sunDirection.y, 0))
		.add(diffuseSky)
		.addScaledVector(moonE, Math.max(moonDirection.y, 0))
	const envGround = new Vector3(...SKY.groundAlbedo).multiply(groundIrradiance).divideScalar(Math.PI)
	const diffuseRadiance = diffuseSky.clone().divideScalar(Math.PI)

	const sceneKey =
		(0.5 * luminance(groundIrradiance)) / REF_GROUND_LUM +
		(0.5 * luminance(fogAcc)) / REF_HORIZON_LUM
	const exposure = Math.min(
		EXPOSURE.max,
		Math.max(EXPOSURE.min, Math.pow(Math.max(sceneKey, 1e-4), -EXPOSURE.adaptation)),
	)
	const hemisphereScale = Math.max(diffuseRadiance.x, diffuseRadiance.y, diffuseRadiance.z, 1e-7)

	return {
		sunDirection,
		sunTransmittance: sunT,
		sunLightColor,
		lightDirection,
		lightColor,
		lightIntensity,
		ambientScale,
		bounceColor: new Color(envGround.x, envGround.y, envGround.z).multiplyScalar(SKY.shaderBounce),
		horizonRadiance,
		zenithRadiance,
		hemisphereSkyColor: normalized(diffuseRadiance),
		hemisphereGroundColor: new Color(
			envGround.x / hemisphereScale,
			envGround.y / hemisphereScale,
			envGround.z / hemisphereScale,
		),
		exposure,
		clearColor: toneMap(horizonRadiance, SKY.exposure * exposure),
		cloudSunE,
		cloudAmbient,
		envGround,
		nightSky,
		starVisibility: 1 - smoothstep(-0.14, -0.03, y),
		moonDirection,
		moonDiskVisibility: moonUp > 0 ? Math.max(nightK, 0.15) : 0,
	}
}
