import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import {
	AdditiveBlending,
	BufferAttribute,
	BufferGeometry,
	DoubleSide,
	DynamicDrawUsage,
	InstancedBufferGeometry,
	InstancedInterleavedBuffer,
	InterleavedBufferAttribute,
	LineBasicMaterial,
	LineSegments,
	Mesh,
	ShaderMaterial,
	Vector2,
	Vector3,
} from 'three'

import { WEATHER_PARTICLES } from '../config/environment'
import { NO_REFLECTION_LAYER } from '../config/renderer'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { daylightLevel, weatherFrame } from '../store/environmentStore'
import { createSeededRandom } from '../utils/seededRandom'
import {
	currentWindTime,
	TREE_SQUALL_GLSL,
	windDirection,
	windFrameUniform,
	windSpeedAt,
	windUniforms,
} from '../utils/environment/windField'
import { puddleCoverageAt, weatherUniforms } from '../utils/environment/weatherUniforms'

/**
 * Rain curtain streaks, ballistic ground/water raindrop splash rings, and
 * forked 3D lightning bolts (direct port of offroadearth WeatherEffects.tsx + groundRain.ts).
 */

const FALL_TIME = 0.6
const PATCH_RADIUS = 14.5
const MAX_SPAWN_PER_FRAME = 56
const DROP_STRIDE = 10

