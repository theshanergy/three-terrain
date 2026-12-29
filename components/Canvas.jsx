import { Suspense, useEffect, lazy } from 'react'
import { Canvas } from '@react-three/fiber'
import { PerformanceMonitor } from '@react-three/drei'
import { ACESFilmicToneMapping, PCFShadowMap } from 'three'

import { SKY } from '../config/environment'
import { installAerialPerspective } from '../utils/environment/aerialPerspective'
import useTerrainStore from '../store/terrainStore'
import { useEnvironmentStore } from '../store/environmentStore'
import { TerrainProvider, useTerrainContext } from '../context/TerrainContext'
import Sun from './Sun'
import Sky from './Sky'
import Terrain from './Terrain'
import SceneResolve from './SceneResolve'
import WeatherEffects from './WeatherEffects'
import WindParticles from './WindParticles'
import Camera from './Camera'
import Loader from './Loader'

// Patch Three.js built-in fog chunks with physically-based aerial perspective before any material compiles
installAerialPerspective()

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
			window.__environmentStore = useEnvironmentStore
		}
	}

	return (
		<div id='canvas' className='absolute inset-0 overflow-hidden pointer-events-none'>
			<Loader />

			<Canvas
				onCreated={exposeState}
				gl={{
					alpha: false,
					antialias: false,
					toneMapping: ACESFilmicToneMapping,
					toneMappingExposure: SKY.exposure,
				}}
				shadows={{ enabled: !performanceDegraded, type: PCFShadowMap }}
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
						<Sky />
						<Sun />
						<Terrain />
						<WeatherEffects />
						<WindParticles />
						<SceneResolve />
						<SceneReady />
					</Suspense>
				</TerrainProvider>
			</Canvas>
		</div>
	)
}

export default ThreeCanvas
