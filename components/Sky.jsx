import { useRef, useMemo, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import { Environment } from '@react-three/drei'
import { BackSide, Vector3, Color } from 'three'

import useTerrainStore from '../store/terrainStore'
import { computeFogDensity } from '../utils/uniforms'
import skyVertexShader from '../shaders/sky.vert.glsl'
import skyFragmentShader from '../shaders/sky.frag.glsl'

const SKY_GEOMETRY_ARGS = [4000, 48, 24]

// Atmospheric Sky with curved-shell cumulus & cirrus clouds, Mie solar scattering,
// and balanced hemisphere sky/ground bounce lighting.
const AtmosphericSky = () => {
	const meshRef = useRef()
	const materialRef = useRef()
	const fogRef = useRef()
	const hemiRef = useRef()
	const ambientRef = useRef()

	const sunDirection = useTerrainStore((state) => state.sunDirection)
	const sunColor = useTerrainStore((state) => state.sunColor)
	const skyColorZenith = useTerrainStore((state) => state.skyColorZenith)
	const skyColorHorizon = useTerrainStore((state) => state.skyColorHorizon)
	const viewRange = useTerrainStore((state) => state.viewRange)
	const rootSize = useTerrainStore((state) => state.rootSize)

	const uniforms = useMemo(
		() => ({
			uTime: { value: 0 },
			uSunDirection: { value: new Vector3() },
			uSunColor: { value: new Color() },
			uSkyColor: { value: new Color() },
			uSkyHorizonColor: { value: new Color() },
		}),
		[]
	)

	// Sync fog, hemisphere/ambient fill lights, and sky color uniforms when environment changes
	useEffect(() => {
		if (fogRef.current) {
			fogRef.current.color.set(skyColorHorizon)
			fogRef.current.density = computeFogDensity(viewRange, rootSize)
		}
		if (hemiRef.current) {
			hemiRef.current.color.set(skyColorZenith).lerp(new Color(skyColorHorizon), 0.35)
		}
		if (ambientRef.current) {
			ambientRef.current.color.set(skyColorZenith)
		}
		if (materialRef.current) {
			const u = materialRef.current.uniforms
			u.uSunDirection.value.copy(sunDirection)
			u.uSunColor.value.set(sunColor)
			u.uSkyColor.value.set(skyColorZenith)
			u.uSkyHorizonColor.value.set(skyColorHorizon)
		}
	}, [sunDirection, sunColor, skyColorZenith, skyColorHorizon, viewRange, rootSize])

	useFrame((state) => {
		if (meshRef.current) {
			meshRef.current.position.copy(state.camera.position)
		}
		if (materialRef.current) {
			materialRef.current.uniforms.uTime.value = state.clock.elapsedTime
		}
	})

	return (
		<>
			<fogExp2 ref={fogRef} attach='fog' />

			<Environment files='assets/images/envmap/rustig_koppie_puresky_1k.hdr' environmentIntensity={0.42} />

			{/* Cool luminous sky dome above + warm earthy ground bounce below (lifts shadows into readable blue-slate) */}
			<hemisphereLight ref={hemiRef} color={skyColorZenith} groundColor='#78624b' intensity={1.65} />
			<ambientLight ref={ambientRef} color={skyColorZenith} intensity={0.44} />

			<mesh ref={meshRef} frustumCulled={false}>
				<sphereGeometry args={SKY_GEOMETRY_ARGS} />
				<shaderMaterial
					ref={materialRef}
					uniforms={uniforms}
					vertexShader={skyVertexShader}
					fragmentShader={skyFragmentShader}
					side={BackSide}
					depthWrite={false}
				/>
			</mesh>
		</>
	)
}

export default AtmosphericSky
