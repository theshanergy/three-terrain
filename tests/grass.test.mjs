import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { buildFlowerTuftGeometry, buildStalkTuftGeometry, buildTuftGeometry, buildGrassRingPlans, buildRingInstancedGeometry, selectRingTiles } from '../utils/grass/grassGeometry.js'

test('meadows use the original five layers and short basal blades at both quality settings', () => {
	for (const bladeSegments of [2, 3]) {
		const { rings } = buildGrassRingPlans({ patchRadius: 56, bladeSegments, count: 220000 })
		assert.deepEqual(rings.map(r => r.kind), ['meadow', 'meadow', 'meadow', 'stalks', 'flowers'])
		const spec = rings[0].tuft
		assert.equal(spec.height, 0.215)
		assert.equal(spec.basal, bladeSegments === 3 ? 14 : 9)
		const mesh = buildTuftGeometry(spec)
		for (let i = 0; i < spec.basal; i++) assert.equal(mesh.attributes.uv.getY(i * 3 + 2), 1)
		mesh.dispose()
	}
})

test('bloom centers and seed heads stay attached to the final stem vertex', () => {
	for (const seed of [9, 24, 777]) {
		for (const geometry of [buildFlowerTuftGeometry(seed), buildStalkTuftGeometry(seed)]) {
			const { position, aPlant } = geometry.attributes
			const point = i => new Vector3().fromBufferAttribute(position, i)
			let stem
			let seen = 0
			for (let i = 0; i < position.count; i++) {
				const kind = aPlant.getW(i)
				if (kind < 0) {
					stem = i
					continue
				}
				seen++
				for (let j = i; j <= i + 3; j++) assert.equal(aPlant.getZ(j), aPlant.getZ(stem))
				if (kind === 2) {
					const center = point(i).lerp(point(i + 2), 0.5)
					assert.ok(center.distanceTo(point(stem)) < 1e-6)
					assert.equal(aPlant.getX(i), aPlant.getX(stem))
				} else {
					const base = point(i).lerp(point(i + 1), 0.5)
					const tip = point(i + 2).lerp(point(i + 3), 0.5)
					assert.ok(base.lerp(tip, 0.45).distanceTo(point(stem)) < 1e-6)
				}
				i += 3
			}
			assert.ok(seen >= 5)
			geometry.dispose()
		}
	}
})

test('even a completely visible downward view fits the grass tile buffer', () => {
	const field = { tileBounds(x0, z0, x1, z1, out) { out.minY = 1; out.maxY = 10; out.maxMask = 1; return true } }
	const frustum = { intersectsBox: () => true }
	for (const plan of buildGrassRingPlans({ patchRadius: 56, bladeSegments: 3, count: 220000 }).rings) {
		const { geometry, cellsPerTile } = buildRingInstancedGeometry(plan)
		const tiles = geometry.attributes.aTile
		assert.equal(tiles.meshPerAttribute, cellsPerTile)
		for (let x = -10; x <= 20; x += 2) for (let z = -10; z <= 20; z += 2) {
			const count = selectRingTiles(x, z, plan, frustum, field, tiles, 4)
			assert.ok(count > 0 && count <= tiles.count, plan.name + ' ' + count)
		}
		geometry.dispose()
	}
})

test('tall grass moves through the same LOD rings on a climb as on a drive', () => {
	const field = { tileBounds(x0, z0, x1, z1, out) { out.minY = 1400; out.maxY = 1400; out.maxMask = 1; return true } }
	const frustum = { intersectsBox: () => true }
	for (const bladeSegments of [2, 3]) {
		const { rings } = buildGrassRingPlans({ patchRadius: 56, bladeSegments, count: 220000 })
		for (const plan of rings) {
			const { geometry } = buildRingInstancedGeometry(plan)
			const tiles = geometry.attributes.aTile
			const seen = height => selectRingTiles(0, 0, plan, frustum, field, tiles, 1400 + height)
			assert.equal(seen(plan.ring[3] + 2), 0)
			const middle = (plan.ring[1] + plan.ring[2]) / 2
			const count = seen(middle)
			let overhead = false
			for (let i = 0; i < count; i++) if (tiles.getX(i) === 0 && tiles.getY(i) === 0) overhead = true
			assert.ok(overhead)
			geometry.dispose()
		}
	}
})
