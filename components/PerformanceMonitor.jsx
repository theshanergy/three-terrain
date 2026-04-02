import { Perf } from 'r3f-perf'

// DEV ONLY - conditionally imported and gated in Canvas.jsx
const PerformanceMonitor = () => (
	<Perf position='top-right' minimal={false} showGraph={false} matrixUpdate={false} style={{ right: '360px' }} />
)

export default PerformanceMonitor