function createGroundRain(capacity, daylight) {
	const geometry = new InstancedBufferGeometry()
	geometry.setAttribute(
		'position',
		new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3),
	)
	geometry.setIndex([0, 1, 2, 1, 3, 2])

	const drops = new InstancedInterleavedBuffer(new Float32Array(capacity * DROP_STRIDE), DROP_STRIDE).setUsage(
		DynamicDrawUsage,
	)
	drops.onUpload(() => drops.clearUpdateRanges())
	const landing = new InterleavedBufferAttribute(drops, 4, 0)
	const style = new InterleavedBufferAttribute(drops, 4, 4)
	const slope = new InterleavedBufferAttribute(drops, 2, 8)
	geometry.setAttribute('aLanding', landing)
	geometry.setAttribute('aDropStyle', style)
	geometry.setAttribute('aGroundSlope', slope)
	geometry.instanceCount = 0

	const origin = new Vector2()
	const material = new ShaderMaterial({
		uniforms: {
			...weatherUniforms,
			uGroundRainOrigin: { value: origin },
			uDaylight: daylight,
		},
		vertexShader: /* glsl */ `
			attribute vec4 aLanding;
			attribute vec4 aDropStyle;
			attribute vec2 aGroundSlope;
			uniform vec2 uGroundRainOrigin;
			uniform float uWeatherTime;
			uniform float uRain;
			uniform float uWetRoad;
			varying vec2 vShape;
			varying float vOpacity;
			varying float vAge;
			varying float vPool;

			void main() {
				float age = uWeatherTime - aLanding.w;
				float seed = aDropStyle.z;
				float pool = aDropStyle.w * smoothstep(0.05, 0.5, uWetRoad);
				float ringLife = mix(0.135, 0.48, pool);
				vec3 hit = aLanding.xyz + vec3(uGroundRainOrigin.x, 0.0, uGroundRainOrigin.y);
				float rangeFade = 1.0 - smoothstep(10.0, 15.0, length(hit.xz - cameraPosition.xz));
				vAge = age;
				vShape = position.xy;
				vPool = pool;
				vOpacity = 0.0;
				if (age < -${FALL_TIME.toFixed(2)} || age > ringLife || rangeFade <= 0.0) {
					gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
					return;
				}

				if (age < 0.0) {
					vec3 velocity = vec3(aDropStyle.x, -mix(13.0, 22.0, seed), aDropStyle.y);
					float tail = vShape.y * 0.5 + 0.5;
					vec3 p = hit + velocity * (age - tail * mix(0.015, 0.032, seed));
					vec3 viewVelocity = (viewMatrix * vec4(velocity, 0.0)).xyz;
					vec2 across = normalize(vec2(-viewVelocity.y, viewVelocity.x) + vec2(1e-5));
					vec4 view = viewMatrix * vec4(p, 1.0);
					view.xy += across * vShape.x * mix(0.005, 0.012, seed) * max(0.75, -view.z * 0.055);
					float life = smoothstep(-${FALL_TIME.toFixed(2)}, -${(FALL_TIME - 0.13).toFixed(2)}, age);
					float lensFade = smoothstep(1.3, 3.0, -view.z);
					vOpacity = life * lensFade * rangeFade * (0.18 + 0.24 * uRain);
					gl_Position = projectionMatrix * view;
				} else {
					float phase = age / ringLife;
					float radius = mix(0.024, mix(0.085, 0.23, pool), phase);
					vec2 offset = vShape * radius;
					vec3 p = hit + vec3(offset.x, 0.017 + dot(offset, aGroundSlope), offset.y);
					vOpacity = (1.0 - phase) * rangeFade * mix(0.18, 0.53, pool);
					gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
				}
			}
		`,
		fragmentShader: /* glsl */ `
			uniform float uDaylight;
			uniform float uWeatherFlash;
			varying vec2 vShape;
			varying float vOpacity;
			varying float vAge;
			varying float vPool;
			void main() {
				float shape;
				if (vAge < 0.0) {
					float tail = vShape.y * 0.5 + 0.5;
					shape = exp(-vShape.x * vShape.x * 4.8) * (1.0 - smoothstep(0.08, 1.0, tail));
				} else {
					float d = length(vShape);
					float aa = clamp(fwidth(d) * 0.66, 0.025, 0.21);
					float rim = 1.0 - smoothstep(0.045, 0.045 + aa, abs(d - 0.74));
					float inner = 1.0 - smoothstep(0.03, 0.03 + aa, abs(d - 0.47));
					shape = rim + inner * vPool * 0.42;
				}
				float light = 0.10 + uDaylight * 0.69;
				vec3 flashColor = vec3(0.76, 0.86, 1.0) * (uWeatherFlash * 1.2);
				gl_FragColor = vec4(vec3(0.54, 0.63, 0.71) * light + flashColor, vOpacity * shape);
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}
		`,
		transparent: true,
		depthWrite: false,
		side: DoubleSide,
		forceSinglePass: true,
	})

	const mesh = new Mesh(geometry, material)
	mesh.name = 'WeatherGroundRain'
	mesh.layers.set(NO_REFLECTION_LAYER)
	mesh.frustumCulled = false
	mesh.visible = false
	mesh.renderOrder = 12

	let cursor = 0
	let owed = 0
	let lastTime = 0
	let resetX = Infinity
	let resetZ = 0
	let lastBirth = -Infinity

	return {
		mesh,
		update(camera, time, intensity, terrain, waterLevel, activeCapacity) {
			const limit = Math.min(capacity, activeCapacity)
			const dt = Math.min(0.1, Math.max(0, time - lastTime))
			lastTime = time
			const aboveWater = camera.y > waterLevel
			const camGround = Math.max(terrain.getHeight(camera.x, camera.z), waterLevel)
			const nearTerrain = aboveWater && intensity > 0.02 && Math.abs(camera.y - camGround) < 18
			mesh.visible = intensity > 0.02 && aboveWater && (nearTerrain || time < lastBirth + FALL_TIME + 0.48)
			if (!mesh.visible && geometry.instanceCount === 0) return false
			if (!mesh.visible || Math.hypot(camera.x - resetX, camera.z - resetZ) > 80) {
				owed = cursor = geometry.instanceCount = 0
				drops.clearUpdateRanges()
				lastBirth = -Infinity
				origin.set(camera.x, camera.z)
				resetX = camera.x
				resetZ = camera.z
			}
			if (!nearTerrain || dt <= 0) return nearTerrain

			owed += dt * limit * (0.22 + intensity * 0.55)
			const births = Math.min(MAX_SPAWN_PER_FRAME, Math.floor(owed))
			owed -= births
			if (!births) return nearTerrain

			const windSpeed = windSpeedAt(currentWindTime())
			if (cursor >= limit) cursor = 0
			const first = cursor
			let added = 0
			const eps = 1.5

			for (let i = 0; i < births; i++) {
				const theta = Math.random() * Math.PI * 2
				const r = PATCH_RADIUS * Math.pow(Math.random(), 0.64)
				const x = camera.x + Math.cos(theta) * r
				const z = camera.z + Math.sin(theta) * r
				const groundH = terrain.getHeight(x, z)
				const onWater = waterLevel > groundH + 0.08
				const hitY = onWater ? waterLevel : groundH
				if (Math.abs(camera.y - hitY) > 18) continue

				let dx = 0
				let dz = 0
				let up = 1
				if (!onWater) {
					dx = (terrain.getHeight(x + eps, z) - terrain.getHeight(x - eps, z)) / (2 * eps)
					dz = (terrain.getHeight(x, z + eps) - terrain.getHeight(x, z - eps)) / (2 * eps)
					up = 1 / Math.hypot(dx, 1, dz)
				}

				const seed = Math.random()
				const wind = windSpeed * (0.78 + seed * 0.36)
				const pool = onWater ? 0.96 : puddleCoverageAt(up, x, z) * 0.78
				landing.setXYZW(cursor, x - origin.x, hitY, z - origin.y, time + FALL_TIME - dt * (i / births))
				style.setXYZW(cursor, windDirection.x * wind, windDirection.y * wind, seed, pool)
				slope.setXY(cursor, dx, dz)
				cursor = (cursor + 1) % limit
				added++
			}

			if (added) {
				lastBirth = time
				geometry.instanceCount = Math.min(limit, geometry.instanceCount + added)
				const contiguous = Math.min(added, limit - first)
				drops.addUpdateRange(first * DROP_STRIDE, contiguous * DROP_STRIDE)
				if (added > contiguous) drops.addUpdateRange(0, (added - contiguous) * DROP_STRIDE)
				drops.needsUpdate = true
			}
			return nearTerrain
		},
		dispose() {
			geometry.dispose()
			material.dispose()
		},
	}
}

