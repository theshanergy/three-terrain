import React from 'react'
import useTerrainStore from '../store/terrainStore'

export default function Loader() {
	const sceneLoaded = useTerrainStore((state) => state.sceneLoaded)

	if (sceneLoaded) return null

	return (
		<div className='absolute inset-0 flex items-center justify-center z-20 bg-stone-950/92 backdrop-blur-sm'>
			<div className='flex flex-col items-center gap-4'>
				<div className='w-9 h-9 rounded-full border-2 border-amber-200/20 border-t-amber-300 animate-spin' />
				<div className='text-center space-y-1'>
					<h3 className='text-xs uppercase tracking-[0.25em] text-amber-100/90 font-medium'>
						Loading Terrain
					</h3>
				</div>
			</div>
		</div>
	)
}
