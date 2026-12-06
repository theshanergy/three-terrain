import { Suspense, useEffect, lazy } from 'react'
import { Canvas } from '@react-three/fiber'
import { PerformanceMonitor } from '@react-three/drei'
import { ACESFilmicToneMapping, PCFSoftShadowMap } from 'three'

import useTerrainStore from '../store/terrainStore'
import { TerrainProvider, useTerrainContext } from '../context/TerrainContext'
import Sun from './Sun'
import Sky from './Sky'
import Terrain from './Terrain'
import Camera from './Camera'
import Loader from './Loader'

// Dev-only performance monitor — completely excluded from production bundle
const PerfMonitor = import.meta.env.DEV ? lazy(() => import('./PerformanceMonitor')) : null

// Signals sceneLoaded=true once Suspense assets resolve AND core terrain around camera is ready.
function SceneReady() {
	const setSceneLoaded = useTerrainStore((s) => s.setSceneLoaded)
	const { coreReady } = useTerrainContext()

	useEffect(() => {
		if (coreReady) {
			setSceneLoaded(true)
			return undefined
		}
		// Safety fallback so Loader never hangs if readback is delayed on a slow GPU
		const timer = setTimeout(() => setSceneLoaded(true), 4000)
		return () => clearTimeout(timer)
	}, [coreReady, setSceneLoaded])

	return null
}

const ThreeCanvas = () => {
	const sceneLoaded = useTerrainStore((state) => state.sceneLoaded)
	const performanceDegraded = useTerrainStore((state) => state.performanceDegraded)
	const setPerformanceDegraded = useTerrainStore((state) => state.setPerformanceDegraded)

	const exposeState = (state) => {
		if (import.meta.env.DEV || new URLSearchParams(window.location.search).has('perf')) {
			window.__three = state
			window.__terrainStore = useTerrainStore
		}
	}

	return (
		<div id='canvas' className='absolute inset-0 overflow-hidden pointer-events-none'>
			<Loader />

			<Canvas
				onCreated={exposeState}
				gl={{
					antialias: true,
					toneMapping: ACESFilmicToneMapping,
					toneMappingExposure: 1.04,
				}}
				shadows={{ enabled: !performanceDegraded, type: PCFSoftShadowMap }}
				dpr={performanceDegraded ? 1 : [1, 1.5]}
				className='pointer-events-auto'
			>
				<PerformanceMonitor
					onDecline={() => {
						if (sceneLoaded) setPerformanceDegraded(true)
					}}
					onIncline={() => setPerformanceDegraded(false)}
				/>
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
