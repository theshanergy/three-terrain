import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
	BackSide,
	CubeCamera,
	HalfFloatType,
	LinearMipmapLinearFilter,
	MathUtils,
	Matrix4,
	Mesh,
	NearestFilter,
	RepeatWrapping,
	Scene,
	ShaderMaterial,
	SphereGeometry,
	SRGBColorSpace,
	TextureLoader,
	Vector3,
	WebGLCubeRenderTarget,
} from 'three'

import { CLOUDS, EXPOSURE, RAIN_CLOUD_BASE_DROP, SKY, WEATHER_PRESETS } from '../config/environment'
import { useTerrainContext } from '../context/TerrainContext'
import { releaseOnLoss } from '../utils/contextRecovery'
import useTerrainStore from '../store/terrainStore'
import {
	advanceWeather,
	getHazeDensity,
	getObserverAltitude,
	setObserverAltitude,
	useEnvironmentStore,
	useLighting,
	useWeatherCondition,
	weatherFrame,
} from '../store/environmentStore'
import { ATMOSPHERE_GLSL } from '../utils/environment/atmosphere'
import {
	AP_UNIFORMS,
	desaturateStormRgb,
	syncAerialPerspective,
} from '../utils/environment/aerialPerspective'
import { CLOUD_GLSL, CLOUD_UNIFORMS_GLSL } from '../utils/environment/cloudMaterial'
import { CLOUD_JITTER_TEXTURE_PATH, getCloudDetailVolume, getCloudNoiseTexture } from '../utils/environment/cloudNoise'
import { createCloudReconstruction } from '../utils/environment/cloudReconstruction'
import { syncWeatherUniforms } from '../utils/environment/weatherUniforms'
import { weatherClockSeconds } from '../utils/environment/weatherCycle'
import { syncSharedWind, syncWind, WIND_ALOFT_DIR, windUniforms } from '../utils/environment/windField'

/**
 * Sky radiance, cloud reconstruction and HDR environment lighting.
 * The sky drives the shared weather, wind and eye adaptation clocks.
 */

const vertexShader = /* glsl */ `
${ATMOSPHERE_GLSL}

varying vec3 vDir;
varying vec3 vRayleigh;
varying vec3 vMie;
varying vec3 vTransmittance;

uniform vec3 uSunDirection;

void main() {
	vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
	vec3 dir = normalize(vDir);
	vec3 o = vec3(0.0, ATM_RG + max(uAtmCamAlt, 1.0), 0.0);

	float tEnd = atmRaySphere(o, dir, ATM_RT);
	if (dir.y < 0.0) {
		float b = dot(o, dir);
		float discG = b * b - (dot(o, o) - ATM_RG * ATM_RG);
		if (discG > 0.0) {
			float tG = -b - sqrt(discG);
			if (tG > 0.0) tEnd = tG;
		}
	}

	// Even steep descending rays see a short atmospheric column in flight.
	// It needs far fewer samples than the long path across the limb.
	int steps = dir.y < -0.15 ? 4 : 24;
	float ds = tEnd / float(steps);
	vec3 sumR = vec3(0.0);
	vec3 sumM = vec3(0.0);
	vec3 tauView = vec3(0.0);
	for (int i = 0; i < steps; i++) {
		vec3 p = o + dir * ((float(i) + 0.5) * ds);
		vec3 dens = atmDensities(length(p) - ATM_RG);
		vec3 segmentTau = atmExtinction(dens) * ds;
		vec3 T = exp(-tauView - atmSunTau(p, uSunDirection)) * atmSegmentTransmittance(segmentTau);
		sumR += T * dens.x * ds;
		sumM += T * dens.y * ds;
		tauView += segmentTau;
	}
	vRayleigh = sumR * ATM_BETA_R * ATM_RAYLEIGH_TINT;
	vMie = sumM * ATM_BETA_MS;
	vTransmittance = exp(-tauView);

	gl_Position = projectionMatrix * (modelViewMatrix * vec4(position, 1.0));
}
`

