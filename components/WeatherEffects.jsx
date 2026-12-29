import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import {
	AdditiveBlending,
	BufferAttribute,
	BufferGeometry,
	DoubleSide,
	DynamicDrawUsage,
	InstancedBufferGeometry,
	InstancedBufferAttribute,
	InstancedInterleavedBuffer,
	InterleavedBufferAttribute,
	LineBasicMaterial,
	LineSegments,
	Mesh,
	ShaderMaterial,
	Vector2,
	Vector3,
} from 'three'

import { WEATHER_PARTICLES, CLOUDS, RAIN_CLOUD_BASE_DROP } from '../config/environment'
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
import { createRainMotion, rainColumn, rainShelter } from '../utils/environment/precipitation'
import streak from '../shaders/weather/streak.glsl?raw'
import curtain from '../shaders/weather/curtain.vert.glsl?raw'
import ground from '../shaders/weather/ground.vert.glsl?raw'
import drop from '../shaders/weather/drop.frag.glsl?raw'

/**
 * Wind-driven rain, throughfall, surface impacts and forked lightning.
 * All precipitation shares one exposure model and two instanced draws.
 */

const FALL_TIME = 0.6
const PATCH_RADIUS = 14.5
const MAX_SPAWN_PER_FRAME = 56
const DROP_STRIDE = 10

function makeQuad() {
	const geometry = new InstancedBufferGeometry()
	geometry.setAttribute(
		'position',
		new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3),
	)
	geometry.setIndex([0, 1, 2, 1, 3, 2])

	return geometry
}

