import { useRef, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import { PointerLockControls, PerspectiveCamera } from '@react-three/drei'
import { Vector3 } from 'three'

import { useTerrainContext } from '../context/TerrainContext'
import { NO_REFLECTION_LAYER } from '../config/renderer'

const KEY_MAP = {
	KeyW: 'forward',
	KeyS: 'backward',
	KeyA: 'left',
	KeyD: 'right',
	KeyE: 'up',
	KeyQ: 'down',
	ShiftLeft: 'sprint',
	ShiftRight: 'sprint',
}

const Camera = ({ speed = 150, sprintMultiplier = 2 }) => {
	const cameraRef = useRef()
	const controlsRef = useRef()
	const velocity = useRef(new Vector3())
	const direction = useRef(new Vector3())
	const right = useRef(new Vector3())
	const moveState = useRef({
		forward: false,
		backward: false,
		left: false,
		right: false,
		up: false,
		down: false,
		sprint: false,
	})

	// Get terrain context - use the ref for non-reactive access in useFrame
	const { ref: terrainRef } = useTerrainContext()

	// The main camera renders reflection-excluded objects (grass); the water
	// mirror camera keeps the default mask and skips them.
	useEffect(() => {
		cameraRef.current?.layers.enable(NO_REFLECTION_LAYER)
	}, [])

	// Handle keyboard input
	useEffect(() => {
		const handleKeyDown = (event) => {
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

		document.addEventListener('keydown', handleKeyDown)
		document.addEventListener('keyup', handleKeyUp)

		return () => {
			document.removeEventListener('keydown', handleKeyDown)
			document.removeEventListener('keyup', handleKeyUp)
		}
	}, [])

	// Handle movement
	useFrame((state, delta) => {
		const { camera } = state

		// Apply elevation bounds unconditionally to prevent clipping under terrain or flying too high
		// Use ref.current to get latest terrain without causing re-renders
		const terrain = terrainRef.current
		if (terrain) {
			const terrainHeight = terrain.getHeight(camera.position.x, camera.position.z)

			// Keep camera at least 2 units above terrain
			const minHeight = terrainHeight + 2.0
			if (camera.position.y < minHeight) {
				camera.position.y = minHeight
			}

			// Prevent flying too high
			const maxHeight = 10000
			if (camera.position.y > maxHeight) {
				camera.position.y = maxHeight
			}
		}

		if (!controlsRef.current?.isLocked) return

		const actualSpeed = speed * (moveState.current.sprint ? sprintMultiplier : 1)

		// Get camera direction
		camera.getWorldDirection(direction.current)

		// Calculate right vector
		right.current.crossVectors(camera.up, direction.current).normalize()

		// Reset velocity
		velocity.current.set(0, 0, 0)

		// Forward/Backward
		if (moveState.current.forward) {
			velocity.current.add(direction.current)
		}
		if (moveState.current.backward) {
			velocity.current.sub(direction.current)
		}

		// Left/Right
		if (moveState.current.left) {
			velocity.current.add(right.current)
		}
		if (moveState.current.right) {
			velocity.current.sub(right.current)
		}

		// Up/Down
		if (moveState.current.up) {
			velocity.current.y += 1
		}
		if (moveState.current.down) {
			velocity.current.y -= 1
		}

		// Normalize and apply speed
		if (velocity.current.length() > 0) {
			velocity.current.normalize().multiplyScalar(actualSpeed * delta)
			camera.position.add(velocity.current)
		}
	})


	return (
		<>
			<PerspectiveCamera ref={cameraRef} makeDefault position={[0, 150, 0]} fov={60} near={0.1} far={50000} />
			<PointerLockControls ref={controlsRef} camera={cameraRef.current} selector='#canvas canvas' />
		</>
	)
}

export default Camera
