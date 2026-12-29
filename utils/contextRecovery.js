// The renderer creates new WebGL caches on restoration. Existing objects can
// still carry disposal callbacks from the previous cache. Run those callbacks
// during loss, while WebGL still treats their deletes as no-ops. Three retains
// CPU-side arrays, image data and shader sources for the next upload.
export function releaseSceneResources(scene) {
	const resources = new Set()
	const texture = value => {
		if (value?.isTexture && !value.isRenderTargetTexture) resources.add(value)
	}
	function material(value) {
		if (Array.isArray(value)) return value.forEach(material)
		if (!value?.isMaterial || resources.has(value)) return
		resources.add(value)
		for (const field of Object.values(value)) texture(field)
		for (const uniform of Object.values(value.uniforms ?? {})) {
			if (Array.isArray(uniform.value)) uniform.value.forEach(texture)
			else texture(uniform.value)
		}
	}

	texture(scene.environment)
	texture(scene.background)
	// Visit hidden meshes too. A forest ring can grow and release its old
	// buffers many kilometres after the device reset.
	scene.traverse(object => {
		if (object.geometry) resources.add(object.geometry)
		if (object.isInstancedMesh) resources.add(object)
		if (object.shadow?.map) resources.add(object.shadow.map)
		if (object.shadow?.mapPass) resources.add(object.shadow.mapPass)
		material(object.material)
		material(object.customDepthMaterial)
		material(object.customDistanceMaterial)
	})
	for (const resource of resources) resource.dispose()
}

// Offscreen passes own resources outside the visible scene graph.
export function releaseOnLoss(gl, dispose) {
	const canvas = gl.domElement
	canvas.addEventListener('webglcontextlost', dispose)
	return () => canvas.removeEventListener('webglcontextlost', dispose)
}

// A detached render target or geometry also needs normal component cleanup.
export function disposeWithContext(gl, resource) {
	const release = () => resource.dispose()
	const detach = releaseOnLoss(gl, release)
	return () => {
		detach()
		release()
	}
}