function createGroundRain(capacity, uniforms, random) {
	const geometry = makeQuad()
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
	const relative = new Vector2()
	const radius = { value: PATCH_RADIUS }
	const clock = { value: 0 }
	const material = new ShaderMaterial({
		defines: { GROUND_RAIN: true, FALL_TIME: FALL_TIME.toFixed(2) },
		uniforms: { ...uniforms, uOrigin: { value: relative }, uRadius: radius, uDropTime: clock },
		vertexShader: ground.replace('%%STREAK%%', streak),
		fragmentShader: drop,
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
	let limit = 0
	let revision = -1
	let lastBirth = -Infinity
	let epoch = 0

	return {
		mesh,
		update(camera, time, intensity, terrain, waterLevel, activeCapacity, windSpeed) {
			const dt = Math.min(0.1, Math.max(0, time - lastTime))
			lastTime = time
			const wet = intensity > 0.02 && terrain.coreReady && camera.y > waterLevel
			const clearance = wet ? camera.y - Math.max(terrain.getHeight(camera.x, camera.z), waterLevel) : Infinity
			const nearTerrain = clearance < 13
			mesh.visible = wet && (nearTerrain || time < lastBirth + FALL_TIME + 0.48)
			if (!mesh.visible && geometry.instanceCount === 0) return
			if (!mesh.visible || revision !== terrain.paramsVersion || activeCapacity !== limit) {
				owed = cursor = geometry.instanceCount = 0
				drops.clearUpdateRanges()
				lastBirth = -Infinity
				origin.set(camera.x, camera.z)
				epoch = time
				revision = terrain.paramsVersion
				limit = Math.min(capacity, activeCapacity)
			}
			relative.set(camera.x - origin.x, camera.z - origin.y)
			// Rebase live impacts instead of clearing the pool every few
			// seconds on a drive. Local metres and seconds retain precision.
			if (relative.lengthSq() > 512 ** 2 || time - epoch > 64) {
				for (let i = 0; i < geometry.instanceCount; i++) {
					landing.setX(i, landing.getX(i) - relative.x)
					landing.setZ(i, landing.getZ(i) - relative.y)
					landing.setW(i, landing.getW(i) - (time - epoch))
				}
				drops.clearUpdateRanges()
				drops.addUpdateRange(0, geometry.instanceCount * DROP_STRIDE)
				drops.needsUpdate = true
				origin.set(camera.x, camera.z)
				relative.set(0, 0)
				epoch = time
			}
			clock.value = time - epoch
			// Concentrate impacts near boots at walking height. On the move,
			// aim for where the observer will be when the drops arrive.
			radius.value = Math.min(PATCH_RADIUS, 6.2 + 1.2 * Math.max(0, clearance))
			if (!nearTerrain || dt <= 0) return

			owed += dt * limit * (0.22 + intensity * 0.55)
			const births = Math.min(MAX_SPAWN_PER_FRAME, Math.floor(owed))
			owed -= births
			if (!births) return
			if (cursor >= limit) cursor = 0
			const first = cursor
			let added = 0
			const eps = 1.5
			const observer = uniforms.uObserver.value

			for (let i = 0; i < births; i++) {
				const delay = FALL_TIME - dt * (i / births)
				const theta = random() * Math.PI * 2
				const r = radius.value * Math.pow(random(), 0.70)
				const x = camera.x + observer.x * delay + Math.cos(theta) * r
				const z = camera.z + observer.z * delay + Math.sin(theta) * r
				const groundH = terrain.getHeight(x, z)
				const surface = terrain.getWaterHeight(x, z)
				const onWater = surface > groundH + 0.08
				const hitY = onWater ? surface : groundH
				if (Math.abs(camera.y - hitY) > 18) continue

				let dx = 0
				let dz = 0
				let up = 1
				if (!onWater) {
					dx = (terrain.getHeight(x + eps, z) - terrain.getHeight(x - eps, z)) / (2 * eps)
					dz = (terrain.getHeight(x, z + eps) - terrain.getHeight(x, z - eps)) / (2 * eps)
					up = 1 / Math.hypot(dx, 1, dz)
				}

				const seed = random()
				const wind = windSpeed * (0.82 - seed * 0.22) * (1 - uniforms.uShelter.value * 0.64)
				const pool = onWater ? 0.96 : puddleCoverageAt(up, x, z) * (0.78 - 0.63 * uniforms.uShelter.value)
				landing.setXYZW(cursor, x - origin.x, hitY, z - origin.y, clock.value + delay)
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
		},
		dispose() {
			geometry.dispose()
			material.dispose()
		},
	}
}

function createPrecipitation(count, groundCount, seed) {
	const random = createSeededRandom(seed ^ 0x57a2d84d)
	const motion = createRainMotion()
	const shared = {
		...weatherUniforms,
		uDaylight: { value: 1 },
		uPixelAngle: { value: 0.001 },
		uObserver: { value: motion.observer },
		uShelter: { value: 0 },
		uCanopySlope: { value: new Vector2() },
		uExposure: { value: 1 },
	}
	const groundRain = groundCount > 0 ? createGroundRain(groundCount, shared, random) : null
	const rainGeometry = makeQuad()
	const phases = new Float32Array(count * 4)
	for (let i = 0; i < phases.length; ++i) phases[i] = random()
	rainGeometry.setAttribute('aPhase', new InstancedBufferAttribute(phases, 4))
	const rainMaterial = new ShaderMaterial({
		uniforms: {
			...shared,
			uOffsets: { value: motion.phases },
			uVelocities: { value: motion.velocities },
			uWindFrame: windFrameUniform,
			uWindTime: windUniforms.uWindTime,
			uWindTravel: windUniforms.uWindTravel,
			uWindStrength: windUniforms.uWindStrength,
		},
		vertexShader: curtain.replace('%%SQUALL%%', TREE_SQUALL_GLSL).replace('%%STREAK%%', streak),
		fragmentShader: drop,
		transparent: true, depthWrite: false, side: DoubleSide, forceSinglePass: true,
	})
	const rain = new Mesh(rainGeometry, rainMaterial)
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
		update(camera, pixelHeight, terrain, settings) {
			const { waterHeight, terrainHeightScale, performanceDegraded, vegetationEnabled, vegetationDensity } = settings
			const waterLevel = waterHeight * terrainHeightScale
			const cameraPos = camera.position
			const { atmosphere, flash, strike, strikeX, strikeZ, strikeSheet, time } = weatherFrame
			const activeRain = performanceDegraded ? WEATHER_PARTICLES.rainCountDegraded : count
			const activeGround = performanceDegraded ? WEATHER_PARTICLES.groundRainCountDegraded : groundCount
			const column = rainColumn(
				cameraPos.y - waterLevel,
				CLOUDS.baseAltitude - atmosphere.rain * RAIN_CLOUD_BASE_DROP,
				CLOUDS.topAltitude - atmosphere.rain * CLOUDS.rainTopDrop,
			)
			const intensity = atmosphere.rain * column
			rain.visible = intensity > 0.01 && cameraPos.y > waterLevel
			let wind = 0
			if (rain.visible) {
				const shelter = rainShelter(terrain, cameraPos, vegetationEnabled ? vegetationDensity : 0, shared.uCanopySlope.value)
				wind = windSpeedAt(currentWindTime()) * (1 - shelter * 0.44)
				motion.update(cameraPos, time, windDirection, wind)
				shared.uPixelAngle.value = 2 / Math.max(1, pixelHeight * camera.projectionMatrix.elements[5])
				shared.uDaylight.value = daylightLevel()
				shared.uShelter.value = shelter
				shared.uExposure.value = column
				rainGeometry.instanceCount = Math.floor(activeRain * Math.sqrt(intensity))
			}
			const surface = intensity > 0.02 ? terrain.getWaterHeight(cameraPos.x, cameraPos.z) : waterLevel
			groundRain?.update(cameraPos, time, intensity, terrain, surface, activeGround, wind)

			bolt.visible = !strikeSheet && flash > 0.05 && strike !== 0
			if (bolt.visible && (strike !== lastStrike || strikeX !== lastStrikeX || strikeZ !== lastStrikeZ)) {
				lastStrike = strike
				lastStrikeX = strikeX
				lastStrikeZ = strikeZ
				const random = createSeededRandom(strike)
				const groundY = Math.max(terrain.getHeight(strikeX, strikeZ), terrain.getWaterHeight(strikeX, strikeZ))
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
	const seed = useTerrainStore(state => state.worldSeed)
	const particles = useMemo(
		() => createPrecipitation(WEATHER_PARTICLES.rainCount, WEATHER_PARTICLES.groundRainCount, seed),
		[seed],
	)

	useEffect(() => () => particles.dispose(), [particles])

	useFrame(({ camera, gl }) => {
		particles.update(camera, gl.domElement.height, terrain, useTerrainStore.getState())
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