const fragmentShader = /* glsl */ `
${ATMOSPHERE_GLSL}

varying vec3 vDir;
varying vec3 vRayleigh;
varying vec3 vMie;
varying vec3 vTransmittance;

uniform float uTime;
uniform float uHazeDensity;
uniform float uRainVeil;
uniform vec3 uApSkyE;
uniform vec3 uApSunE;
uniform vec3 uLightningDir;
uniform float uLightningFlash;
uniform vec3 uSunDirection;
uniform float uSunRadiance;
uniform float uSunGlow;
uniform float uMultiScatter;
${CLOUD_UNIFORMS_GLSL}
#ifdef CLOUD_RECONSTRUCTION
uniform sampler2D uCloudResolved;
uniform mat4 uCloudViewProjection;
uniform float uCloudReady;
uniform float uCloudMirrorOffset;
#endif
uniform vec3 uNightSky;
uniform float uStarVis;
uniform vec3 uMoonDir;
uniform vec3 uMoonE;
uniform sampler2D uMoonMap;
uniform vec3 uEnvGround;

${CLOUD_GLSL}

void main() {
	vec3 dir = normalize(vDir);
	vec3 sunDir = uSunDirection;
	float mu = dot(dir, sunDir);

	float phaseR = 0.0596831 * (1.0 + mu * mu);
	vec3 color = (vRayleigh * (phaseR + uMultiScatter) + vMie * hgPhase(mu, 0.8)) * uSunRadiance;

	// Night-sky radiance floor (airglow + scattered moonlight)
	color += uNightSky * mix(1.45, 0.8, clamp(dir.y, 0.0, 1.0));

#ifdef ENV_PASS
	color = mix(color, uEnvGround, 1.0 - smoothstep(-0.08, 0.0, dir.y));
#else
	color += uEnvGround * vTransmittance * smoothstep(0.005, 0.12, -dir.y);
	// Limb-darkened sun disk
	float cosSun = 0.9999891;
	float sunAmt = smoothstep(cosSun - 4.0e-6, cosSun + 2.0e-6, mu);
	float disk = 0.0;
	if (sunAmt > 0.0) {
		float r = clamp((1.0 - mu) / (1.0 - cosSun), 0.0, 1.0);
		float limb = 1.0 - 0.6 * (1.0 - sqrt(max(0.0, 1.0 - r * r)));
		disk = 100.0 * limb * sunAmt;
	}
	// Layered solar aureole
	float sunInner = hgPhase(mu, 0.99) * 0.78;
	float hazeK = clamp(uHazeDensity * 14000.0, 0.55, 1.4);
	float sunOuter = hgPhase(mu, 0.94) * (0.18 + 0.10 * hazeK);
	float lowSun = 1.0 - smoothstep(0.04, 0.42, uSunDirection.y);
	vec3 innerTint = vec3(1.0, 0.985, 0.96);
	vec3 outerTint = mix(vec3(1.0, 0.90, 0.74), vec3(1.0, 0.68, 0.34), lowSun);

	// Textured LROC lunar sphere with true geometric phase lighting
	if (uMoonE.b > 0.0) {
		float muM = dot(dir, uMoonDir);
		const float moonSinRadius = 0.0068;
		vec3 moonPole = abs(uMoonDir.y) > 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
		vec3 moonRight = normalize(cross(moonPole, uMoonDir));
		vec3 moonUp = cross(uMoonDir, moonRight);
		vec2 moonDisc = vec2(dot(dir, moonRight), dot(dir, moonUp)) / moonSinRadius;
		float moonR2 = dot(moonDisc, moonDisc);
		float moonAmt = 1.0 - smoothstep(0.94, 1.0, moonR2);
		if (moonAmt > 0.0 && muM > 0.0) {
			float moonZ = sqrt(max(0.0, 1.0 - moonR2));
			vec3 surfaceNormal = moonRight * moonDisc.x + moonUp * moonDisc.y - uMoonDir * moonZ;
			float sunOnSurface = dot(surfaceNormal, uSunDirection);
			float terminator = smoothstep(-0.01, 0.02, sunOnSurface);
			float directLight = terminator * (0.35 + 0.65 * max(sunOnSurface, 0.0));

			vec2 moonUv = vec2(
				0.5 + atan(moonDisc.x, moonZ) * 0.15915494,
				0.5 + asin(clamp(moonDisc.y, -1.0, 1.0)) * 0.31830989
			);
			vec3 lunarAlbedo = texture2D(uMoonMap, moonUv).rgb;
			float earthshine = 0.012;
			color += vTransmittance * uMoonE * lunarAlbedo * (earthshine + directLight) * moonAmt;
		}
		color += vTransmittance * uMoonE * (1.0e-4 * hgPhase(muM, 0.97) + 0.0045 * hgPhase(muM, 0.78));
	}

	// Procedural starfield
	if (uStarVis > 0.001 && dir.y > -0.02) {
		vec3 sp = dir * 80.0;
		vec3 cell = floor(sp);
		float h = fract(sin(dot(cell, vec3(127.1, 311.7, 74.7))) * 43758.5453);
		if (h > 0.982) {
			vec3 f = fract(sp) - 0.5;
			vec3 off = fract(vec3(h * 61.7, h * 137.3, h * 271.9)) - 0.5;
			float dist = length(f - off * 0.55);
			float mag = fract(h * 917.0);
			float star = 1.0 - smoothstep(0.0, 0.08 + 0.045 * mag, dist);
			color += vTransmittance * star * star * uStarVis * (0.18 + 2.2 * mag * mag);
		}
	}
#endif

	float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
#ifdef CLOUD_RECONSTRUCTION
	vec4 clouds = vec4(0.0);
	if (uCloudMirrorOffset > 0.0) {
		// The reflected ray starts below sea level. Reproject its intersection
		// with the bank instead of copying the same screen-space row.
		float height = mix(uCloudBase, uCloudTop, 0.24) - uAtmCamAlt;
		vec3 ray = dir;
		ray.y *= height / max(1.0, height + uCloudMirrorOffset);
		vec4 cloudClip = uCloudViewProjection * vec4(ray, 0.0);
		vec2 cloudUv = cloudClip.xy / max(cloudClip.w, 0.00001) * 0.5 + 0.5;
		vec2 border = abs(cloudUv - 0.5);
		float visible = uCloudReady * (1.0 - smoothstep(0.39, 0.498, max(border.x, border.y)));
		visible *= smoothstep(0.0, 0.1, cloudClip.w);
		if (visible < 1.0) clouds = mirrorClouds(dir, uCloudMirrorOffset, mu);
		if (visible > 0.0) clouds = mix(clouds, texture2D(uCloudResolved, cloudUv), visible);
	} else if (uAtmCamAlt <= uCloudBase) {
		// From below, only sky fragments need clouds. Inside and above the
		// deck the display pass composites both sky and terrain together.
		vec4 cloudClip = uCloudViewProjection * vec4(dir, 0.0);
		clouds = texture2D(uCloudResolved, cloudClip.xy / cloudClip.w * 0.5 + 0.5) * uCloudReady;
	}
#else
	vec4 clouds = renderClouds(dir, sunDir, jitter);
#endif

	// The cloud buffer includes aerial attenuation, so even an opaque
	// cloud can have alpha below one. Block the direct disk independently
	// or it punches a bright white pinhole through the storm.
	float underDeck = 1.0 - smoothstep(uCloudBase, uCloudTop, uAtmCamAlt);
	float overcast = smoothstep(0.61, 0.88, uCloudCoverage) * underDeck;
#ifndef ENV_PASS
	float beam = (1.0 - smoothstep(0.16, 0.70, clouds.a)) * (1.0 - overcast);
	color += vTransmittance * uSunRadiance *
		(disk * beam + uSunGlow * (innerTint * sunInner * beam + outerTint * sunOuter * mix(0.25, 1.0, beam)));
#endif

	if (uRainVeil > 0.002) {
		float baseLuma = dot(color, vec3(0.2126, 0.7152, 0.0722));
		vec3 overcastSky = baseLuma * vec3(0.86, 0.90, 0.96) * (1.0 - uRainVeil * 0.42);
		color = mix(color, overcastSky, uRainVeil * 0.88);
	}
	color = color * (1.0 - clouds.a) + clouds.rgb;

	// Localized intracloud lightning glow
	if (uLightningFlash > 0.004 && dir.y > -0.04) {
		float cellAlign = max(dot(dir, uLightningDir), 0.0);
		float sheetGlow = (0.14 + 1.35 * pow(cellAlign, 4.0) + 2.4 * pow(cellAlign, 18.0)) * (0.35 + 0.65 * clouds.a);
		color += vec3(0.62, 0.78, 1.0) * (uLightningFlash * sheetGlow * 0.72);
	}

	// Distant rain curtains wash out lower horizon into moody storm grey
	if (uRainVeil > 0.002) {
		float skyLuminance = dot(color, vec3(0.2126, 0.7152, 0.0722));
		vec3 stormSlate = skyLuminance * vec3(0.84, 0.88, 0.92);
		float horizonMask = mix(0.18, 1.0, 1.0 - smoothstep(0.0, 0.34, max(dir.y, 0.0)));
		color = mix(color, stormSlate, uRainVeil * horizonMask * (0.90 - clouds.a * 0.34));
	}

	// The low deck continues beyond the cloud march. Join the rain
	// curtain to the scattered skylight used by distant silhouettes.
	if (overcast > 0.0) {
		float horizon = 1.0 - smoothstep(0.02, 0.24, abs(dir.y));
		float veil = overcast * (0.55 + 0.45 * uRainVeil) * horizon;
		vec3 horizonLight = uApSkyE * 0.96 + uApSunE * (0.066 + 0.052 * max(mu, 0.0));
		color = mix(color, horizonLight, veil);
	}

	gl_FragColor = vec4(color, 1.0);

	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`

