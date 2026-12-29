import {
	BufferAttribute, DynamicDrawUsage, Frustum, InstancedBufferGeometry, InstancedInterleavedBuffer,
	InstancedMesh, InterleavedBufferAttribute, Matrix4, Mesh, Sphere, Vector3,
} from 'three'
import { PATCH_SIZE, STEM_STRIDE, prepareStands, populatePatch, rootOffsets } from '../terrain/vegetationGeneration.js'
import { DETAIL_ROOT_SIZE, DETAIL_TIER_ID, DETAIL_BLEND_START, DETAIL_BLEND_END } from '../../config/renderer.js'
import { smoothstep } from '../math.js'

export const LEAN = 0.17
export const COAST_LEAN = 0.49

// Terrain tessellation changes often. Keep trees on a separate, stable lattice
// and only reclassify nearby stems as their projected crown sizes change.
const NEAR = 0, MID = 1, FAR = 2
const STREAM_MS = 1.15
const MAX_MESH_DISTANCE = 415
const CLASSIFY_DISTANCE = Math.max(MAX_MESH_DISTANCE, DETAIL_BLEND_END)
const TURN_DOT = 0.97
const TURN_PAD = Math.acos(TURN_DOT)
const PATCH_MARGIN = Math.SQRT2 * PATCH_SIZE // camera snap + far corner of a patch
const NEAR_END = CLASSIFY_DISTANCE + PATCH_MARGIN
const patchOffsets = []
for (let i = -20; i < 20; ++i) {
	for (let j = -20; j < 20; ++j) {
		const distance = Math.hypot(i + 0.5, j + 0.5) * PATCH_SIZE
		patchOffsets.push({ i, j, distance })
	}
}
patchOffsets.sort((a, b) => a.distance - b.distance)

const matrix = new Matrix4()
const local = new Matrix4()
const scale = new Vector3()
const direction = new Vector3()
const lightFrustum = new Frustum()
const capacityFor = count => 2 ** Math.ceil(Math.log2(Math.max(16, count)))

function upload(attribute, count) {
	attribute.clearUpdateRanges()
	attribute.addUpdateRange(0, count)
	attribute.needsUpdate = true
}

function syncMeshes(group, batch, degraded) {
	const { parts, stems } = batch
	const count = stems.length / STEM_STRIDE
	if (batch.capacity < count) {
		batch.capacity = capacityFor(count)
		for (const mesh of batch.meshes) {
			group.remove(mesh)
			mesh.dispose()
		}
		batch.meshes = parts.map(part => {
			const mesh = new InstancedMesh(part.geometry, part.material, part.fringe ? 0 : batch.capacity)
			mesh.castShadow = !!part.depthMaterial
			mesh.receiveShadow = true
			if (part.depthMaterial) mesh.customDepthMaterial = part.depthMaterial
			mesh.frustumCulled = false
			mesh.matrixAutoUpdate = false
			if (!part.fringe) mesh.instanceMatrix.setUsage(DynamicDrawUsage)
			group.add(mesh)
			return mesh
		})
	}
	for (let i = 0; i < count; ++i) {
		const k = i * STEM_STRIDE
		matrix.makeRotationY(stems[k + 5])
			.scale(scale.set(stems[k + 3], stems[k + 4], stems[k + 3]))
			.setPosition(stems[k], stems[k + 1], stems[k + 2])
		// Shear along the stem's own growth axis, pivoting at the roots.
		// The same tilt follows each tree into its color and shadow cards.
		const lean = stems[k + 5] < 0 ? COAST_LEAN : LEAN
		const tilt = lean * (stems[k + 6] - 0.5) * stems[k + 4] / stems[k + 3]
		matrix.elements[4] = matrix.elements[8] * tilt
		matrix.elements[6] = matrix.elements[10] * tilt
		for (let j = 0; j < batch.meshes.length; ++j) {
			if (parts[j].fringe) continue
			const mesh = batch.meshes[j]
			mesh.setMatrixAt(i, local.multiplyMatrices(matrix, parts[j].transform))
		}
	}
	for (let j = 0; j < batch.meshes.length; ++j) {
		const mesh = batch.meshes[j]
		if (parts[j].fringe) {
			mesh.instanceMatrix = batch.meshes[j - 1].instanceMatrix
			mesh.count = count
			mesh.visible = count > 0 && !degraded
			continue
		}
		mesh.count = count
		mesh.visible = count > 0
		if (!count) continue
		upload(mesh.instanceMatrix, count * 16)
	}
	stems.length = 0
}

