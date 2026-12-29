import {
	BufferAttribute, DataTexture, DynamicDrawUsage, FloatType, InstancedBufferAttribute,
	InstancedBufferGeometry, RGBAFormat,
} from 'three'

// One instanced draw per LOD, independent of species count and without
// WEBGL_multi_draw. An immutable vertex table contains two texels per corner,
// (position.xyz,u) and (normal.xyz,v). Pad shorter scans with degenerate faces.
const TABLE_WIDTH = 1024
const ROCK_COUNT = 13
const SCAN_COUNT = 19
const NEAR_TRIANGLES = 1024
const FAR_TRIANGLES = 144
const rows = triangles => Math.ceil(triangles * 6 / TABLE_WIDTH)

export function packScans(nodes) {
	const height = SCAN_COUNT * rows(NEAR_TRIANGLES) + ROCK_COUNT * rows(FAR_TRIANGLES)
	const data = new Float32Array(height * TABLE_WIDTH * 4)
	const profiles = []
	let nextRow = 0

	for (let id = 0; id < SCAN_COUNT; id++) {
		const geometry = nodes['near' + id].geometry
		geometry.computeBoundingBox()
		const { min, max } = geometry.boundingBox
		const dx = max.x - min.x, dy = max.y - min.y, dz = max.z - min.z
		const length = Math.max(dx, dz)
		const profile = { height: dy / length, width: Math.min(dx, dz) / length }
		if (id >= ROCK_COUNT) profile.poses = nodes['near' + id].userData.poses
		profiles.push(profile)

		// Both LODs use the same pivot, resting plane and orientation. Normalize
		// the longest axis to local +X so driftwood can follow the high tide line.
		function pack(geo, budget) {
			const { position: p, normal: n, uv } = geo.attributes
			const first = nextRow
			let offset = first * TABLE_WIDTH * 4
			for (const i of geo.index.array) {
				const x = (p.getX(i) - min.x) / dx - 0.5
				const z = (p.getZ(i) - min.z) / dz - 0.5
				data[offset++] = dz > dx ? z : x
				data[offset++] = (p.getY(i) - min.y) / dy
				data[offset++] = dz > dx ? -x : z
				data[offset++] = uv.getX(i)
				data[offset++] = dz > dx ? n.getZ(i) * dz : n.getX(i) * dx
				data[offset++] = n.getY(i) * dy
				data[offset++] = dz > dx ? -n.getX(i) * dx : n.getZ(i) * dz
				data[offset++] = uv.getY(i)
			}
			nextRow += rows(budget)
			return first
		}
		profile.near = pack(geometry, NEAR_TRIANGLES)
		profile.far = id < ROCK_COUNT ? pack(nodes['far' + id].geometry, FAR_TRIANGLES) : null
	}

	const table = new DataTexture(data, TABLE_WIDTH, height, RGBAFormat, FloatType)
	table.needsUpdate = true
	return { table, profiles }
}

export function instanceAttribute(geometry, name, capacity, size) {
	const attribute = new InstancedBufferAttribute(new Float32Array(capacity * size), size)
	attribute.setUsage(DynamicDrawUsage)
	geometry.setAttribute(name, attribute)
	return attribute.array
}

export function scanGeometry(near, capacity) {
	const geometry = new InstancedBufferGeometry()
	const count = (near ? NEAR_TRIANGLES : FAR_TRIANGLES) * 3
	const points = new Uint16Array(count * 3)
	for (let i = 0; i < count; i++) {
		points[i * 3] = (i * 2) % TABLE_WIDTH
		points[i * 3 + 1] = Math.floor((i * 2) / TABLE_WIDTH)
	}
	geometry.setAttribute('position', new BufferAttribute(points, 3))
	instanceAttribute(geometry, 'aTransform', capacity, 16)
	instanceAttribute(geometry, 'aStyle', capacity, 4)
	geometry.instanceCount = 0
	return geometry
}

export function contactGeometry(capacity) {
	const geometry = new InstancedBufferGeometry()
	geometry.setAttribute('position', new BufferAttribute(new Float32Array([
		-1, 0, -1, 1, 0, -1, -1, 0, 1, 1, 0, 1,
	]), 3))
	geometry.setIndex([0, 2, 1, 1, 2, 3])
	instanceAttribute(geometry, 'aOrigin', capacity, 4)
	instanceAttribute(geometry, 'aFootprint', capacity, 4)
	instanceAttribute(geometry, 'aSlope', capacity, 2)
	geometry.instanceCount = 0
	return geometry
}
