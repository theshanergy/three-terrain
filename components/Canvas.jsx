import { Suspense, useEffect, lazy } from 'react'
import { Canvas } from '@react-three/fiber'
import { PerformanceMonitor } from '@react-three/drei'
import { PCFSoftShadowMap } from 'three'

import useTerrainStore from '../store/terrainStore'
import { TerrainProvider } from '../context/TerrainContext'
import Sun from './Sun'
import Sky from './Sky'
import Terrain from './Terrain'
import Camera from './Camera'
import Loader from './Loader'

// Dev-only performance monitor - completely excluded from production bundle
const PerfMonitor = import.meta.env.DEV ? lazy(() => import('./PerformanceMonitor')) : null

// Signals sceneLoaded=true once the Suspense boundary commits (all assets resolved).
function SceneReady() {
	const setSceneLoaded = useTerrainStore((s) => s.setSceneLoaded)
	useEffect(() => {
		setSceneLoaded(true)
	}, [setSceneLoaded])
	return null
}

// Canvas component
const ThreeCanvas = () => {
	const performanceDegraded = useTerrainStore((state) => state.performanceDegraded)
	const setPerformanceDegraded = useTerrainStore((state) => state.setPerformanceDegraded)

	// Expose three.js state for dev tooling and automated perf measurement (?perf)
	const exposeState = (state) => {
		if (import.meta.env.DEV || new URLSearchParams(window.location.search).has('perf')) {
			window.__three = state
			window.__terrainStore = useTerrainStore
		}
	}

	return (
		<div id='canvas' className='absolute inset-0 overflow-hidden pointer-events-none'>
			<Loader />

			<Canvas onCreated={exposeState} shadows={{ enabled: !performanceDegraded, type: PCFSoftShadowMap }} dpr={performanceDegraded ? 1 : [1, 1.5]} className='pointer-events-auto'>
				<PerformanceMonitor onDecline={() => setPerformanceDegraded(true)} />
				{import.meta.env.DEV && (
					<Suspense fallback={null}>
						<PerfMonitor />
					</Suspense>
				)}

				<TerrainProvider>
					<Camera />

					<Suspense fallback={null}>
						<Sun />
						<Sky />
						<Terrain />
						<SceneReady />
					</Suspense>
				</TerrainProvider>
			</Canvas>
		</div>
	)
}

export default ThreeCanvas
