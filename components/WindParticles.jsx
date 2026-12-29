import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, ShaderMaterial, Vector3 } from 'three'

import { WIND_PARTICLES } from '../config/environment'
import { NO_REFLECTION_LAYER } from '../config/renderer'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { getLighting, weatherFrame } from '../store/environmentStore'
import { currentWindSpeed, currentWindTime, windVector } from '../utils/environment/windField'
import { smoothstep } from '../utils/math'
import { createSeededRandom } from '../utils/seededRandom'
import { sampleMoisture } from '../utils/terrain/climate'

// Fade the world-space pollen volume out at shorelines, above the canopy
// and across the same arid and alpine transitions used by the ground cover.
function pollenCover(terrain, { x, y, z }) {
	if (!terrain.coreReady) return 0
	const ground = terrain.getHeight(x, z)
	const sea = terrain.waterHeight * terrain.terrainHeightScale
	if (y - ground >= 19 || ground <= sea + 1) return 0
	const state = useTerrainStore.getState()
	const moisture = smoothstep(-0.08, 0.14, sampleMoisture(x, z, state))
	const treeline = 1 - smoothstep(state.grassHeight - 0.04, state.grassHeight, ground / terrain.terrainHeightScale)
	const canopy = smoothstep(0.54, 0.87, terrain.sampleChannel(x, z, 3))
	const meadow = smoothstep(0.34, 0.78, terrain.sampleChannel(x, z, 2))
	const height = 1 - smoothstep(3 + 5 * canopy, 8 + 11 * canopy, y - ground)
	return smoothstep(1, 8, ground - sea) * height * moisture * treeline * Math.max(canopy, meadow)
}

const vertexShader = /* glsl */ `
uniform float uSize;
uniform float uPixelRatio;
uniform float uBoxRadius;
uniform float uFadeStart;
uniform float uTime;
uniform vec3 uDrift;
uniform float uTurbulence;
uniform float uOpacity;
uniform float uLight;
uniform vec3 uSun;

attribute float aScale;
attribute float aSeed;
attribute vec3 aPhase;

varying float vFade;
varying float vBright;

void main() {
	vec3 turbulence = vec3(
		uTurbulence / 0.7 * (cos(aPhase.x) - cos(uTime * 0.7 + aPhase.x)),
		uTurbulence * 0.5 / 0.9 * (cos(aPhase.y) - cos(uTime * 0.9 + aPhase.y)),
		uTurbulence / 0.6 * (sin(uTime * 0.6 + aPhase.z) - sin(aPhase.z))
	);

	float boxSize = uBoxRadius * 2.0;
	vec3 relative = position + uDrift + turbulence - cameraPosition;
	vec3 wrapped = mod(relative + uBoxRadius, boxSize) - uBoxRadius;
	vec3 worldPosition = cameraPosition + wrapped;
	vec4 mvPosition = viewMatrix * vec4(worldPosition, 1.0);

	float dist = length(wrapped);
	float farFade = 1.0 - smoothstep(uFadeStart, uBoxRadius, dist);
	float nearFade = smoothstep(1.0, 4.0, dist);
	vFade = farFade * nearFade;

	float backlight = smoothstep(0.18, 0.96, dot(uSun, wrapped / max(dist, 0.01)));
	vBright = (0.12 + 0.88 * backlight) * aSeed;

	gl_Position = projectionMatrix * mvPosition;
	if (vFade * vBright * uOpacity * uLight < 0.004) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		gl_PointSize = 0.0;
		return;
	}
	float sizePx = uSize * aScale * uPixelRatio * (300.0 / -mvPosition.z);
	gl_PointSize = clamp(sizePx, 1.0, 3.0 * uPixelRatio);
}
`

const fragmentShader = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uLight;

varying float vFade;
varying float vBright;

