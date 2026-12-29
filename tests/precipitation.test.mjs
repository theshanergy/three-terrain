import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector2, Vector3 } from 'three'
import { createRainMotion, rainColumn, rainShelter } from '../utils/environment/precipitation.js'

test('rain extends down to the surface and fades out within the active cloud deck', () => {
	assert.equal(rainColumn(1, 1720, 3580), 1)
	assert.equal(rainColumn(1740, 1720, 3580), 1)
	assert.ok(rainColumn(2300, 1720, 3580) > rainColumn(3300, 1720, 3580))
	assert.equal(rainColumn(3580, 1720, 3580), 0)
	assert.equal(rainColumn(7000, 1720, 3580), 0)
})

test('canopy influence follows a clearing, forest density and viewer height', () => {
	const terrain = {
		coreReady: true, getHeight: () => 400,
		sampleChannel: (x, z, channel) => {
			assert.equal(channel, 3)
			return x > 0 ? 0.98 : 0
		},
	}
	const eye = new Vector3(-50, 402, 0)
	const slope = new Vector2()
	assert.equal(rainShelter(terrain, eye, 1, slope), 0)
	eye.x = -1
	const edge = rainShelter(terrain, eye, 1, slope)
	assert.ok(edge > 0 && edge < 0.5)
	assert.ok(slope.x > 0)
	assert.equal(slope.y, 0)
	assert.equal(rainShelter(terrain, eye, 0, slope), 0)
	assert.equal(slope.length(), 0)
	eye.x = 50
	const dense = rainShelter(terrain, eye, 1, slope)
	assert.equal(dense, 1)
	assert.equal(slope.length(), 0)
	assert.equal(rainShelter(terrain, eye, 0.25, slope), dense / 4)
	eye.y = 418
	assert.ok(rainShelter(terrain, eye, 1, slope) < dense)
	eye.y = 428
	assert.equal(rainShelter(terrain, eye, 1, slope), 0)
})

test('a drop follows its wind and descent independent of frame rate and a moving observer', () => {
	const direction = new Vector2(0.8, -0.6)
	const eye = new Vector3(262144, 1720, -261903)
	const start = eye.clone()
	const motion = createRainMotion()
	const coarse = createRainMotion()
	const rate = new Vector3(53, -3, 120)
	const time = 27095
	motion.update(eye, time, direction, 6)
	coarse.update(eye, time, direction, 6)
	const initial = motion.phases.map(p => p.clone())
	for (let i = 1; i <= 60; i++) {
		eye.copy(start).addScaledVector(rate, i / 60)
		motion.update(eye, time + i / 60, direction, 6)
		if (i % 6 === 0) coarse.update(eye, time + i / 60, direction, 6)
	}
	for (let i = 0; i < initial.length; i++) {
		const v = motion.velocities[i]
		assert.ok(v.y < -4 && v.y > -10)
		for (const axis of ['x', 'y', 'z']) {
			const phase = motion.phases[i][axis]
			const predicted = initial[i][axis] + (v[axis] - rate[axis]) / initial[i].w
			assert.ok(Math.abs(phase - predicted - Math.round(phase - predicted)) < 1e-10)
			assert.ok(Math.abs(phase - coarse.phases[i][axis]) < 1e-10)
			assert.ok(Math.abs(phase) <= 1)
		}
	}
	assert.ok(rate.distanceTo(motion.observer) < 1e-6)
	eye.x += 16000
	motion.update(eye, time + 1.02, direction, 6)
	assert.equal(motion.observer.length(), 0)
})

test('a wind change bends trajectories without relocating the rain volume', () => {
	const motion = createRainMotion()
	const eye = new Vector3(251800, 402, -202901)
	const wind = new Vector2(1, 0)
	motion.update(eye, 60000, wind, 6)
	for (let i = 1; i <= 240; i++) motion.update(eye, 60000 + i / 60, wind, 6)
	const start = motion.phases.map(p => p.clone())
	wind.set(0, 1)
	motion.update(eye, 60004 + 1 / 60, wind, 8)
	motion.phases.forEach((phase, i) => {
		assert.equal(phase.x, start[i].x)
		const dz = (phase.z - start[i].z) * phase.w
		assert.ok(Math.abs(dz - motion.velocities[i].z / 60) < 1e-8)
	})
	assert.equal(motion.observer.length(), 0)
})
