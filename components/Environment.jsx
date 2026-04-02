import { memo } from 'react'

import Sun from './Sun'
import Sky from './Sky'
import Terrain from './Terrain'
import Grass from './Grass'

// Environment component
const SceneEnvironment = memo(() => {
	return (
		<>
			<Sun />
			<Sky />
			<Terrain />
			<Grass />
		</>
	)
})

export default SceneEnvironment