const CLOUD_WIND = WIND_ALOFT_DIR.clone().multiplyScalar(CLOUDS.driftSpeed)

let cachedMoonTex = null
function getMoonTexture() {
	if (!cachedMoonTex) {
		cachedMoonTex = new TextureLoader().load('/assets/images/sky/moon-lroc-512.webp')
		cachedMoonTex.colorSpace = SRGBColorSpace
		cachedMoonTex.wrapS = RepeatWrapping
	}
	return cachedMoonTex
}

let cachedJitterTex = null
function getCloudJitterTexture() {
	if (!cachedJitterTex) {
		cachedJitterTex = new TextureLoader().load(CLOUD_JITTER_TEXTURE_PATH)
		cachedJitterTex.wrapS = cachedJitterTex.wrapT = RepeatWrapping
		cachedJitterTex.minFilter = cachedJitterTex.magFilter = NearestFilter
		cachedJitterTex.generateMipmaps = false
	}
	return cachedJitterTex
}

const _stormRgb = new Float32Array(3)

function applySkyPreset(u, lighting, weather, performanceDegraded) {
	u.uSunDirection.value.copy(lighting.sunDirection)
	u.uCloudCoverage.value = weather.coverage
	u.uCloudBase.value = CLOUDS.baseAltitude - weather.rain * RAIN_CLOUD_BASE_DROP
	u.uCloudTop.value = CLOUDS.topAltitude - weather.rain * CLOUDS.rainTopDrop
	u.uCloudSigma.value = CLOUDS.sigma * (1.45 + weather.rain * 0.45)
	const underDeck = 1 - MathUtils.smoothstep(u.uAtmCamAlt.value, u.uCloudBase.value, u.uCloudTop.value)
	// Thicker sheets obscure direct light under the shelf, but their
	// upper surfaces still see the full solar beam.
	const direct = MathUtils.lerp(1, Math.min(1, weather.sunScale + 0.25), underDeck)
	u.uCloudSunE.value.copy(lighting.cloudSunE).multiplyScalar(direct)
	u.uSunGlow.value = SKY.sunGlow * MathUtils.lerp(1, weather.sunScale, underDeck)
	u.uRainVeil.value = weather.rain * underDeck
	const cloudAmb = u.uCloudAmbient.value.copy(lighting.cloudAmbient).multiplyScalar(weather.cloudAmbientScale)
	const grey = Math.max(weather.rain * 0.76, MathUtils.smoothstep(weather.coverage, 0.55, 0.80) * 0.64)
	if (grey > 0.001) {
		desaturateStormRgb(_stormRgb, cloudAmb.x, cloudAmb.y, cloudAmb.z, grey, 0.92, 0.96, 1.02)
		cloudAmb.set(_stormRgb[0], _stormRgb[1], _stormRgb[2])
	}
	u.uEnvGround.value.copy(lighting.envGround)
	u.uNightSky.value.copy(lighting.nightSky)
	const clearSky = 1 - Math.max(0, Math.min(1, weather.coverage))
	u.uStarVis.value = lighting.starVisibility * (0.25 + 0.75 * clearSky)
	u.uMoonDir.value.copy(lighting.moonDirection)
	u.uMoonE.value
		.set(0.86, 0.93, 1)
		.multiplyScalar(1.6 * lighting.moonDiskVisibility * (0.3 + 0.7 * clearSky))
	u.uHazeDensity.value = getHazeDensity(performanceDegraded)
	return underDeck
}

