import { useRef, useMemo, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import { useGLTF } from '@react-three/drei'
import { AnimationMixer, Box3, Vector3 } from 'three'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'

import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { NO_REFLECTION_LAYER } from '../config/renderer'

const HAWK_CONFIGS = [
	{ radius: 165, altOffset: 72, speed: 0.145, phase: 0.3, dir: 1, bank: 0.24, scale: 1.05, bobFreq: 0.45 },
	{ radius: 235, altOffset: 96, speed: 0.115, phase: 2.1, dir: -1, bank: -0.20, scale: 1.15, bobFreq: 0.38 },
	{ radius: 310, altOffset: 122, speed: 0.095, phase: 4.0, dir: 1, bank: 0.18, scale: 1.25, bobFreq: 0.32 },
	{ radius: 205, altOffset: 58, speed: 0.132, phase: 5.2, dir: 1, bank: 0.22, scale: 0.95, bobFreq: 0.51 },
	{ radius: 370, altOffset: 148, speed: 0.082, phase: 1.4, dir: -1, bank: -0.16, scale: 1.3, bobFreq: 0.29 },
]

const _box = new Box3()
const _size = new Vector3()

function SoaringHawks() {
	const terrain = useTerrainContext()
	const performanceDegraded = useTerrainStore((s) => s.performanceDegraded)
	const gltf = useGLTF('/assets/models/environment/hawk.glb')
	const anchorRef = useRef({ x: 0, z: 0, initialized: false })
	const hawkGroupsRef = useRef([])

	// Auto-normalize hawk wingspan to ~2.6m and clone independent animated instances sharing cloned materials
	const { hawks, clonedMaterials } = useMemo(() => {
		if (!gltf?.scene) return { hawks: [], clonedMaterials: [] }

		_box.setFromObject(gltf.scene)
		_box.getSize(_size)
		const normScale = 2.6 / Math.max(_size.x, _size.y, _size.z, 0.001)
		const flapClip = gltf.animations?.[0] ?? null
		const matCache = new Map()

		const list = HAWK_CONFIGS.map((cfg, idx) => {
			const root = cloneSkeleton(gltf.scene)
			root.scale.setScalar(normScale * cfg.scale)
			root.traverse((obj) => {
				if (!obj.isMesh) return
				obj.castShadow = false
				obj.receiveShadow = false
				obj.layers.set(NO_REFLECTION_LAYER)
				if (obj.material) {
					let shared = matCache.get(obj.material)
					if (!shared) {
						shared = obj.material.clone()
						shared.fog = true
						matCache.set(obj.material, shared)
					}
					obj.material = shared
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

		return { hawks: list, clonedMaterials: Array.from(matCache.values()) }
	}, [gltf])

	useEffect(() => {
		return () => {
			for (const h of hawks) h.mixer?.stopAllAction()
			for (const m of clonedMaterials) m.dispose()
		}
	}, [hawks, clonedMaterials])

	useFrame(({ camera, clock }, delta) => {
		if (hawks.length === 0) return
		const dt = Math.min(delta, 0.05)
		const t = clock.getElapsedTime()
		const anchor = anchorRef.current
		const activeCount = performanceDegraded ? 3 : hawks.length

		const dxCam = camera.position.x - anchor.x
		const dzCam = camera.position.z - anchor.z
		if (!anchor.initialized || dxCam * dxCam + dzCam * dzCam > 900 * 900) {
			anchor.x = camera.position.x
			anchor.z = camera.position.z
			anchor.initialized = true
		}

		const waterLevel = terrain.waterHeight * terrain.terrainHeightScale

		for (let i = 0; i < hawks.length; i++) {
			const grp = hawkGroupsRef.current[i]
			if (!grp) continue
			const active = i < activeCount
			grp.visible = active
			if (!active) continue

			const { cfg, mixer, action } = hawks[i]
			if (mixer && action) {
				action.timeScale = ((t * 0.22 + cfg.phase) % 1.0) < 0.34 ? 0.82 : 0.08
				mixer.update(dt)
			}

			const angle = cfg.phase + t * cfg.speed * cfg.dir
			const wx = anchor.x + Math.cos(angle) * cfg.radius
			const wz = anchor.z + Math.sin(angle) * cfg.radius
			const groundH = Math.max(terrain.getHeight(wx, wz), waterLevel)
			grp.position.set(wx, groundH + cfg.altOffset + Math.sin(t * cfg.bobFreq + cfg.phase) * 9.5, wz)

			grp.rotation.order = 'YXZ'
			grp.rotation.y = Math.atan2(-Math.sin(angle) * cfg.dir, Math.cos(angle) * cfg.dir)
			grp.rotation.x = Math.cos(t * cfg.bobFreq + cfg.phase) * 0.06
			grp.rotation.z = cfg.bank
		}
	})

	return (
		<group name='SoaringHawks'>
			{hawks.map((h, i) => (
				<group key={i} ref={(el) => { hawkGroupsRef.current[i] = el }}>
					<primitive object={h.root} />
				</group>
			))}
		</group>
	)
}

const Wildlife = () => (
	<group name='Wildlife'>
		<SoaringHawks />
	</group>
)

useGLTF.preload('/assets/models/environment/hawk.glb')

export default Wildlife
