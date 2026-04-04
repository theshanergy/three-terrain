// General-purpose math utilities.

export const normalizeDirection = (arr) => {
	const len = Math.sqrt(arr[0] * arr[0] + arr[1] * arr[1] + arr[2] * arr[2])
	return len > 0 ? [arr[0] / len, arr[1] / len, arr[2] / len] : [0, 1, 0]
}

// Convert a hex color string (e.g. '#ff8800') to a normalized [r, g, b] float array.
export function hexToFloat3(hex) {
	const n = parseInt(hex.slice(1), 16)
	return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]
}
