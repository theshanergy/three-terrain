// General-purpose math utilities.
import { Color, Vector3 } from 'three'

const _tmpColor = new Color()

export const normalizeDirection = (arr) => {
	const len = Math.sqrt(arr[0] * arr[0] + arr[1] * arr[1] + arr[2] * arr[2])
	return len > 0 ? new Vector3(arr[0] / len, arr[1] / len, arr[2] / len) : new Vector3(0, 1, 0)
}

// Convert a CSS sRGB hex color string (e.g. '#ff8800') to linear working-space [r, g, b] floats
// so custom ShaderMaterials match Three.js PBR/ACES Filmic lighting and Color uniforms.
export function hexToFloat3(hex) {
	_tmpColor.set(hex)
	return [_tmpColor.r, _tmpColor.g, _tmpColor.b]
}

// CPU mirror of GLSL smoothstep — used wherever blend conditions are evaluated on the CPU
// (e.g. vegetation placement) to match the GPU material shader's layer compositing.
export function smoothstep(a, b, x) {
	if (a === b) return x >= a ? 1 : 0
	const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
	return t * t * (3 - 2 * t)
}