// Conservative patch bounds in world space, including the tilted shadow cards.
function shadowBounds(patch, batches) {
	const { data, anchors, x, z } = patch
	let min = Infinity, max = -Infinity, crown = 0
	for (let k = 0, i = 0; k < data.length; k += STEM_STRIDE, i += 2) {
		const y = data[k + 1], fine = anchors ? y + anchors[i + 1] : y
		min = Math.min(min, y, fine)
		max = Math.max(max, y, fine)
		const type = batches[Math.floor(data[k + 6])]
		crown = Math.max(crown, type.height * Math.max(data[k + 3], data[k + 4]))
	}
	const centre = new Vector3(x + PATCH_SIZE / 2, (min + max) / 2, z + PATCH_SIZE / 2)
	return new Sphere(centre, Math.hypot(PATCH_SIZE / Math.SQRT2, (max - min) / 2) + crown * 1.5)
}

function createCards(group, ring, materials, count) {
	if (ring.mesh) {
		group.remove(ring.mesh)
		ring.mesh.geometry.dispose()
	}
	const geometry = new InstancedBufferGeometry()
	geometry.setIndex([0, 1, 2, 2, 1, 3])
	geometry.setAttribute('position', new BufferAttribute(new Float32Array([
		-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0,
	]), 3))
	geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), 2))
	ring.capacity = capacityFor(count)
	ring.buffer = new InstancedInterleavedBuffer(new Float32Array(ring.capacity * STEM_STRIDE), STEM_STRIDE)
	ring.buffer.setUsage(DynamicDrawUsage)
	geometry.setAttribute('aTreeOrigin', new InterleavedBufferAttribute(ring.buffer, 3, 0))
	geometry.setAttribute('aTreeShape', new InterleavedBufferAttribute(ring.buffer, 4, 3))
	const mesh = new Mesh(geometry, materials.color)
	mesh.castShadow = ring.index !== FAR
	mesh.receiveShadow = mesh.castShadow
	if (mesh.castShadow) {
		mesh.customDepthMaterial = materials.depth
		// Patches are packed near-to-far. Short cascades can drop the entire
		// unused tail of this draw without sorting or uploading per pass.
		mesh.onBeforeShadow = (_renderer, _object, _camera, shadowCamera) => {
			matrix.multiplyMatrices(shadowCamera.projectionMatrix, shadowCamera.matrixWorldInverse)
			lightFrustum.setFromProjectionMatrix(matrix)
			let limit = 0
			for (const patch of ring.shadowPatches) {
				if (patch.end > limit && lightFrustum.intersectsSphere(patch.bounds)) limit = patch.end
			}
			geometry.instanceCount = limit
		}
		mesh.onAfterShadow = () => { geometry.instanceCount = ring.instances }
	}
	mesh.frustumCulled = false
	mesh.matrixAutoUpdate = false
	group.add(mesh)
	ring.mesh = mesh
}

function inRange(patch, eye) {
	const half = PATCH_SIZE / 2
	const dx = Math.max(0, Math.abs(patch.x + half - eye.x) - half)
	const dz = Math.max(0, Math.abs(patch.z + half - eye.z) - half)
	return dx * dx + dz * dz < CLASSIFY_DISTANCE ** 2
}

// The sign of width marks light-only crowns. They replace thousands of
// triangles per tree in the shadow passes, without drawing a second color tree.
function classifyNear(patch, cards, offset, camera, look, batches, distanceScale, cone2) {
	const { data: stems, anchors } = patch
	const eye = camera.position
	for (let k = 0, i = 0; k < stems.length; k += STEM_STRIDE, i += 2) {
		const x = stems[k], z = stems[k + 2]
		let y = stems[k + 1]
		const sx = stems[k + 3], sy = stems[k + 4], row = Math.floor(stems[k + 6])
		const type = batches[row]
		const height = type.height * sy
		const dx = x - eye.x, dz = z - eye.z
		const planar = dx * dx + dz * dz
		if (anchors && planar < DETAIL_BLEND_END ** 2) {
			// Match terrain and water in 3D, including flights directly above
			// the stand. Cached fine roots beyond this band have zero influence.
			const dY = anchors[i] - eye.y
			const d2 = planar + dY * dY
			if (d2 < DETAIL_BLEND_END ** 2) {
				const fade = d2 <= DETAIL_BLEND_START ** 2 ? 0
					: smoothstep(DETAIL_BLEND_START, DETAIL_BLEND_END, Math.sqrt(d2))
				y += anchors[i + 1] * (1 - fade)
			}
		}
		const dy = Math.max(0, Math.abs(y + 0.5 * height - eye.y) - 0.5 * height)
		const dist2 = planar + dy * dy
		const apparent = Math.max(8, Math.min(height, 42)) / distanceScale
		let width = sx
		if (dist2 < Math.min(MAX_MESH_DISTANCE ** 2, (10.6 * apparent) ** 2)) {
			let lod = dist2 < (2.3 * apparent) ** 2 ? 0 : dist2 < (4.6 * apparent) ** 2 ? 1 : 2
			if (!type.baked) lod = Math.min(lod, type.lods.length - 1)
			const batch = type.lods[lod]
			if (batch) {
				// LOD 0 still casts full geometry. Pad the horizontal cone by
				// the crown radius, permanent lean, wind and up to 8 m travel.
				const front = dx * look.x + dz * look.z + type.radius * sx + 0.26 * height + 21
				if (lod === 0 || cone2 <= 0 || (front > 0 && front * front >= planar * cone2)) {
					const palette = 2 * (stems[k + 6] - row)
					batch.stems.push(x, y, z, sx, sy, stems[k + 5], palette - Math.floor(palette))
				}
				if (lod === 0) continue
				width = -sx
			}
		}
		if (!type.baked) continue
		cards[offset++] = x
		cards[offset++] = y
		cards[offset++] = z
		cards[offset++] = width
		cards[offset++] = sy
		cards[offset++] = stems[k + 5]
		cards[offset++] = stems[k + 6]
	}
	return offset
}

