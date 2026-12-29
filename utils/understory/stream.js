import { Frustum, Matrix4, Quaternion, Sphere, Vector3 } from 'three'
import { smoothstep } from '../math.js'
import { flush, surfaceCells } from '../groundDetail/cells.js'
import { growCell } from './placement.js'

function append(geometry, plant, rangeScale) {
	const { aRoot, aHabit, aGrowth } = geometry.attributes
	const i = geometry.instanceCount++
	aRoot.setXYZW(i, plant.x, plant.y, plant.z, plant.size)
	aHabit.setXYZW(i, plant.cos, plant.sin, plant.dx, plant.dz)
	aGrowth.setXYZW(i, plant.panel + plant.color * 0.98, plant.aspect, plant.shade, plant.range * rangeScale)
}

function contact(geometry, item, scale) {
	const { aOrigin, aFootprint, aSlope } = geometry.attributes
	if (geometry.instanceCount >= aOrigin.count) return
	const { x, y, z, dx, dz, size } = item
	const i = geometry.instanceCount++
	const w = size * 0.94 * item.aspect
	aOrigin.setXYZW(i, x, y, z, scale * 0.41)
	aFootprint.setXYZW(i, w, 0, 0, w)
	aSlope.setXY(i, dx, dz)
}

export function createUnderstory(near, far, shadows) {
	const { tiles, refreshTiles } = surfaceCells(growCell)
	const meshes = [near, far, shadows]
	const lastPosition = new Vector3(Infinity, Infinity, Infinity)
	const lastRotation = new Quaternion()
	const view = new Matrix4(), planes = new Frustum(), sphere = new Sphere()
	const candidates = []
	let lastDegraded, zoom

	return function update(camera, terrain, state) {
		const { x, y, z } = camera.position
		const degraded = state.performanceDegraded
		const height = Math.max(state.waterHeight * state.terrainHeightScale, terrain.getHeight(x, z))
		if (!terrain.coreReady || state.vegetationDensity <= 0 || y - height > 405) {
			for (const mesh of meshes) {
				mesh.visible = false
				mesh.geometry.instanceCount = 0
			}
			lastPosition.x = Infinity
			return
		}
		const changed = refreshTiles(x, z, terrain, state, state.vegetationDensity)
		// Keep a guard band around the frustum. Most frames need no CPU
		// population work or buffer transfer, even when walking and panning.
		const projection = camera.projectionMatrix.elements[0]
		if (!changed && degraded === lastDegraded && projection === zoom &&
			lastPosition.distanceToSquared(camera.position) < 1.44 &&
			Math.abs(lastRotation.dot(camera.quaternion)) > 0.99972) return
		lastDegraded = degraded
		zoom = projection
		lastRotation.copy(camera.quaternion)
		lastPosition.copy(camera.position)

		view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
		planes.setFromProjectionMatrix(view)
		for (const plane of planes.planes) plane.constant += 3.5
		const scale = degraded ? 0.68 : 1
		candidates.length = 0
		for (const mesh of meshes) mesh.geometry.instanceCount = 0
		for (const { cell } of tiles.values()) {
			if (!cell?.reach || !planes.intersectsBox(cell.box)) continue
			const closest = (cell.box.distanceToPoint(camera.position) - 2) / scale
			if (closest > cell.reach) continue
			for (const item of closest > 85 ? cell.tall : cell.items) {
				const dx = item.x - x, dy = item.y - y, dz = item.z - z
				const d2 = dx * dx + dy * dy + dz * dz
				const limit = item.range * scale + 1.5
				if (d2 > limit * limit) continue
				const distance = Math.sqrt(d2)
				sphere.center.set(item.x, item.y, item.z)
				sphere.radius = item.size * 1.68 + distance * 0.06
				if (!planes.intersectsSphere(sphere)) continue
				item.distance = distance
				item.angle = item.size / Math.max(0.01, distance)
				candidates.push(item)
			}
		}

		const detail = degraded ? 1 / 14 : 1 / 25
		const high = near.geometry, low = far.geometry
		// Preserve the biggest silhouettes when dense plants exceed a budget.
		if (candidates.length > low.attributes.aRoot.count) candidates.sort((a, b) => b.angle - a.angle)
		for (const item of candidates) {
			if (item.angle > detail && high.instanceCount < high.attributes.aRoot.count) append(high, item, scale)
			else if (low.instanceCount < low.attributes.aRoot.count) append(low, item, scale)
			else continue
			const range = Math.min(58, item.range * 0.84) * scale
			if (item.distance < range) {
				contact(shadows.geometry, item, 1 - smoothstep(0.55 * range, range, item.distance))
			}
		}
		for (const mesh of meshes) flush(mesh)
		if (!degraded && changed && near.visible) state.invalidateShadows()
	}
}