function createSkyUniforms(lighting, weather, performanceDegraded) {
	const uniforms = {
		uTime: { value: 0 },
		uAtmCamAlt: { value: getObserverAltitude() },
		uSunDirection: { value: new Vector3() },
		uSunRadiance: { value: SKY.sunRadiance },
		uSunGlow: { value: 0 },
		uRainVeil: { value: 0 },
		uLightningDir: { value: new Vector3(0, 0.35, 1).normalize() },
		uLightningFlash: { value: 0 },
		uMultiScatter: { value: SKY.multiScatter },
		uCloudNoise: { value: getCloudNoiseTexture() },
		uCloudDetail: { value: getCloudDetailVolume() },
		uCloudJitter: { value: getCloudJitterTexture() },
		uCloudResolved: { value: null },
		uCloudViewProjection: { value: new Matrix4() },
		uCloudReady: { value: 0 },
		uCloudMirrorOffset: { value: 0 },
		uCloudCoverage: { value: 0 },
		uCloudBase: { value: CLOUDS.baseAltitude },
		uCloudTop: { value: CLOUDS.topAltitude },
		uCloudScaleInv: { value: 1 / CLOUDS.scale },
		uCloudSigma: { value: CLOUDS.sigma },
		uCloudWind: { value: CLOUD_WIND.clone() },
		uCloudAloftTime: windUniforms.uWindAloftTime,
		uCloudFrame: { value: new Vector3(0, 0, 1) },
		uCloudSunE: { value: new Vector3() },
		uCloudAmbient: { value: new Vector3() },
		uEnvGround: { value: new Vector3() },
		uNightSky: { value: new Vector3() },
		uStarVis: { value: 0 },
		uMoonDir: { value: new Vector3(0, -1, 0) },
		uMoonE: { value: new Vector3() },
		uMoonMap: { value: getMoonTexture() },
		uHazeDensity: { value: getHazeDensity(performanceDegraded) },
		...AP_UNIFORMS,
	}
	applySkyPreset(uniforms, lighting, weather, performanceDegraded)
	return uniforms
}

