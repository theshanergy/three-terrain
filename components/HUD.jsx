import { useState, useEffect, useRef } from 'react'
import useTerrainStore from '../store/terrainStore'
import { DEFAULT_SPEED, MAX_SPEED, MIN_SPEED } from '../config/renderer'

const MIN_SPEED_LOG = Math.log(MIN_SPEED)
const MAX_SPEED_LOG = Math.log(MAX_SPEED)

function formatSpeed(speed) {
	if (speed < 10) return `${speed.toFixed(1)} m/s`
	if (speed < 1000) return `${Math.round(speed)} m/s`
	const km = speed / 1000
	return `${km >= 10 ? km.toFixed(0) : km.toFixed(1)}k m/s`
}

function speedProgress(speed) {
	const clamped = Math.max(MIN_SPEED, Math.min(MAX_SPEED, speed))
	return (Math.log(clamped) - MIN_SPEED_LOG) / (MAX_SPEED_LOG - MIN_SPEED_LOG)
}

/**
 * Minimal, editorial bottom-left HUD showing live flight telemetry and
 * navigation controls. Toggled with the H key.
 */
export default function HUD() {
	const sceneLoaded = useTerrainStore((s) => s.sceneLoaded)
	const [visible, setVisible] = useState(true)
	const [hud, setHud] = useState({ x: 0, z: 0, alt: 0, agl: 0, speed: DEFAULT_SPEED, locked: false })
	const [speedActive, setSpeedActive] = useState(false)
	const speedTimerRef = useRef(null)

	useEffect(() => {
		const onHud = (e) => setHud(e.detail)
		const onSpeed = (e) => {
			setHud((prev) => ({ ...prev, speed: e.detail.speed }))
			setSpeedActive(true)
			if (speedTimerRef.current) clearTimeout(speedTimerRef.current)
			speedTimerRef.current = setTimeout(() => setSpeedActive(false), 900)
		}
		const onKey = (e) => {
			if (e.code === 'KeyH' && e.target?.tagName !== 'INPUT' && e.target?.tagName !== 'TEXTAREA') {
				setVisible((v) => !v)
			}
		}
		window.addEventListener('terrain:hud', onHud)
		window.addEventListener('terrain:speed', onSpeed)
		window.addEventListener('keydown', onKey)
		return () => {
			window.removeEventListener('terrain:hud', onHud)
			window.removeEventListener('terrain:speed', onSpeed)
			window.removeEventListener('keydown', onKey)
			if (speedTimerRef.current) clearTimeout(speedTimerRef.current)
		}
	}, [])

	if (!sceneLoaded || !visible) return null

	const pct = Math.round(speedProgress(hud.speed) * 100)

	return (
		<div className='fixed bottom-4 left-4 z-10 pointer-events-none select-none font-mono text-xs text-stone-200/90 bg-stone-950/60 backdrop-blur-md border border-amber-200/15 rounded-lg px-3.5 py-2.5 shadow-xl space-y-1'>
			<div className='flex items-center gap-3 text-[11px] tracking-wide'>
				<span className='inline-flex items-center gap-1.5 text-amber-300/95 font-medium'>
					<span className='w-1.5 h-1.5 rounded-full bg-amber-400/90' />
					{hud.locked ? 'FLY LOCKED (ESC)' : 'CLICK TO FLY · RMB DRAG'}
				</span>
				<span className='text-stone-500'>|</span>
				<span className='text-stone-400'>
					POS <span className='text-stone-100'>{hud.x}, {hud.z}</span>
				</span>
				<span className='text-stone-400'>
					ALT <span className='text-stone-100'>{hud.alt}m</span>
				</span>
				<span className='inline-flex items-center gap-1.5 text-stone-400'>
					SPD{' '}
					<span className={`transition-colors duration-200 ${speedActive ? 'text-amber-300 font-semibold' : 'text-stone-100'}`}>
						{formatSpeed(hud.speed)}
					</span>
					<span className='inline-block w-10 h-1 rounded-full bg-stone-700/80 overflow-hidden'>
						<span
							className={`block h-full rounded-full transition-colors duration-200 ${speedActive ? 'bg-amber-300' : 'bg-amber-400/70'}`}
							style={{ width: `${pct}%` }}
						/>
					</span>
				</span>
			</div>
			<div className='text-[10px] text-stone-400/90'>
				WASD / Arrows Move · Q/E Altitude · Shift Boost · Scroll Speed · H Hide HUD
			</div>
		</div>
	)
}
