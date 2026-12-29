import { useRef, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import { PointerLockControls, PerspectiveCamera } from '@react-three/drei'
import { Vector3, Euler } from 'three'

import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { DEFAULT_SPEED, MAX_HORIZON_TIERS, MAX_SPEED, MIN_SPEED, NO_REFLECTION_LAYER } from '../config/renderer'
import { smoothstep } from '../utils/math'
import { getNestedHorizonRadius } from '../utils/terrain/quadtree'

const KEY_MAP = {
	KeyW: 'forward',
	ArrowUp: 'forward',
	KeyS: 'backward',
	ArrowDown: 'backward',
	KeyA: 'left',
	ArrowLeft: 'left',
	KeyD: 'right',
	ArrowRight: 'right',
	KeyE: 'up',
	Space: 'up',
	KeyQ: 'down',
	ShiftLeft: 'sprint',
	ShiftRight: 'sprint',
}

const WHEEL_SPEED_BASE = 1.3
const INITIAL_SPAWN_ALTITUDE = 115
const DAMPING = 9.0

const _euler = new Euler(0, 0, 0, 'YXZ')

function isTextInput(target) {
	if (!target) return false
	const tag = target.tagName
	return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function isOverUiPanel(target) {
	if (!target || typeof target.closest !== 'function') return false
	return Boolean(target.closest('#leva__root, [class*="leva-"], input, textarea, select'))
}

const Camera = ({ speed = DEFAULT_SPEED, sprintMultiplier = 2.5 }) => {
	const cameraRef = useRef()
	const controlsRef = useRef()
	const speedRef = useRef(speed)
	const velocity = useRef(new Vector3())
	const targetVelocity = useRef(new Vector3())
	const direction = useRef(new Vector3())
	const right = useRef(new Vector3())
	const hasInitialSpawned = useRef(false)
	const isRightDragging = useRef(false)
	const lastDragPos = useRef({ x: 0, y: 0 })
	const lastHudEmit = useRef(0)

	const moveState = useRef({
		forward: false,
		backward: false,
		left: false,
		right: false,
		up: false,
		down: false,
		sprint: false,
	})

	const { ref: terrainRef, coreReady } = useTerrainContext()

	// Enable reflection-excluded layer (grass) on the main camera
	useEffect(() => {
		cameraRef.current?.layers.enable(NO_REFLECTION_LAYER)
	}, [])

	// Initial hero scenic spawn once core terrain around (0, 0) has streamed in
	useEffect(() => {
		if (!coreReady || hasInitialSpawned.current) return
		const cam = cameraRef.current
		const terrain = terrainRef.current
		if (!cam || !terrain) return

		const spot = terrain.findScenicSpot(false)
		cam.rotation.order = 'YXZ'
		if (spot) {
			cam.position.set(spot.x, spot.y, spot.z)
			cam.rotation.set(spot.pitch ?? -0.11, spot.yaw ?? 0.35, 0)
		} else {
			const waterLevel = terrain.getWaterHeight(cam.position.x, cam.position.z)
			const groundH = terrain.getHeight(cam.position.x, cam.position.z)
			cam.position.y = Math.max(groundH, waterLevel) + INITIAL_SPAWN_ALTITUDE
			cam.rotation.set(-0.18, 0.35, 0)
		}
		hasInitialSpawned.current = true
	}, [coreReady, terrainRef])

	// Keyboard, right-click drag look (when unlocked), and scroll-wheel speed control
	useEffect(() => {
		const handleKeyDown = (event) => {
			if (isTextInput(event.target)) return
			const action = KEY_MAP[event.code]
			if (action) {
				moveState.current[action] = true
			}
		}

		const handleKeyUp = (event) => {
			const action = KEY_MAP[event.code]
			if (action) {
				moveState.current[action] = false
			}
		}

		const handleBlur = () => {
			for (const k in moveState.current) moveState.current[k] = false
			isRightDragging.current = false
		}

		const handleMouseDown = (event) => {
			if (event.button === 2 && !controlsRef.current?.isLocked) {
				isRightDragging.current = true
				lastDragPos.current = { x: event.clientX, y: event.clientY }
			}
		}

		const handleMouseMove = (event) => {
			if (!isRightDragging.current || controlsRef.current?.isLocked) return
			const cam = cameraRef.current
			if (!cam) return
			const dx = event.clientX - lastDragPos.current.x
			const dy = event.clientY - lastDragPos.current.y
			lastDragPos.current = { x: event.clientX, y: event.clientY }

			_euler.setFromQuaternion(cam.quaternion, 'YXZ')
			_euler.y -= dx * 0.0025
			_euler.x = Math.max(-Math.PI * 0.48, Math.min(Math.PI * 0.48, _euler.x - dy * 0.0025))
			cam.quaternion.setFromEuler(_euler)
		}

		const handleMouseUp = (event) => {
			if (event.button === 2) isRightDragging.current = false
		}

		const handleContextMenu = (event) => {
			if (event.target?.tagName === 'CANVAS') event.preventDefault()
		}

		const handleWheel = (event) => {
			if (!controlsRef.current?.isLocked && isOverUiPanel(event.target)) return
			event.preventDefault()

			let delta = event.deltaY
			if (event.deltaMode === 1) delta *= 32
			else if (event.deltaMode === 2) delta *= 400
			if (delta === 0) return

			const clamped = Math.max(-240, Math.min(240, delta))
			const factor = Math.pow(WHEEL_SPEED_BASE, -clamped / 100)
			const nextSpeed = Math.max(MIN_SPEED, Math.min(MAX_SPEED, speedRef.current * factor))
			speedRef.current = nextSpeed

			window.dispatchEvent(
				new CustomEvent('terrain:speed', {
					detail: { speed: nextSpeed, minSpeed: MIN_SPEED, maxSpeed: MAX_SPEED },
				})
			)
		}

		document.addEventListener('keydown', handleKeyDown)
		document.addEventListener('keyup', handleKeyUp)
		window.addEventListener('blur', handleBlur)
		window.addEventListener('mousedown', handleMouseDown)
		window.addEventListener('mousemove', handleMouseMove)
		window.addEventListener('mouseup', handleMouseUp)
		window.addEventListener('contextmenu', handleContextMenu)
		window.addEventListener('wheel', handleWheel, { passive: false })

		return () => {
			document.removeEventListener('keydown', handleKeyDown)
			document.removeEventListener('keyup', handleKeyUp)
			window.removeEventListener('blur', handleBlur)
			window.removeEventListener('mousedown', handleMouseDown)
			window.removeEventListener('mousemove', handleMouseMove)
			window.removeEventListener('mouseup', handleMouseUp)
			window.removeEventListener('contextmenu', handleContextMenu)
			window.removeEventListener('wheel', handleWheel)
		}
	}, [])

	useFrame((state, delta) => {
		const { camera, clock } = state
		const dt = Math.min(delta, 0.1)
		const terrain = terrainRef.current
		const store = useTerrainStore.getState()

		// Handle one-shot teleport requests (e.g. GUI "Find Scenic Vista")
		if (store.cameraTeleport && terrain) {
			const req = store.cameraTeleport
			store.clearCameraTeleport()
			if (req === 'scenic') {
				const spot = terrain.findScenicSpot(true)
				if (spot) {
					camera.position.set(spot.x, spot.y, spot.z)
					camera.rotation.order = 'YXZ'
					camera.rotation.set(spot.pitch ?? -0.11, spot.yaw ?? camera.rotation.y, 0)
					velocity.current.set(0, 0, 0)
				}
			} else if (typeof req === 'object' && req.x !== undefined) {
				camera.position.set(req.x, req.y, req.z)
				if (Number.isFinite(req.speed)) {
					speedRef.current = Math.max(MIN_SPEED, Math.min(MAX_SPEED, req.speed))
				}
				if (req.pitch !== undefined || req.yaw !== undefined) {
					camera.rotation.order = 'YXZ'
					camera.rotation.set(req.pitch ?? camera.rotation.x, req.yaw ?? camera.rotation.y, 0)
				}
				velocity.current.set(0, 0, 0)
			}
		}

		// Movement input (works in both PointerLock and unlocked mode)
		const ms = moveState.current
		targetVelocity.current.set(0, 0, 0)

		if (ms.forward || ms.backward || ms.left || ms.right || ms.up || ms.down) {
			camera.getWorldDirection(direction.current)
			right.current.crossVectors(camera.up, direction.current).normalize()

			if (ms.forward) targetVelocity.current.add(direction.current)
			if (ms.backward) targetVelocity.current.sub(direction.current)
			if (ms.left) targetVelocity.current.add(right.current)
			if (ms.right) targetVelocity.current.sub(right.current)
			if (ms.up) targetVelocity.current.y += 1
			if (ms.down) targetVelocity.current.y -= 1

			if (targetVelocity.current.lengthSq() > 0) {
				const actualSpeed = speedRef.current * (ms.sprint ? sprintMultiplier : 1)
				targetVelocity.current.normalize().multiplyScalar(actualSpeed)
			}
		}

		// Smooth exponential velocity damping
		const alpha = 1 - Math.exp(-DAMPING * dt)
		velocity.current.lerp(targetVelocity.current, alpha)
		if (velocity.current.lengthSq() > 0.001) {
			camera.position.addScaledVector(velocity.current, dt)
		}

		// Terrain & ceiling clearance bounds
		let groundHeight = 0
		const waterLevel = terrain?.getWaterHeight(camera.position.x, camera.position.z) ?? 0
		if (terrain && terrain.rootEntriesRef.current.size > 0) {
			groundHeight = terrain.getHeight(camera.position.x, camera.position.z)
			const clearance = 1.72 + 1.28 * smoothstep(3, 12, speedRef.current)
			camera.userData.terrainClearance = clearance
			const minHeight = Math.max(groundHeight, waterLevel) + clearance
			if (camera.position.y < minHeight) {
				camera.position.y = minHeight
				if (velocity.current.y < 0) velocity.current.y = 0
			}
			if (camera.position.y > 15000) {
				camera.position.y = 15000
			}
		}

		// Dynamically scale camera near/far planes:
		// - `far` always encompasses the outermost nested clipmap horizon tier + sky dome.
		// - `near` scales smoothly with altitude above ground/water (0.5m on ground → 32m at altitude)
		//   to preserve 24-bit depth buffer precision across hundreds of kilometers without Z-fighting.
		const agl = Math.max(0, camera.position.y - Math.max(groundHeight, waterLevel))
		const targetNear = Math.max(0.5, Math.min(32.0, 0.5 + Math.max(0, agl - 25) * 0.015))
		const effectiveTiers = Math.max(
			1,
			Math.min(store.performanceDegraded ? 6 : MAX_HORIZON_TIERS, Math.floor(store.viewRange))
		)
		const horizonR = getNestedHorizonRadius(store.rootSize, effectiveTiers)
		const targetFar = Math.max(120000, horizonR * 3.0)
		const nearChanged = Math.abs(camera.near - targetNear) > Math.max(0.05, camera.near * 0.04)
		const farChanged = Math.abs(camera.far - targetFar) > 1000
		if (nearChanged || farChanged) {
			camera.near = targetNear
			camera.far = targetFar
			camera.updateProjectionMatrix()
		}

		// Emit lightweight telemetry to HUD at ~8Hz (zero 3D React re-renders)
		const elapsed = clock.getElapsedTime()
		if (elapsed - lastHudEmit.current > 0.125) {
			lastHudEmit.current = elapsed
			window.dispatchEvent(
				new CustomEvent('terrain:hud', {
					detail: {
						x: Math.round(camera.position.x),
						z: Math.round(camera.position.z),
						alt: Math.round(camera.position.y - store.waterHeight * store.terrainHeightScale),
						agl: Math.round(agl),
						speed: speedRef.current,
						locked: Boolean(controlsRef.current?.isLocked),
					},
				})
			)
		}
	})

	return (
		<>
			<PerspectiveCamera ref={cameraRef} makeDefault position={[0, 1650, 0]} fov={52} near={0.5} far={800000} />
			<PointerLockControls ref={controlsRef} camera={cameraRef.current} selector='#canvas canvas' />
		</>
	)
}

export default Camera