void main() {
	float d = length(gl_PointCoord - 0.5) * 2.0;
	float halo = exp(-d * d * 3.5);
	float core = exp(-d * d * 12.0);
	float shape = halo * 0.6 + core * 0.4;

	float alpha = shape * uOpacity * vFade * vBright * uLight;
	if (alpha < 0.004) discard;

	vec3 color = uColor + core * 0.15;
	gl_FragColor = vec4(color, alpha);
}
`

const WindParticles = () => {
	const terrain = useTerrainContext()
	const seed = useTerrainStore((s) => s.worldSeed)
	const dpr = useThree((state) => state.viewport.dpr)
	const performanceDegraded = useTerrainStore((s) => s.performanceDegraded)
	const pointsRef = useRef(null)
	const wind = useMemo(() => new Vector3(), [])
	const drift = useMemo(() => new Vector3(), [])
	const particleClock = useMemo(() => ({ elapsed: 0 }), [])

	const count = performanceDegraded ? WIND_PARTICLES.countDegraded : WIND_PARTICLES.count

	const { geometry, material } = useMemo(() => {
		const random = createSeededRandom(seed ^ 0x9177)
		const maxCount = WIND_PARTICLES.count
		const r = WIND_PARTICLES.boxRadius
		const positions = new Float32Array(maxCount * 3)
		const scales = new Float32Array(maxCount)
		const seeds = new Float32Array(maxCount)
		const phases = new Float32Array(maxCount * 3)
		for (let i = 0; i < maxCount; i++) {
			positions[i * 3] = (random() * 2 - 1) * r
			positions[i * 3 + 1] = (random() * 2 - 1) * r
			positions[i * 3 + 2] = (random() * 2 - 1) * r
			scales[i] = 0.35 + Math.pow(random(), 2.2) * 1.1
			seeds[i] = random()
			phases[i * 3] = random() * Math.PI * 2
			phases[i * 3 + 1] = random() * Math.PI * 2
			phases[i * 3 + 2] = random() * Math.PI * 2
		}
		const geo = new BufferGeometry()
		geo.setAttribute('position', new BufferAttribute(positions, 3))
		geo.setAttribute('aScale', new BufferAttribute(scales, 1))
		geo.setAttribute('aSeed', new BufferAttribute(seeds, 1))
		geo.setAttribute('aPhase', new BufferAttribute(phases, 3))

		const mat = new ShaderMaterial({
			uniforms: {
				uSize: { value: WIND_PARTICLES.size * 4 },
				uPixelRatio: { value: Math.min(typeof window !== 'undefined' ? window.devicePixelRatio : 1, 2) },
				uBoxRadius: { value: r },
				uFadeStart: { value: WIND_PARTICLES.fadeStart },
				uColor: { value: new Color(WIND_PARTICLES.color).multiply(new Color(1, 0.86, 0.56)) },
				uOpacity: { value: WIND_PARTICLES.opacity },
				uLight: { value: 0 },
				uSun: { value: new Vector3() },
				uTime: { value: 0 },
				uDrift: { value: drift },
				uTurbulence: { value: WIND_PARTICLES.turbulence },
			},
			vertexShader,
			fragmentShader,
			transparent: true,
			depthWrite: false,
			blending: AdditiveBlending,
			fog: false,
		})
		return { geometry: geo, material: mat }
	}, [drift, seed])

	useEffect(() => {
		material.uniforms.uPixelRatio.value = dpr
	}, [material, dpr])

	useEffect(() => {
		if (pointsRef.current) pointsRef.current.layers.set(NO_REFLECTION_LAYER)
		return () => {
			geometry.dispose()
			material.dispose()
		}
	}, [geometry, material])

	useFrame(({ camera }, dt) => {
		if (!pointsRef.current) return
		const clampedDt = Math.min(dt, 0.05)
		particleClock.elapsed += clampedDt
		material.uniforms.uTime.value = particleClock.elapsed

		const lighting = getLighting()
		const sun = lighting.sunDirection
		const dry = 1 - smoothstep(0, 0.2, weatherFrame.wetness)
		const light = smoothstep(0.01, 0.14, sun.y) * weatherFrame.atmosphere.sunScale * dry
		const strength = light > 0 ? light * pollenCover(terrain, camera.position) : 0
		pointsRef.current.visible = strength > 0.01
		if (!pointsRef.current.visible) return
		geometry.setDrawRange(0, count)
		material.uniforms.uSun.value.copy(sun)
		material.uniforms.uLight.value = strength
		material.uniforms.uTurbulence.value = WIND_PARTICLES.turbulence * (1 + Math.min(1.4, currentWindSpeed() * 0.11))

		windVector(currentWindTime(), wind)
		drift.addScaledVector(wind, clampedDt)
		const r = WIND_PARTICLES.boxRadius
		const size = r * 2
		if (drift.x > r) drift.x -= size
		else if (drift.x < -r) drift.x += size
		if (drift.y > r) drift.y -= size
		else if (drift.y < -r) drift.y += size
		if (drift.z > r) drift.z -= size
		else if (drift.z < -r) drift.z += size
	})

	if (!WIND_PARTICLES.enabled) return null

	return <points ref={pointsRef} geometry={geometry} material={material} frustumCulled={false} renderOrder={11} />
}

export default WindParticles
