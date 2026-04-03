// Shared helpers for RawShaderMaterial uniform updates.

// Copy a 3-element array into a uniform's value array in-place (avoids allocation).
export function setVec3(uniform, src) {
	uniform.value[0] = src[0]
	uniform.value[1] = src[1]
	uniform.value[2] = src[2]
}

// Fog density shared between terrain and grass materials — must stay in sync.
export function computeFogDensity(viewRange, rootSize) {
	return 1.0 / (viewRange * rootSize)
}