export function createForest(group, models, atlas, materials) {
	const stands = prepareStands(models)
	// Placement uses configuration order. GPU batches follow the atlas instead.
	const batches = []
	for (const model of models) batches[model.row] = {
		height: (atlas.types[model.row]?.frameSize ?? 24) * 0.82,
		radius: atlas.types[model.row] ? atlas.types[model.row].frameSize * atlas.types[model.row].halfWidth + 1 : 12,
		baked: model.row < atlas.types.length,
		lods: model.lods.map(parts => ({ parts, meshes: [], stems: [], capacity: 0 })),
	}
	const rings = [NEAR, MID, FAR].map(index => ({
		index, patches: [], shadowPatches: [], mesh: null, capacity: 0, dirty: false,
	}))
	const cache = new Map()
	const queue = []
	const eye = new Vector3()
	const look = new Vector3()
	let snapX, snapZ, version, params, density, quality, heightScale, fov, aspect, generation = 0
	let reclassifyDistance = 8
	let next = 0

	function refresh(terrain, settings, gx, gz, fadeEnd) {
		const reset = params !== terrain.paramsVersion || density !== settings.vegetationDensity ||
			heightScale !== settings.terrainHeightScale
		if (reset) cache.clear()
		if (quality !== settings.performanceDegraded) rings[NEAR].dirty = true
		snapX = gx
		snapZ = gz
		params = terrain.paramsVersion
		density = settings.vegetationDensity
		heightScale = settings.terrainHeightScale
		quality = settings.performanceDegraded
		version = terrain.computeVersion
		generation++
		queue.length = next = 0
		for (const ring of rings) ring.patches.length = 0
		for (const { i, j, distance } of patchOffsets) {
			if (distance > fadeEnd + PATCH_MARGIN || density <= 0) break
			const x = (gx + i) * PATCH_SIZE, z = (gz + j) * PATCH_SIZE
			const index = distance < NEAR_END ? NEAR : distance < 2200 + PATCH_MARGIN ? MID : FAR
			const cx = x + PATCH_SIZE / 2, cz = z + PATCH_SIZE / 2
			// Always choose species, spacing and dimensions on tier 0. A retained
			// detail tile from a previous visit must never change the population.
			const entry = terrain.getEntryForWorld(cx, cz, DETAIL_ROOT_SIZE + 1)
			if (!entry?.hasTrees || entry.paramsVersion !== params || !entry.hasReadback) continue
			const local = index === NEAR && terrain.getEntryForWorld(cx, cz, PATCH_SIZE)
			const fine = local?.tier === DETAIL_TIER_ID && local.paramsVersion === params && local.hasReadback ? local : null
			const key = x * 1048576 + z / PATCH_SIZE
			let patch = cache.get(key)
			if (!patch) {
				patch = { x, z, index, data: null, anchors: null }
				cache.set(key, patch)
			}
			if (patch.index !== index) {
				rings[patch.index].dirty = rings[index].dirty = true
				patch.index = index
			}
			// Keep the old trees while entering the near ring. Saplings only
			// become visible well inside this boundary, once the queue drains.
			if (!patch.data || patch.recruit !== (index === NEAR) || !!patch.anchors !== !!fine) {
				queue.push({ patch, entry, fine })
			}
			patch.generation = generation
			rings[index].patches.push(patch)
		}
		for (const [key, patch] of cache) {
			if (patch.generation === generation) continue
			if (patch.data?.length) rings[patch.index].dirty = true
			cache.delete(key)
		}
		if (reset) for (const ring of rings) ring.dirty = true
	}

	function sync(ring, camera, degraded) {
		ring.dirty = false
		ring.shadowPatches.length = 0
		let count = 0
		for (const { data } of ring.patches) if (data) count += data.length / STEM_STRIDE
		if (count > ring.capacity) createCards(group, ring, materials, count)
		let offset = 0, cone2, distanceScale
		if (ring.index === NEAR) {
			eye.copy(camera.position)
			look.copy(direction)
			fov = camera.fov
			aspect = camera.aspect
			reclassifyDistance = 8
			const tangent = Math.tan(fov * Math.PI / 360)
			distanceScale = tangent / 0.488 * (degraded ? 1.28 : 1)
			// Enclose the wider water mirror, viewport corners and the turn
			// before the next update. Projection of this cone onto XZ works
			// for both views, whose pitches are opposite. Looking down or up
			// far enough to see the vertical axis disables directional culling.
			const halfAngle = Math.atan(1.16 * tangent * Math.hypot(1, aspect)) + TURN_PAD
			cone2 = Math.max(0, Math.cos(halfAngle)) ** 2 - look.y ** 2
		}
		for (const patch of ring.patches) {
			const { data } = patch
			if (!data?.length) continue
			const start = offset
			// Most outer near patches can neither use a mesh nor blend roots.
			// Upload their existing cards without walking every stem.
			if (ring.index === NEAR && inRange(patch, eye)) {
				offset = classifyNear(patch, ring.buffer.array, offset, camera, look, batches, distanceScale, cone2)
			} else {
				ring.buffer.array.set(data, offset)
				offset += data.length
			}
			if (ring.index !== FAR && offset > start) {
				// Match shadow ranges to the actual packed buffer. A patch of
				// saplings can become empty when it leaves the near ring.
				patch.end = offset / STEM_STRIDE
				patch.bounds ??= shadowBounds(patch, batches)
				ring.shadowPatches.push(patch)
				// Adjust roots frequently within the terrain blend. Once clear
				// of that band, flights need only occasional mesh LOD updates.
				if (patch.anchors && Math.abs(eye.y - patch.bounds.center.y) < patch.bounds.radius + DETAIL_BLEND_END + 8) {
					reclassifyDistance = 2
				}
			}
		}
		if (ring.index === NEAR) {
			for (const type of batches) {
				if (type) for (const batch of type.lods) syncMeshes(group, batch, degraded)
			}
		}
		if (ring.mesh) {
			ring.instances = offset / STEM_STRIDE
			ring.mesh.geometry.instanceCount = ring.instances
			ring.mesh.visible = offset > 0
			if (offset) upload(ring.buffer, offset)
		}
	}

	return {
		update(camera, terrain, settings, fadeEnd) {
			const gx = Math.round(camera.position.x / PATCH_SIZE)
			const gz = Math.round(camera.position.z / PATCH_SIZE)
			if (snapX !== gx || snapZ !== gz || version !== terrain.computeVersion || params !== terrain.paramsVersion ||
				density !== settings.vegetationDensity || quality !== settings.performanceDegraded ||
				heightScale !== settings.terrainHeightScale) {
				refresh(terrain, settings, gx, gz, fadeEnd)
			}

			if (next < queue.length) {
				const end = performance.now() + STREAM_MS
				do {
					const { patch, entry, fine } = queue[next++]
					// A fast teleport can recycle this slot before the next readback.
					if (!entry.pixels) continue
					const hadTrees = patch.data?.length
					const recruit = patch.index === NEAR
					if (!patch.data || patch.recruit !== recruit) {
						patch.data = populatePatch(patch.x, patch.z, entry, stands, settings, recruit)
						patch.recruit = recruit
					}
					patch.anchors = fine?.pixels ? rootOffsets(patch.data, entry, fine, settings) : null
					patch.bounds = null
					if (hadTrees || patch.data.length) rings[patch.index].dirty = true
				} while (next < queue.length && performance.now() < end)
				if (next === queue.length) queue.length = next = 0
			}

			camera.getWorldDirection(direction)
			if (fov !== camera.fov || aspect !== camera.aspect ||
				eye.distanceToSquared(camera.position) > reclassifyDistance ** 2 || look.dot(direction) < TURN_DOT) {
				rings[NEAR].dirty = true
			}
			const changed = rings[NEAR].dirty || rings[MID].dirty
			for (const ring of rings) if (ring.dirty) sync(ring, camera, settings.performanceDegraded)
			if (changed) settings.invalidateShadows()
		},
		dispose() {
			for (const ring of rings) {
				if (!ring.mesh) continue
				group.remove(ring.mesh)
				ring.mesh.geometry.dispose()
			}
			for (const type of batches) {
				if (!type) continue
				for (const batch of type.lods) {
					for (const mesh of batch.meshes) {
						group.remove(mesh)
						mesh.dispose()
					}
				}
			}
		},
	}
}
