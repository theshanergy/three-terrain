import { useState, useEffect } from 'react'
import useTerrainStore from '../store/terrainStore'

/**
 * Minimal, non-blocking bottom-left HUD showing live flight telemetry and
 * navigation controls. Toggled with the H key.
 */
export default function HUD() {
	const sceneLoaded = useTerrainStore((s) => s.sceneLoaded)
	const [visible, setVisible] = useState(true)
	const [hud, setHud] = useState({ x: 0, z: 0, alt: 0, agl: 0, speed: 150, locked: false })

	useEffect(() => {
		const onHud = (e) => setHud(e.detail)
		const onKey = (e) => {
			if (e.code === 'KeyH' && e.target?.tagName !== 'INPUT' && e.target?.tagName !== 'TEXTAREA') {
				setVisible((v) => !v)
			}
		}
		window.addEventListener('terrain:hud', onHud)
		window.addEventListener('keydown', onKey)
		return () => {
			window.removeEventListener('terrain:hud', onHud)
			window.removeEventListener('keydown', onKey)
		}
	}, [])

	if (!sceneLoaded || !visible) return null

	return (
		<div className='fixed bottom-4 left-4 z-10 pointer-events-none select-none font-mono text-xs text-stone-200/90 bg-stone-950/65 backdrop-blur-md border border-stone-700/50 rounded-lg px-3.5 py-2.5 shadow-lg space-y-1'>
			<div className='flex items-center gap-3 text-[11px] tracking-wide'>
				<span className='text-emerald-400 font-semibold'>
					{hud.locked ? 'FLY LOCKED (ESC)' : 'CLICK TO FLY · RMB DRAG'}
				</span>
				<span className='text-stone-400'>|</span>
				<span>
					POS <span className='text-stone-100'>{hud.x}, {hud.z}</span>
				</span>
				<span>
					ALT <span className='text-stone-100'>{hud.alt}m</span>
				</span>
				<span>
					SPD <span className='text-stone-100'>{hud.speed}</span>
				</span>
			</div>
			<div className='text-[10px] text-stone-400'>
				WASD / Arrows Move · Q/E Altitude · Shift Boost · Scroll Speed · H Hide HUD
			</div>
		</div>
	)
}