function renderSkyEnvironment(gl, scene, resources, lighting, weather, performanceDegraded) {
	if (gl.getContext().isContextLost()) return
	const u = resources.material.uniforms
	u.uAtmCamAlt.value = getObserverAltitude()
	applySkyPreset(u, lighting, weather, performanceDegraded)
	resources.camera.update(gl, resources.envScene)
	if (gl.getContext().isContextLost()) return
	scene.environment = resources.target.texture
	scene.environmentIntensity = SKY.envIntensity * weather.envScale
	gl.setClearColor(lighting.clearColor)
}

function SkyEnvironment({ cloudSteps, performanceDegraded }) {
	const gl = useThree((s) => s.gl)
	const scene = useThree((s) => s.scene)
	const lighting = useLighting()
	const weather = WEATHER_PRESETS[useWeatherCondition()]
	const environment = useRef(null)

	useEffect(() => {
		// A render-target cube owns a cached PMREM conversion. Keep this
		// texture stable across quality changes so Three can reuse the atlas.
		const target = new WebGLCubeRenderTarget(CLOUDS.envMapResolution, {
			type: HalfFloatType,
			generateMipmaps: true,
			minFilter: LinearMipmapLinearFilter,
		})
		const camera = new CubeCamera(1, 400, target)
		const material = new ShaderMaterial({
			uniforms: createSkyUniforms(lighting, weather, performanceDegraded),
			vertexShader,
			fragmentShader,
			side: BackSide,
			depthWrite: false,
			defines: { CLOUD_STEPS: String(cloudSteps), ATM_SUN_STEPS: '12', ENV_PASS: '1' },
		})
		material.toneMapped = false
		const geometry = new SphereGeometry(100, 32, 20)
		const envScene = new Scene()
		envScene.add(new Mesh(geometry, material))
		environment.current = { target, camera, material, geometry, envScene }

		return () => {
			environment.current = null
			if (scene.environment === target.texture) scene.environment = null
			material.dispose()
			geometry.dispose()
			target.dispose()
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [scene])

	useEffect(() => {
		const resources = environment.current
		if (!resources) return
		const material = resources.material
		if (material.defines.CLOUD_STEPS !== String(cloudSteps)) {
			material.defines.CLOUD_STEPS = String(cloudSteps)
			material.needsUpdate = true
		}
		renderSkyEnvironment(gl, scene, resources, lighting, weather, performanceDegraded)
		const detach = releaseOnLoss(gl, () => {
			resources.geometry.dispose()
			resources.material.dispose()
			resources.target.dispose()
		})
		const restore = () => renderSkyEnvironment(gl, scene, resources, lighting, weather, performanceDegraded)
		gl.domElement.addEventListener('webglcontextrestored', restore)
		return () => {
			detach()
			gl.domElement.removeEventListener('webglcontextrestored', restore)
		}
	}, [gl, scene, lighting, weather, cloudSteps, performanceDegraded])

	return null
}

const _viewDirection = new Vector3()

const AtmosphericSky = () => {
	const gl = useThree((s) => s.gl)
	const scene = useThree((s) => s.scene)
	const mainCamera = useThree((s) => s.camera)
	const terrain = useTerrainContext()
	const performanceDegraded = useTerrainStore((s) => s.performanceDegraded)

	const meshRef = useRef(null)
	const hemisphereRef = useRef(null)
	const adaptedExposure = useRef(0)

	const lighting = useLighting()
	const weather = weatherFrame.atmosphere

	const cloudSteps = performanceDegraded ? CLOUDS.stepsDegraded : CLOUDS.stepsHigh
	const cloudRenderScale = performanceDegraded ? CLOUDS.renderScaleDegraded : CLOUDS.renderScaleHigh
	const cloudMaxWidth = performanceDegraded ? 640 : 960

	useEffect(() => {
		const { waterHeight, terrainHeightScale } = useTerrainStore.getState()
		syncAerialPerspective(lighting, weatherFrame.atmosphere, waterHeight * terrainHeightScale, weatherFrame.flash, performanceDegraded)
	}, [lighting, performanceDegraded])

	const material = useMemo(() => {
		const mat = new ShaderMaterial({
			name: 'Atmosphere',
			uniforms: createSkyUniforms(lighting, weather, performanceDegraded),
			vertexShader,
			fragmentShader,
			side: BackSide,
			depthWrite: false,
			fog: false,
			defines: {
				CLOUD_STEPS: String(cloudSteps),
				ATM_SUN_STEPS: '12',
				...(cloudSteps > 0 ? { CLOUD_RECONSTRUCTION: 1 } : {}),
			},
		})
		if (import.meta.env.DEV) window.__skyUniforms = mat.uniforms
		return mat
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [cloudSteps])

	useEffect(() => () => material.dispose(), [material])

	useEffect(() => {
		const mesh = meshRef.current
		if (!mesh || cloudSteps === 0) return
		const clouds = createCloudReconstruction(material.uniforms, cloudSteps, cloudRenderScale, cloudMaxWidth)
		mesh.onBeforeRender = (renderer, _scene, renderCamera) => {
			if (renderCamera === mainCamera) {
				clouds.render(renderer, renderCamera)
			} else {
				// The mirror reads the last main view without advancing its history.
				clouds.mirror(Math.abs(mainCamera.position.y - renderCamera.position.y))
			}
		}
		const detach = releaseOnLoss(gl, clouds.dispose)
		const reset = () => clouds.reset()
		gl.domElement.addEventListener('webglcontextrestored', reset)
		return () => {
			detach()
			mesh.onBeforeRender = () => {}
			gl.domElement.removeEventListener('webglcontextrestored', reset)
			clouds.dispose()
		}
	}, [gl, mainCamera, material, cloudSteps, cloudRenderScale, cloudMaxWidth])

	useFrame((state, delta) => {
		const camPos = state.camera.position
		const terrainState = useTerrainStore.getState()
		const waterLevel = terrainState.waterHeight * terrainState.terrainHeightScale
		const degraded = terrainState.performanceDegraded
		const camAltASL = Math.max(1, camPos.y - waterLevel)
		material.uniforms.uAtmCamAlt.value = camAltASL
		setObserverAltitude(camAltASL)

		// Advance weather cycle, wind clock, and shared weather uniforms once per frame
		const seconds = weatherClockSeconds(Date.now())
		const envState = useEnvironmentStore.getState()
		advanceWeather(delta, camPos.x, camPos.z, seconds)
		if (envState.weather === 'dynamic') {
			syncSharedWind(seconds, camPos.x, camPos.z, weatherFrame.windSpeed, envState.wind, terrain.getHeight)
		} else {
			syncWind(state.clock.elapsedTime, camPos.x, camPos.z, weatherFrame.windSpeed, terrain.getHeight)
		}
		syncWeatherUniforms(weatherFrame)

		const flash = weatherFrame.flash
		const below = applySkyPreset(material.uniforms, lighting, weather, degraded)
		syncAerialPerspective(lighting, weather, waterLevel, flash, degraded)
		scene.environmentIntensity = SKY.envIntensity * weather.envScale
		if (scene.fog && 'density' in scene.fog) {
			scene.fog.density = getHazeDensity(degraded)
		}
		if (hemisphereRef.current) {
			hemisphereRef.current.color.copy(lighting.hemisphereSkyColor)
			hemisphereRef.current.groundColor.copy(lighting.hemisphereGroundColor)
			hemisphereRef.current.intensity =
				SKY.hemisphereIntensity * weather.hemisphereScale * lighting.ambientScale + flash * 1.45
		}

		material.uniforms.uCloudAmbient.value.addScalar(flash * 0.48)
		material.uniforms.uLightningFlash.value = flash
		if (flash > 0.002) {
			const bearing = weatherFrame.strikeBearing
			material.uniforms.uLightningDir.value
				.set(Math.cos(bearing) * 0.94, 0.34, Math.sin(bearing) * 0.94)
				.normalize()
		}

		// Scene-aware eye adaptation + glare stop-down when looking into a low sun
		state.camera.getWorldDirection(_viewDirection)
		const sun = lighting.sunDirection
		const glare =
			MathUtils.smoothstep(_viewDirection.dot(sun), 0.72, 0.97) *
			MathUtils.smoothstep(sun.y, -0.02, 0.04) *
			weather.sunScale
		// Estimate the metered daylight from the same sun and hemisphere
		// multipliers as the materials. The pilot regains direct light above
		// the deck, and an isolated lightning flash must never pump exposure.
		const incident = 0.72 * weather.sunScale + 0.28 * weather.hemisphereScale
		const adaptation = Math.pow(MathUtils.lerp(1, incident, below), -EXPOSURE.weatherAdaptation)
		const targetExposure = SKY.exposure * lighting.exposure * adaptation * (1 - EXPOSURE.glare * glare)
		adaptedExposure.current =
			adaptedExposure.current > 0
				? MathUtils.damp(adaptedExposure.current, targetExposure, EXPOSURE.rate, Math.min(delta, 0.1))
				: targetExposure
		state.gl.toneMappingExposure = adaptedExposure.current

		const mesh = meshRef.current
		if (!mesh) return
		mesh.position.copy(camPos)
		// Keep sky dome strictly beyond all active clipmap horizon tiers and strictly inside camera.far
		const skyRadius = Math.max(54000, state.camera.far * 0.9)
		if (Math.abs(mesh.scale.x - skyRadius) > 100) {
			mesh.scale.setScalar(skyRadius)
		}
		material.uniforms.uTime.value = state.clock.elapsedTime
		const seed = terrainState.worldSeed
		const seedX = (seed * 1453) & 65535
		const seedZ = (seed * 3413) & 65535
		material.uniforms.uCloudFrame.value.set(camPos.x + seedX, camPos.z + seedZ, 1)
		const drift = windUniforms.uWindAloftTime.value
		const offset = AP_UNIFORMS.uApCloudOffset.value
		offset[0] = seedX - CLOUD_WIND.x * drift
		offset[1] = seedZ - CLOUD_WIND.y * drift
	})

	return (
		<>
			<fogExp2 attach='fog' args={[lighting.horizonRadiance, getHazeDensity(performanceDegraded)]} />
			<SkyEnvironment cloudSteps={cloudSteps} performanceDegraded={performanceDegraded} />
			<hemisphereLight
				ref={hemisphereRef}
				color={lighting.hemisphereSkyColor}
				groundColor={lighting.hemisphereGroundColor}
				intensity={SKY.hemisphereIntensity * weather.hemisphereScale * lighting.ambientScale}
			/>
			<mesh ref={meshRef} scale={720000} frustumCulled={false} renderOrder={1}>
				<sphereGeometry args={[1, 64, 32]} />
				<primitive object={material} attach='material' />
			</mesh>
		</>
	)
}

export default AtmosphericSky