function createPrecipitation(count, groundCount) {
	const daylight = { value: 1 }
	const groundRain = groundCount > 0 ? createGroundRain(groundCount, daylight) : null

	const positions = new Float32Array(count * 6)
	for (let i = 0; i < positions.length; i += 6) {
		for (let axis = 0; axis < 3; axis++) {
			positions[i + axis] = positions[i + axis + 3] = Math.random()
		}
	}
	const rainGeometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3))
	const rainMaterial = new ShaderMaterial({
		uniforms: {
			...weatherUniforms,
			uWindFrame: windFrameUniform,
			uWindTime: windUniforms.uWindTime,
			uWindTravel: windUniforms.uWindTravel,
			uWindStrength: windUniforms.uWindStrength,
			uWindGust: windUniforms.uWindGust,
			uWindDir: windUniforms.uWindDir,
			uDaylight: daylight,
			uGroundRain: { value: 0 },
		},
		vertexShader: /* glsl */ `
			uniform vec3 uWindFrame;
			uniform float uWeatherTime;
			uniform float uRain;
			uniform float uGroundRain;
			uniform float uWindTime;
			uniform vec2 uWindTravel;
			uniform float uWindStrength;
			uniform float uWindGust;
			uniform vec2 uWindDir;
			varying float vOpacity;
			${TREE_SQUALL_GLSL}

			vec3 dropHash(float id) {
				vec3 p = fract(vec3(id) * vec3(0.1031, 0.1030, 0.0973));
				p += dot(p, p.yzx + 33.33);
				return fract((p.xxy + p.yzz) * p.zyx);
			}

			void main() {
				vec3 extent = vec3(44.0, 30.0, 44.0);
				vec3 h = dropHash(floor(float(gl_VertexID) * 0.5) + 1.0);
				float fall = mix(15.0, 26.0, h.x);
				float windFactor = mix(0.76, 1.06, h.y);
				vec3 drift = vec3(uWindTravel.x * 0.90 * windFactor, -uWeatherTime * fall, uWindTravel.y * 0.90 * windFactor);
				vec3 local = mod(position * extent + drift - cameraPosition + extent * 0.5, extent) - extent * 0.5;
				vec3 worldBase = cameraPosition + local;
				float squall = treeWindSquall(worldBase.xz * uWindFrame.z + uWindFrame.xy);
				float windEnergy = smoothstep(2.5, 11.0, uWindStrength);
				float curtain = mix(1.0, 0.45 + 0.95 * squall * squall, windEnergy * (0.45 + 0.55 * uRain));

				float tail = float(gl_VertexID % 2);
				float streakLength = mix(0.28, 0.96, h.y) * (0.72 + uRain * 0.52);
				float localWind = uWindStrength * uWindGust * (0.82 + 0.36 * squall) * windFactor;
				float slant = clamp(localWind * 0.90 / fall, 0.0, 1.55);
				vec3 streak = vec3(-uWindDir.x * slant, 1.0, -uWindDir.y * slant) * streakLength;
				vec3 dropPos = worldBase + tail * streak;
				float d = length(local);
				float nearFade = mix(smoothstep(0.6, 2.2, d), smoothstep(1.8, 5.2, d), uGroundRain);
				vOpacity = nearFade * (1.0 - smoothstep(15.5, 22.0, d))
					* (1.0 - smoothstep(11.5, 15.0, abs(local.y))) * mix(0.35, 1.0, h.z) * curtain * (1.0 - tail * 0.92);
				gl_Position = projectionMatrix * viewMatrix * vec4(dropPos, 1.0);
			}
		`,
		fragmentShader: /* glsl */ `
			uniform float uDaylight;
			uniform float uRain;
			uniform float uWeatherFlash;
			varying float vOpacity;
			void main() {
				vec3 baseShade = vec3(0.58, 0.65, 0.72) * (0.10 + uDaylight * 0.69);
				vec3 flashShade = vec3(0.76, 0.86, 1.0) * (uWeatherFlash * 1.35);
				gl_FragColor = vec4(baseShade + flashShade, min(1.0, vOpacity * (0.15 + uRain * 0.52)));
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}
		`,
		transparent: true,
		depthWrite: false,
	})
	const rain = new LineSegments(rainGeometry, rainMaterial)
	rain.name = 'WeatherPrecipitation'
	rain.layers.set(NO_REFLECTION_LAYER)
	rain.visible = false
	rain.frustumCulled = false
	rain.renderOrder = 12

	const boltPoints = new Float32Array(44 * 6)
	const boltGeometry = new BufferGeometry().setAttribute('position', new BufferAttribute(boltPoints, 3))
	const boltMaterial = new LineBasicMaterial({
		color: 0xd4e4ff,
		transparent: true,
		blending: AdditiveBlending,
		depthWrite: false,
		toneMapped: false,
	})
	const bolt = new LineSegments(boltGeometry, boltMaterial)
	bolt.name = 'WeatherLightning'
	bolt.layers.set(NO_REFLECTION_LAYER)
	bolt.visible = false
	bolt.frustumCulled = false
	bolt.renderOrder = 11

	let lastStrike = 0
	let lastStrikeX = NaN
	let lastStrikeZ = NaN
	const base = new Vector3()

	return {
		rain,
		bolt,
		groundRain: groundRain?.mesh ?? null,
		update(cameraPos, terrain, waterLevel, degraded) {
			const { atmosphere, flash, strike, strikeX, strikeZ, strikeSheet } = weatherFrame
			const exposed = cameraPos.y > waterLevel
			rain.visible = atmosphere.rain > 0.01 && exposed
			const activeRain = degraded ? WEATHER_PARTICLES.rainCountDegraded : count
			const activeGround = degraded ? WEATHER_PARTICLES.groundRainCountDegraded : groundCount
			const nearGround = groundRain
				? groundRain.update(cameraPos, weatherFrame.time, atmosphere.rain, terrain, waterLevel, activeGround)
				: false

			if (rain.visible) {
				daylight.value = daylightLevel()
				rainMaterial.uniforms.uGroundRain.value = Number(nearGround)
				rainGeometry.setDrawRange(0, Math.floor(activeRain * Math.sqrt(atmosphere.rain)) * 2)
			}

			bolt.visible = !strikeSheet && flash > 0.05 && strike !== 0
			if (bolt.visible && (strike !== lastStrike || strikeX !== lastStrikeX || strikeZ !== lastStrikeZ)) {
				lastStrike = strike
				lastStrikeX = strikeX
				lastStrikeZ = strikeZ
				const random = createSeededRandom(strike)
				const groundY = Math.max(terrain.getHeight(strikeX, strikeZ), waterLevel)
				base.set(strikeX, groundY - 4, strikeZ)
				bolt.position.copy(base)
				const altASL = Math.max(0, groundY - waterLevel)
				const topY = Math.max(580, 920 - altASL * 0.25)
				const steps = 20
				const dy = topY / steps
				let x = (random() - 0.5) * 80
				let z = (random() - 0.5) * 80
				let j = 0
				for (let i = 0; i < steps; i++) {
					const y = topY - i * dy
					const t = (i + 1) / steps
					const spread = (1 - t * 0.55) * 68
					const nx = i === steps - 1 ? 0 : x + (random() - 0.5) * spread
					const nz = i === steps - 1 ? 0 : z + (random() - 0.5) * spread
					boltPoints.set([x, y, z, nx, y - dy, nz], j)
					j += 6
					if (i >= 2 && i <= 14 && (i % 3 === 1 || random() < 0.24) && j + 12 <= boltPoints.length) {
						const bAngle = random() * Math.PI * 2
						const bReach = 55 + random() * 95
						const bx = nx + Math.cos(bAngle) * bReach
						const bz = nz + Math.sin(bAngle) * bReach
						const by = y - dy - (45 + random() * 65)
						boltPoints.set([nx, y - dy, nz, bx, by, bz], j)
						j += 6
						if (j + 6 <= boltPoints.length && random() < 0.55) {
							const subAngle = bAngle + (random() - 0.5) * 1.1
							const subReach = 30 + random() * 55
							boltPoints.set(
								[bx, by, bz, bx + Math.cos(subAngle) * subReach, by - (35 + random() * 50), bz + Math.sin(subAngle) * subReach],
								j,
							)
							j += 6
						}
					}
					x = nx
					z = nz
				}
				boltGeometry.setDrawRange(0, j / 3)
				boltGeometry.attributes.position.needsUpdate = true
			}
			boltMaterial.opacity = Math.min(1, flash * 1.15)
		},
		dispose() {
			groundRain?.dispose()
			rainGeometry.dispose()
			rainMaterial.dispose()
			boltGeometry.dispose()
			boltMaterial.dispose()
		},
	}
}

const WeatherEffects = () => {
	const terrain = useTerrainContext()
	const particles = useMemo(
		() => createPrecipitation(WEATHER_PARTICLES.rainCount, WEATHER_PARTICLES.groundRainCount),
		[],
	)

	useEffect(() => () => particles.dispose(), [particles])

	useFrame(({ camera }) => {
		const { waterHeight, terrainHeightScale, performanceDegraded } = useTerrainStore.getState()
		particles.update(camera.position, terrain, waterHeight * terrainHeightScale, performanceDegraded)
	})

	return (
		<>
			<primitive object={particles.rain} />
			{particles.groundRain && <primitive object={particles.groundRain} />}
			<primitive object={particles.bolt} />
		</>
	)
}

export default WeatherEffects
