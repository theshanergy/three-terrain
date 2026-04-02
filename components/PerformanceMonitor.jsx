import { Perf } from 'r3f-perf'

/**
 * Performance Monitor - DEV ONLY
 * Shows FPS, memory, draw calls, triangles, and other Three.js stats.
 *
 * Automatically excluded from production builds via import.meta.env.DEV.
 */

const PerformanceMonitor = () => {
	if (!import.meta.env.DEV) return null

	return <Perf position='top-right' minimal={false} showGraph={false} matrixUpdate={false} style={{ right: '360px' }} />
}

export default PerformanceMonitor
