import { useRef, useMemo, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import { useGLTF } from '@react-three/drei'
import {
	AnimationMixer,
	Box3,
	Vector3,
	BufferGeometry,
	Float32BufferAttribute,
	ShaderMaterial,
	AdditiveBlending,
	Color,
} from 'three'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'

import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { NO_REFLECTION_LAYER } from '../config/renderer'
import { createSeededRandom } from '../utils/seededRandom'

const HAWK_CONFIGS = [
	{ radius: 165, altOffset: 72, speed: 0.145, phase: 0.3, dir: 1, bank: 0.24, scale: 1.05, bobFreq: 0.45 },
	{ radius: 235, altOffset: 96, speed: 0.115, phase: 2.1, dir: -1, bank: -0.20, scale: 1.15, bobFreq: 0.38 },
	{ radius: 310, altOffset: 122, speed: 0.095, phase: 4.0, dir: 1, bank: 0.18, scale: 1.25, bobFreq: 0.32 },
	{ radius: 205, altOffset: 58, speed: 0.132, phase: 5.2, dir: 1, bank: 0.22, scale: 0.95, bobFreq: 0.51 },
	{ radius: 370, altOffset: 148, speed: 0.082, phase: 1.4, dir: -1, bank: -0.16, scale: 1.3, bobFreq: 0.29 },
]

const MOTE_COUNT = 220
const MOTE_BOX_SIZE = 96

const MOTE_VERT = `
uniform float uTime;
uniform vec3 uCamPos;
uniform float uBoxSize;
uniform float uFade;
attribute vec3 aSeed;
varying float vAlpha;
varying float vPhase;

void main() {
	vec3 drift = vec3(
		sin(uTime * (0.22 + aSeed.x * 0.18) + aSeed.y * 6.2831) * 3.5 + uTime * 1.4,
		sin(uTime * (0.31 + aSeed.z * 0.22) + aSeed.x * 6.2831) * 2.2 + uTime * 0.25,
		cos(uTime * (0.19 + aSeed.y * 0.16) + aSeed.z * 6.2831) * 3.5 + uTime * 0.9
	);
	vec3 rel = mod(position + drift - uCamPos + uBoxSize * 0.5, uBoxSize) - uBoxSize * 0.5;
	vec3 worldPos = uCamPos + rel;

	float dist = length(rel);
	float edgeFade = 1.0 - smoothstep(uBoxSize * 0.28, uBoxSize * 0.49, dist);
	float nearFade = smoothstep(2.5, 9.0, dist);
	float twinkle = 0.55 + 0.45 * sin(uTime * (1.2 + aSeed.x * 1.6) + aSeed.y * 12.56);

	vAlpha = edgeFade * nearFade * twinkle * uFade;
	vPhase = aSeed.z;

	vec4 mvPosition = viewMatrix * vec4(worldPos, 1.0);
	float size = (1.6 + aSeed.z * 2.1) * (120.0 / max(-mvPosition.z, 1.0));
	gl_PointSize = clamp(size, 1.0, 7.5);
	gl_Position = projectionMatrix * mvPosition;
}
`

const MOTE_FRAG = `
uniform vec3 uSunColor;
varying float vAlpha;
varying float vPhase;

void main() {
	vec2 p = gl_PointCoord - 0.5;
	float r2 = dot(p, p);
	if (r2 > 0.25) discard;
	float soft = exp(-r2 * 14.0);
	vec3 col = mix(uSunColor * 1.3, vec3(1.0, 0.95, 0.82), 0.35 + 0.35 * vPhase);
	gl_FragColor = vec4(col, soft * vAlpha * 0.42);
}
`

const _box = new Box3()
const _size = new Vector3()

function SoaringHawks() {
	const terrain = useTerrainContext()
	const gltf = useGLTF('/assets/models/environment/hawk.glb')
	const anchorRef = useRef({ x: 0, z: 0, initialized: false })
	const hawkGroupsRef = useRef([])

	// Auto-normalize hawk wingspan to ~2.4m and clone independent animated instances
	const hawks = useMemo(() => {
		if (!gltf?.scene) return []

		_box.setFromObject(gltf.scene)
		_box.getSize(_size)
		const maxDim = Math.max(_size.x, _size.y, _size.z, 0.001)
		const normScale = 2.6 / maxDim
		const flapClip = gltf.animations?.[0] ?? null

		return HAWK_CONFIGS.map((cfg, idx) => {
			const root = cloneSkeleton(gltf.scene)
			root.scale.setScalar(normScale * cfg.scale)
			root.traverse((obj) => {
				if (obj.isMesh) {
					obj.castShadow = false
					obj.receiveShadow = false
					obj.layers.set(NO_REFLECTION_LAYER)
					if (obj.material) {
						obj.material = obj.material.clone()
						obj.material.fog = true
					}
				}
			})

			let mixer = null
			let action = null
			if (flapClip) {
				mixer = new AnimationMixer(root)
				action = mixer.clipAction(flapClip)
				action.timeScale = 0.72 + (idx % 3) * 0.08
				action.play()
				mixer.setTime(idx * 0.73)
			}

			return { cfg, root, mixer, action }
		})
	}, [gltf])

	useEffect(() => {
		return () => {
			for (const h of hawks) {
				h.mixer?.stopAllAction()
			}
		}
	}, [hawks])

	useFrame(({ camera, clock }, delta) => {
		if (hawks.length === 0) return
		const dt = Math.min(delta, 0.05)
		const t = clock.getElapsedTime()
		const anchor = anchorRef.current

		// Gently re-center thermal anchor when camera flies far into a new valley
		const dxCam = camera.position.x - anchor.x
		const dzCam = camera.position.z - anchor.z
		if (!anchor.initialized || dxCam * dxCam + dzCam * dzCam > 900 * 900) {
			anchor.x = camera.position.x
			anchor.z = camera.position.z
			anchor.initialized = true
		}

		const waterLevel = terrain.waterHeight * terrain.terrainHeightScale

		for (let i = 0; i < hawks.length; i++) {
			const { cfg, mixer, action } = hawks[i]
			const grp = hawkGroupsRef.current[i]
			if (!grp) continue

			// Alternate lazy soaring glides with rhythmic wing-flap cycles
			if (mixer && action) {
				const cycle = (t * 0.22 + cfg.phase) % 1.0
				const isFlapping = cycle < 0.34
				action.timeScale = isFlapping ? 0.82 : 0.08
				mixer.update(dt)
			}

			const angle = cfg.phase + t * cfg.speed * cfg.dir
			const wx = anchor.x + Math.cos(angle) * cfg.radius
			const wz = anchor.z + Math.sin(angle) * cfg.radius
			const groundH = Math.max(terrain.getHeight(wx, wz), waterLevel)
			const wy = groundH + cfg.altOffset + Math.sin(t * cfg.bobFreq + cfg.phase) * 9.5

			grp.position.set(wx, wy, wz)

			// Tangent heading along circular thermal + subtle banking roll into the turn
			const tx = -Math.sin(angle) * cfg.dir
			const tz = Math.cos(angle) * cfg.dir
			grp.rotation.order = 'YXZ'
			grp.rotation.y = Math.atan2(tx, tz)
			grp.rotation.x = Math.cos(t * cfg.bobFreq + cfg.phase) * 0.06
			grp.rotation.z = cfg.bank
		}
	})

	return (
		<group name='SoaringHawks'>
			{hawks.map((h, i) => (
				<group
					key={i}
					ref={(el) => {
						hawkGroupsRef.current[i] = el
					}}
				>
					<primitive object={h.root} />
				</group>
			))}
		</group>
	)
}

function AtmosphericMotes() {
	const terrain = useTerrainContext()
	const sunColor = useTerrainStore((s) => s.sunColor)
	const pointsRef = useRef()

	const { geometry, material } = useMemo(() => {
		const rand = createSeededRandom(4021)
		const positions = new Float32Array(MOTE_COUNT * 3)
		const seeds = new Float32Array(MOTE_COUNT * 3)
		for (let i = 0; i < MOTE_COUNT; i++) {
			positions[i * 3 + 0] = (rand() - 0.5) * MOTE_BOX_SIZE
			positions[i * 3 + 1] = (rand() - 0.5) * MOTE_BOX_SIZE
			positions[i * 3 + 2] = (rand() - 0.5) * MOTE_BOX_SIZE
			seeds[i * 3 + 0] = rand()
			seeds[i * 3 + 1] = rand()
			seeds[i * 3 + 2] = rand()
		}
		const geo = new BufferGeometry()
		geo.setAttribute('position', new Float32BufferAttribute(positions, 3))
		geo.setAttribute('aSeed', new Float32BufferAttribute(seeds, 3))

		const mat = new ShaderMaterial({
			uniforms: {
				uTime: { value: 0 },
				uCamPos: { value: new Vector3() },
				uBoxSize: { value: MOTE_BOX_SIZE },
				uFade: { value: 0.7 },
				uSunColor: { value: new Color(useTerrainStore.getState().sunColor) },
			},
			vertexShader: MOTE_VERT,
			fragmentShader: MOTE_FRAG,
			transparent: true,
			depthWrite: false,
			blending: AdditiveBlending,
		})
		return { geometry: geo, material: mat }
	}, [])

	useEffect(() => {
		material.uniforms.uSunColor.value.set(sunColor)
	}, [material, sunColor])

	useEffect(() => {
		if (pointsRef.current) pointsRef.current.layers.set(NO_REFLECTION_LAYER)
		return () => {
			geometry.dispose()
			material.dispose()
		}
	}, [geometry, material])

	useFrame(({ camera, clock }) => {
		const u = material.uniforms
		u.uTime.value = clock.getElapsedTime()
		u.uCamPos.value.copy(camera.position)

		// Show sunlit meadow motes only when flying low over lush grass/forest (never over open water)
		const waterLevel = terrain.waterHeight * terrain.terrainHeightScale
		const groundH = Math.max(terrain.getHeight(camera.position.x, camera.position.z), waterLevel)
		const agl = Math.max(0, camera.position.y - groundH)
		const grassMask = terrain.sampleChannel(camera.position.x, camera.position.z, 2)
		const landFade = Math.max(0, Math.min(1, (grassMask - 0.22) / 0.35))
		const altFade = Math.max(0, Math.min(1, 1 - (agl - 14) / 22))
		u.uFade.value = landFade * altFade
	})

	return <points ref={pointsRef} geometry={geometry} material={material} frustumCulled={false} renderOrder={12} />
}

const Wildlife = () => (
	<group name='Wildlife'>
		<SoaringHawks />
		<AtmosphericMotes />
	</group>
)

useGLTF.preload('/assets/models/environment/hawk.glb')

export default Wildlife
