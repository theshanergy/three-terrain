import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'

// Snapshot the supplied GLB in its spread-wing bind pose. Its wing joints
// are articulated by the vertex shader, so all birds share one mesh and no
// per-bird bone palette or mixer is needed. The last primitive is the feet.
export function hawkGeometry(scene) {
	scene.updateMatrixWorld(true)
	const body = scene.getObjectByName('Object_35')
	const feet = scene.getObjectByName('Object_5')
	const p = new Vector3()
	const positions = [], uv = [], indices = []
	for (const part of [body, feet]) {
		const base = positions.length / 3
		const { attributes, index } = part.geometry
		for (let i = 0; i < attributes.position.count; ++i) {
			part.getVertexPosition(i, p).applyMatrix4(part.matrixWorld)
			// Recenter at the shoulders. Local +Z points toward the bill.
			positions.push((p.x + 0.01712) / 3.745, (p.y - 0.366) / 3.745, (p.z - 0.20) / 3.745)
			uv.push(attributes.uv.getX(i), attributes.uv.getY(i))
		}
		for (let i = 0; i < index.count; ++i) indices.push(base + index.getX(i))
	}
	const geometry = new BufferGeometry()
	geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
	geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2))
	geometry.setIndex(indices)
	geometry.computeVertexNormals()
	return { geometry, map: body.material.map, bodyIndices: body.geometry.index.count }
}
