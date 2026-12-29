import { Color, Vector3 } from 'three'
import { CLOUDS, EXPOSURE, SKY } from '../../config/environment'
import { smoothstep } from '../math'

/**
 * Physically-based single-scattering atmosphere shared by the sky dome shader
 * and the CPU (Bruneton-style Rayleigh + Mie + ozone with analytical segment transmittance).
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
#ifndef ATM_SUN_STEPS
#define ATM_SUN_STEPS 16
#endif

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
	float ds = t / float(ATM_SUN_STEPS);
	vec3 d = vec3(0.0);
	for (int i = 0; i < ATM_SUN_STEPS; i++) {
		vec3 q = p + sunDir * ((float(i) + 0.5) * ds);
		d += atmDensities(length(q) - ATM_RG) * ds;
	}
	return atmExtinction(d);
}
`

// Zero-allocation scalar atmospheric raymarch helpers
const _tauOut = new Float64Array(3)

function raySphereScalar(ox, oy, oz, dx, dy, dz, r) {
	const b = ox * dx + oy * dy + oz * dz
	const disc = b * b - (ox * ox + oy * oy + oz * oz - r * r)
	return disc < 0 ? -1 : -b + Math.sqrt(disc)
}

function sunTauInto(px, py, pz, sx, sy, sz, out) {
	const t = raySphereScalar(px, py, pz, sx, sy, sz, RT)
	const ds = t / 16
	let a0 = 0
	let a1 = 0
	let a2 = 0
	for (let i = 0; i < 16; i++) {
		const u = (i + 0.5) * ds
		const qx = px + sx * u
		const qy = py + sy * u
		const qz = pz + sz * u
		const h = Math.max(Math.sqrt(qx * qx + qy * qy + qz * qz) - RG, 0)
		a0 += Math.exp(-h / HR) * ds
		a1 += Math.exp(-h / HM) * ds
		const oz = 1 - Math.abs(h - 25000) / 15000
		if (oz > 0) a2 += oz * ds
	}
	out[0] = BETA_R[0] * a0 + BETA_ME * a1 + BETA_O[0] * a2
	out[1] = BETA_R[1] * a0 + BETA_ME * a1 + BETA_O[1] * a2
	out[2] = BETA_R[2] * a0 + BETA_ME * a1 + BETA_O[2] * a2
}

export function sunTransmittance(sunDir, altitude) {
	sunTauInto(0, RG + Math.max(altitude, 1), 0, sunDir.x, sunDir.y, sunDir.z, _tauOut)
	return new Vector3(Math.exp(-_tauOut[0]), Math.exp(-_tauOut[1]), Math.exp(-_tauOut[2]))
}

function skyRadianceInto(dx, dy, dz, sx, sy, sz, altitude, out) {
	const oy = RG + Math.max(altitude, 1)
	let tEnd = raySphereScalar(0, oy, 0, dx, dy, dz, RT)
	if (dy < 0) {
		const b = oy * dy
		const discG = b * b - (oy * oy - RG * RG)
		if (discG > 0) {
			const tG = -b - Math.sqrt(discG)
			if (tG > 0) tEnd = tG
		}
	}
	const ds = tEnd / 32
	let tv0 = 0, tv1 = 0, tv2 = 0
	let sr0 = 0, sr1 = 0, sr2 = 0
	let sm0 = 0, sm1 = 0, sm2 = 0
	for (let i = 0; i < 32; i++) {
		const u = (i + 0.5) * ds
		const px = dx * u
		const py = oy + dy * u
		const pz = dz * u
		const h = Math.max(Math.sqrt(px * px + py * py + pz * pz) - RG, 0)
		const d0 = Math.exp(-h / HR)
		const d1 = Math.exp(-h / HM)
		const d2 = Math.max(0, 1 - Math.abs(h - 25000) / 15000)
		sunTauInto(px, py, pz, sx, sy, sz, _tauOut)

		const st0 = (BETA_R[0] * d0 + BETA_ME * d1 + BETA_O[0] * d2) * ds
		const st1 = (BETA_R[1] * d0 + BETA_ME * d1 + BETA_O[1] * d2) * ds
		const st2 = (BETA_R[2] * d0 + BETA_ME * d1 + BETA_O[2] * d2) * ds

		const T0 = Math.exp(-tv0 - _tauOut[0]) * (-Math.expm1(-st0) / Math.max(st0, 1e-8))
		const T1 = Math.exp(-tv1 - _tauOut[1]) * (-Math.expm1(-st1) / Math.max(st1, 1e-8))
		const T2 = Math.exp(-tv2 - _tauOut[2]) * (-Math.expm1(-st2) / Math.max(st2, 1e-8))

		sr0 += T0 * d0 * ds; sm0 += T0 * d1 * ds; tv0 += st0
		sr1 += T1 * d0 * ds; sm1 += T1 * d1 * ds; tv1 += st1
		sr2 += T2 * d0 * ds; sm2 += T2 * d1 * ds; tv2 += st2
	}
	const mu = dx * sx + dy * sy + dz * sz
	const phR = 0.0596831 * (1 + mu * mu) + SKY.multiScatter
	const phM = (0.0795775 * (1 - MIE_G * MIE_G)) / Math.pow(1 + MIE_G * MIE_G - 2 * MIE_G * mu, 1.5)
	return out.set(
		(sr0 * BETA_R[0] * phR * SKY.rayleighTint[0] + sm0 * BETA_MS * phM) * SKY.sunRadiance,
		(sr1 * BETA_R[1] * phR * SKY.rayleighTint[1] + sm1 * BETA_MS * phM) * SKY.sunRadiance,
		(sr2 * BETA_R[2] * phR * SKY.rayleighTint[2] + sm2 * BETA_MS * phM) * SKY.sunRadiance,
	)
}

export function skyRadiance(dir, sunDir, altitude = CAMERA_ALTITUDE) {
	return skyRadianceInto(dir.x, dir.y, dir.z, sunDir.x, sunDir.y, sunDir.z, altitude, new Vector3())
}

const _tmpRad = new Vector3()

function skyIrradiance(sunDir, altitude = CAMERA_ALTITUDE) {
	const result = new Vector3()
	const rings = 8
	const sectors = 8
	for (let ring = 0; ring < rings; ring++) {
		const y = Math.sqrt((ring + 0.5) / rings)
		const radius = Math.sqrt(1 - y * y)
		for (let sector = 0; sector < sectors; sector++) {
			const azimuth = ((sector + 0.5 * (ring % 2)) * 2 * Math.PI) / sectors
			skyRadianceInto(radius * Math.cos(azimuth), y, radius * Math.sin(azimuth), sunDir.x, sunDir.y, sunDir.z, altitude, _tmpRad)
			result.add(_tmpRad)
		}
	}
	return result.multiplyScalar(Math.PI / (rings * sectors))
}

function horizonAverage(sunDir, altitude) {
	const acc = new Vector3()
	const invLen = 1 / Math.hypot(1, 0.035)
	const hy = 0.035 * invLen
	for (let i = 0; i < 8; i++) {
		const a = (i / 8) * Math.PI * 2
		skyRadianceInto(Math.cos(a) * invLen, hy, Math.sin(a) * invLen, sunDir.x, sunDir.y, sunDir.z, altitude, _tmpRad)
		acc.add(_tmpRad)
	}
	return acc.divideScalar(8)
}

function toneMap(c, exposure) {
	const e = exposure / 0.6
	const r0 = c.r * e, g0 = c.g * e, b0 = c.b * e
	const fit = (v) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081)
	const r = fit(0.59719 * r0 + 0.35458 * g0 + 0.04823 * b0)
	const g = fit(0.076 * r0 + 0.90834 * g0 + 0.01566 * b0)
	const b = fit(0.0284 * r0 + 0.13383 * g0 + 0.83777 * b0)
	const sat = (v) => Math.min(1, Math.max(0, v))
	return new Color(
		sat(1.60475 * r - 0.53108 * g - 0.07367 * b),
		sat(-0.10208 * r + 1.10813 * g - 0.00605 * b),
		sat(-0.00327 * r - 0.07276 * g + 1.07602 * b),
	)
}

const MOON_COLOR = new Color(0.58, 0.68, 0.85)
const normalized = (v) => {
	const m = Math.max(v.x, v.y, v.z)
	return m < 1e-7 ? new Color(0.45, 0.55, 0.75) : new Color(v.x / m, v.y / m, v.z / m)
}
const luminance = (v) => v.x * 0.2126 + v.y * 0.7152 + v.z * 0.0722

// Lazy reference calibration constants (avoids work until first computeLighting call)
let _ref = null
function getRef() {
	if (_ref) return _ref
	const dir = new Vector3(0.88, Math.sin(28 * (Math.PI / 180)), 0).normalize()
	const sunT = sunTransmittance(dir, CAMERA_ALTITUDE)
	const ambientLum = luminance(skyIrradiance(dir))
	_ref = {
		sunLum: luminance(sunT),
		zenith: skyRadianceInto(0, 1, 0, dir.x, dir.y, dir.z, CAMERA_ALTITUDE, new Vector3()),
		ambientLum,
		groundLum: luminance(sunT.clone().multiplyScalar(SKY.sunRadiance * dir.y)) + ambientLum,
		horizonLum: luminance(horizonAverage(dir, CAMERA_ALTITUDE)),
	}
	return _ref
}

export function computeLighting(sunDir, night, altitude = CAMERA_ALTITUDE) {
	const ref = getRef()
	const sunDirection = new Vector3(...sunDir).normalize()
	const sunT = sunTransmittance(sunDirection, altitude)
	const sunLightColor = normalized(sunT)

	const fogAcc = horizonAverage(sunDirection, altitude)
	const horizonRadiance = new Color(fogAcc.x, fogAcc.y, fogAcc.z)

	const zenithRadiance = skyRadianceInto(0, 1, 0, sunDirection.x, sunDirection.y, sunDirection.z, altitude, new Vector3())
	const diffuseSky = skyIrradiance(sunDirection, altitude)

	const y = sunDirection.y
	const nightK = 1 - smoothstep(-0.18, -0.03, y)
	const moonDirection = new Vector3(...(night?.moonDirection ?? [0, -1, 0]))
	const moonIllum = night?.moonIllumination ?? 0
	const moonUp = smoothstep(0.03, 0.12, moonDirection.y)
	const moonIntensity = (0.07 + 0.13 * moonIllum) * moonUp * (1 - smoothstep(-0.15, -0.06, y))

	const floorScale = nightK * (0.13 + 0.09 * moonIllum * moonUp)
	const zenithFloor = ref.zenith.clone().multiplyScalar(floorScale)
	// Airglow and scattered moonlight share little of the saturated blue
	// of the midday reference. Retain its luminance in the indirect light.
	const nightLevel = luminance(zenithFloor)
	zenithFloor.set(0.69 * nightLevel, nightLevel, 1.92 * nightLevel)
	const nightSky = zenithFloor.clone()
	zenithRadiance.add(zenithFloor)
	diffuseSky.addScaledVector(zenithFloor, Math.PI * (1.45 - (0.65 * 2) / 3))
	fogAcc.addScaledVector(zenithFloor, 1.5)
	horizonRadiance.setRGB(fogAcc.x, fogAcc.y, fogAcc.z)

	const sunIntensity = Math.min(luminance(sunT) / ref.sunLum, 1.15) * smoothstep(-0.03, 0.01, y)
	const moonIsLight = moonIntensity > sunIntensity
	const lightDirection = moonIsLight ? moonDirection.clone() : sunDirection.clone()
	const lightColor = moonIsLight ? MOON_COLOR.clone() : sunLightColor
	const lightIntensity = moonIsLight ? moonIntensity : sunIntensity

	const ambientScale = Math.min(1.2, Math.max(0.22, luminance(diffuseSky) / ref.ambientLum))
	const moonE = new Vector3(MOON_COLOR.r, MOON_COLOR.g, MOON_COLOR.b).multiplyScalar(SKY.sunRadiance * moonIntensity)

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

	const sceneKey = (0.5 * luminance(groundIrradiance)) / ref.groundLum + (0.5 * luminance(fogAcc)) / ref.horizonLum
	const exposure = Math.min(EXPOSURE.max, Math.max(EXPOSURE.min, Math.pow(Math.max(sceneKey, 1e-4), -EXPOSURE.adaptation))) *
		(1 + nightK * (EXPOSURE.nightGain - 1))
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
