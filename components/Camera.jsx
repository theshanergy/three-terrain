import { useRef, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import { PointerLockControls, PerspectiveCamera } from '@react-three/drei'
import { Vector3, Euler } from 'three'

import { useTerrainContext } from '../context/TerrainContext'
import useTerrainStore from '../store/terrainStore'
import { NO_REFLECTION_LAYER } from '../config/renderer'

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

const MIN_SPEED = 3
const MAX_SPEED = 10000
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

const Camera = ({ speed = 150, sprintMultiplier = 2.5 }) => {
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
			const waterLevel = terrain.waterHeight * terrain.terrainHeightScale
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
		if (terrain && terrain.rootEntriesRef.current.size > 0) {
			groundHeight = terrain.getHeight(camera.position.x, camera.position.z)
			const waterLevel = terrain.waterHeight * terrain.terrainHeightScale
			const minHeight = Math.max(groundHeight, waterLevel) + 3.0
			if (camera.position.y < minHeight) {
				camera.position.y = minHeight
				if (velocity.current.y < 0) velocity.current.y = 0
			}
			if (camera.position.y > 15000) {
				camera.position.y = 15000
			}
		}

		// Emit lightweight telemetry to HUD at ~8Hz (zero 3D React re-renders)
		const elapsed = clock.getElapsedTime()
		if (elapsed - lastHudEmit.current > 0.125) {
			lastHudEmit.current = elapsed
			const waterLevel = terrain ? terrain.waterHeight * terrain.terrainHeightScale : 0
			window.dispatchEvent(
				new CustomEvent('terrain:hud', {
					detail: {
						x: Math.round(camera.position.x),
						z: Math.round(camera.position.z),
						alt: Math.round(camera.position.y - waterLevel),
						agl: Math.round(Math.max(0, camera.position.y - Math.max(groundHeight, waterLevel))),
						speed: speedRef.current,
						locked: Boolean(controlsRef.current?.isLocked),
					},
				})
			)
		}
	})

	return (
		<>
			<PerspectiveCamera ref={cameraRef} makeDefault position={[0, 1650, 0]} fov={52} near={0.5} far={60000} />
			<PointerLockControls ref={controlsRef} camera={cameraRef.current} selector='#canvas canvas' />
		</>
	)
}

export default Camera
