import { Frustum, Matrix4, Sphere } from 'three'
import { surfaceCells, flush } from './cells.js'
import { smoothstep } from '../math.js'
import { buildCell, candidatesAt } from './placement.js'

function addContact(geometry, item, strength) {
	if (geometry.instanceCount >= geometry.attributes.aOrigin.count) return
	const { x, y, z, dx, dz, matrix } = item
	// On crags a flat footprint can bridge several differently sloped
	// triangles. Rely on the cast shadow and baked cavities there.
	strength *= 1 - smoothstep(0.02, 0.32, (dx * dx + dz * dz) * item.length)
	if (strength < 0.01) return
	const i = geometry.instanceCount++
	const attrs = geometry.attributes
	attrs.aOrigin.setXYZW(i, x, y, z, strength)
	if (item.profile.poses) {
		const c = Math.cos(item.angle), s = Math.sin(item.angle)
		attrs.aFootprint.setXYZW(i, c * item.length, s * item.length, -s * item.width, c * item.width)
	} else {
		attrs.aFootprint.setXYZW(i, matrix[0], matrix[2], matrix[8], matrix[10])
	}
	attrs.aSlope.setXY(i, dx, dz)
}

function addScan(geometry, item, row, fade) {
	const i = geometry.instanceCount++
	const { aTransform, aStyle } = geometry.attributes
	aTransform.array.set(item.matrix, i * 16)
	// Sink the last screenful of each size class smoothly into the substrate.
	aTransform.array[i * 16 + 13] -= (1 - fade) * item.height * 1.28
	// Rows are small exact integers. The fractional component carries the
	// height of the contact line without another instanced attribute.
	aStyle.setXYZW(i, row + item.bury, item.dry, item.cover, item.gain)
}

export function createField(profiles, noise, near, far, contact) {
	const planes = new Frustum()
	const sphere = new Sphere()
	const view = new Matrix4()
	const lastView = new Matrix4()
	const visible = []
	let lastDegraded = false
	const { tiles, refreshTiles } = surfaceCells((ix, iz, terrain, state, recycle, detail) =>
		buildCell(ix, iz, terrain, state, profiles, noise, recycle, detail))

	return function update(camera, terrain, state) {
		const { x, y, z } = camera.position
		const degraded = state.performanceDegraded
		const sea = state.waterHeight * state.terrainHeightScale
		if (!terrain.coreReady || y > Math.max(sea, terrain.getHeight(x, z)) + 500) {
			near.visible = far.visible = contact.visible = false
			near.geometry.instanceCount = far.geometry.instanceCount = contact.geometry.instanceCount = 0
			lastView.identity()
			return
		}
		const changed = refreshTiles(x, z, terrain, state)
		view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
		if (!changed && view.equals(lastView) && degraded === lastDegraded) return
		lastView.copy(view)
		lastDegraded = degraded
		planes.setFromProjectionMatrix(view)
		const rangeScale = degraded ? 0.72 : 1
		const high = near.geometry, low = far.geometry, ao = contact.geometry
		const oldCasters = high.instanceCount + low.instanceCount
		high.instanceCount = low.instanceCount = ao.instanceCount = 0
		visible.length = 0
		let highCount = 0

		for (const { cell } of tiles.values()) {
			if (!cell?.reach || !planes.intersectsBox(cell.box)) continue
			const nearest = cell.box.distanceToPoint(camera.position) / rangeScale
			if (nearest > cell.reach) continue
			for (const item of candidatesAt(cell, nearest)) {
				const dx = item.x - x, dy = item.y - y, dz = item.z - z
				const dist2 = dx * dx + dy * dy + dz * dz
				const range = item.range * rangeScale
				if (dist2 >= range * range) continue
				const dist = Math.sqrt(dist2)
				const wood = item.profile.far === null
				const hero = wood || dist < item.length * (degraded ? 10 : 15)
				sphere.center.set(item.x, item.y, item.z)
				sphere.radius = item.length + (hero ? 3 : 0.45)
				if (!planes.intersectsSphere(sphere)) continue
				item.hero = hero
				item.distance = dist
				item.size = item.length / dist
				if (hero) highCount++
				visible.push(item)
			}
		}
		// Only sort when the budgets are exceeded. Save the best silhouettes
		// for objects that occupy the largest angle in the current view.
		if (highCount > high.attributes.aStyle.count || visible.length - highCount > low.attributes.aStyle.count) {
			visible.sort((a, b) => b.size - a.size)
		}
		for (const item of visible) {
			const dist = item.distance
			const wood = item.profile.far === null
			const fade = 1 - smoothstep(0.65, 1, dist / (item.range * rangeScale))
			if (item.hero && high.instanceCount < high.attributes.aStyle.count) {
				addScan(high, item, item.profile.near, fade)
			} else if (!wood && low.instanceCount < low.attributes.aStyle.count) {
				addScan(low, item, item.profile.far, fade)
			} else continue
			if (dist < 72) {
				const strength = (wood ? 0.24 : 0.43) * fade * (1 - smoothstep(42, 72, dist))
				addContact(ao, item, strength)
			}
		}
		flush(near)
		flush(far)
		flush(contact)
		if (!degraded && changed && high.instanceCount + low.instanceCount !== oldCasters) state.invalidateShadows()
	}
}
