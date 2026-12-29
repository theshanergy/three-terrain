import { ROOT_APRON_TEXELS, ROOT_SLOT_SIZE } from '../../config/renderer.js'

export const SUB_GRID_SIZE = 8
const SPANS = ROOT_SLOT_SIZE - 1 - 2 * ROOT_APRON_TEXELS
const GRID_LENGTH = SUB_GRID_SIZE * SUB_GRID_SIZE
// Tree suitability is stored as (suitability + 1) / 2.
const TREE_GRID_MIN = 0.5

/** Conservative bounds for *filtered* samples. Each bin includes both texels
 * across a fractional boundary, even when one lies in the adjacent bin. */
export function analyzeRootPixels(pixels) {
	const minHeightGrid = new Float32Array(GRID_LENGTH)
	const maxHeightGrid = new Float32Array(GRID_LENGTH)
	const treeGrid = new Uint8Array(GRID_LENGTH)
	const grassGrid = new Uint8Array(GRID_LENGTH)
	let minHeight = Infinity
	let maxHeight = -Infinity
	let maxGrass = 0
	let maxTrees = 0
	for (let by = 0; by < SUB_GRID_SIZE; by++) {
		const y0 = ROOT_APRON_TEXELS + Math.floor(by * SPANS / SUB_GRID_SIZE)
		const y1 = ROOT_APRON_TEXELS + Math.ceil((by + 1) * SPANS / SUB_GRID_SIZE)
		for (let bx = 0; bx < SUB_GRID_SIZE; bx++) {
			const x0 = ROOT_APRON_TEXELS + Math.floor(bx * SPANS / SUB_GRID_SIZE)
			const x1 = ROOT_APRON_TEXELS + Math.ceil((bx + 1) * SPANS / SUB_GRID_SIZE)
			let low = Infinity
			let high = -Infinity
			let grass = 0
			let trees = 0
			for (let y = y0; y <= y1; y++) {
				let p = (y * ROOT_SLOT_SIZE + x0) * 4
				for (let x = x0; x <= x1; x++, p += 4) {
					low = Math.min(low, pixels[p])
					high = Math.max(high, pixels[p])
					grass = Math.max(grass, pixels[p + 2])
					trees = Math.max(trees, pixels[p + 3])
				}
			}
			const i = by * SUB_GRID_SIZE + bx
			minHeightGrid[i] = low
			maxHeightGrid[i] = high
			grassGrid[i] = grass > 0.01 ? 1 : 0
			treeGrid[i] = trees > TREE_GRID_MIN ? 1 : 0
			minHeight = Math.min(minHeight, low)
			maxHeight = Math.max(maxHeight, high)
			maxGrass = Math.max(maxGrass, grass)
			maxTrees = Math.max(maxTrees, trees)
		}
	}
	return {
		minHeight, maxHeight, maxGrass, maxTrees,
		hasGrass: maxGrass > 0.01,
		hasTrees: maxTrees > TREE_GRID_MIN,
		minHeightGrid, maxHeightGrid, treeGrid, grassGrid,
	}
}
