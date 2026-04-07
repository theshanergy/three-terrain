import { useMemo } from 'react'

import { useTerrainContext, useGrassMapContext } from '../context/TerrainContext'
import useQuadtreeLOD from '../hooks/useQuadtreeLOD'
import useTerrainMaterial from '../hooks/useTerrainMaterial'
import useWaterMaterial from '../hooks/useWaterMaterial'
import TerrainTile from './TerrainTile'
import Vegetation from './Vegetation'
import Grass from './Grass'

/**
 * Terrain - Camera-driven infinite LOD terrain using a grid of quadtree roots.
 * As the camera moves, root chunks are created/removed around it (viewRange).
 * Each root is a QuadtreeNode that subdivides based on camera distance (lodSplitFactor).
 * Each root owns stable terrain data shared by all of its child LOD tiles.
 */
const Terrain = () => {
	const terrain = useTerrainContext()
	const { rootEntries, setActiveRoots } = terrain
	const { detailTexture } = useGrassMapContext()

	const terrainMaterials = useTerrainMaterial(rootEntries, detailTexture)
	const waterMaterial = useWaterMaterial()

	const leafTiles = useQuadtreeLOD(setActiveRoots)

	const readyLeafTiles = useMemo(
		() => leafTiles.filter(({ rootKey }) => rootEntries.has(rootKey) && terrainMaterials.has(rootKey)),
		[leafTiles, rootEntries, terrainMaterials]
	)

	return (
		<group name='Terrain'>
			{readyLeafTiles.map(({ node, rootKey, edgeStitchInfo }) => (
				<TerrainTile
					key={node.key}
					node={node}
					edgeStitchInfo={edgeStitchInfo}
					terrainMaterial={terrainMaterials.get(rootKey) ?? null}
					waterMaterial={waterMaterial}
				/>
			))}
			<Vegetation leafTiles={readyLeafTiles} />
			<Grass />
		</group>
	)
}

export default Terrain


