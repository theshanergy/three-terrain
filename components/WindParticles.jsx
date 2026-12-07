import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, ShaderMaterial, Vector3 } from 'three'

import { WIND_PARTICLES } from '../config/environment'
import { NO_REFLECTION_LAYER } from '../config/renderer'
import useTerrainStore from '../store/terrainStore'
import { getLighting, weatherFrame } from '../store/environmentStore'
import { currentWindSpeed, currentWindTime, windVector } from '../utils/environment/windField'

/**
 * Drifting backlit wind motes around the camera (exact port of offroadearth WindParticles.tsx).
 */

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

	float twinkle = 0.6 + 0.4 * sin(uTime * 1.3 + aSeed * 43.0);
	vBright = (0.35 + 0.65 * fract(aSeed * 7.31)) * twinkle;

	gl_Position = projectionMatrix * mvPosition;
	if (vFade * vBright * uOpacity * uLight < 0.004) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		gl_PointSize = 0.0;
		return;
	}
	float sizePx = uSize * aScale * uPixelRatio * (300.0 / -mvPosition.z);
	gl_PointSize = clamp(sizePx, 0.0, 22.0 * uPixelRatio);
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
	const dpr = useThree((state) => state.viewport.dpr)
	const performanceDegraded = useTerrainStore((s) => s.performanceDegraded)
	const pointsRef = useRef(null)
	const wind = useMemo(() => new Vector3(), [])
	const drift = useMemo(() => new Vector3(), [])
	const particleClock = useMemo(() => ({ elapsed: 0 }), [])

	const count = performanceDegraded ? WIND_PARTICLES.countDegraded : WIND_PARTICLES.count

	const { geometry, material } = useMemo(() => {
		const maxCount = WIND_PARTICLES.count
		const r = WIND_PARTICLES.boxRadius
		const positions = new Float32Array(maxCount * 3)
		const scales = new Float32Array(maxCount)
		const seeds = new Float32Array(maxCount)
		const phases = new Float32Array(maxCount * 3)
		for (let i = 0; i < maxCount; i++) {
			positions[i * 3] = (Math.random() * 2 - 1) * r
			positions[i * 3 + 1] = (Math.random() * 2 - 1) * r
			positions[i * 3 + 2] = (Math.random() * 2 - 1) * r
			scales[i] = 0.35 + Math.pow(Math.random(), 2.2) * 1.1
			seeds[i] = Math.random()
			phases[i * 3] = Math.random() * Math.PI * 2
			phases[i * 3 + 1] = Math.random() * Math.PI * 2
			phases[i * 3 + 2] = Math.random() * Math.PI * 2
		}
		const geo = new BufferGeometry()
		geo.setAttribute('position', new BufferAttribute(positions, 3))
		geo.setAttribute('aScale', new BufferAttribute(scales, 1))
		geo.setAttribute('aSeed', new BufferAttribute(seeds, 1))
		geo.setAttribute('aPhase', new BufferAttribute(phases, 3))

		const mat = new ShaderMaterial({
			uniforms: {
				uSize: { value: WIND_PARTICLES.size * 20 },
				uPixelRatio: { value: Math.min(typeof window !== 'undefined' ? window.devicePixelRatio : 1, 2) },
				uBoxRadius: { value: r },
				uFadeStart: { value: WIND_PARTICLES.fadeStart },
				uColor: { value: new Color(WIND_PARTICLES.color) },
				uOpacity: { value: WIND_PARTICLES.opacity },
				uLight: { value: 1 },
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
	}, [drift])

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

	useFrame((_, dt) => {
		geometry.setDrawRange(0, count)
		if (!WIND_PARTICLES.enabled) return
		const clampedDt = Math.min(dt, 0.05)
		particleClock.elapsed += clampedDt
		material.uniforms.uTime.value = particleClock.elapsed

		const lighting = getLighting()
		const rain = weatherFrame.atmosphere.rain
		const windSpeed = currentWindSpeed()
		const dryGale = (1 - rain) * Math.min(1, Math.max(0, (windSpeed - 3.5) / 8.5))
		const rainWash = Math.max(0.18, 1 - rain * 0.82)
		const baseLight = Math.min(1, lighting.lightIntensity + lighting.ambientScale)
		material.uniforms.uLight.value = baseLight * rainWash
		material.uniforms.uSize.value = WIND_PARTICLES.size * 20 * (1 + dryGale * 0.28)
		material.uniforms.uOpacity.value = WIND_PARTICLES.opacity * (1 + dryGale * 0.32)
		material.uniforms.uTurbulence.value = WIND_PARTICLES.turbulence * (1 + Math.min(1.4, windSpeed * 0.11))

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
