import { useMemo, memo } from 'react'

import useTerrainGeometry from '../hooks/useTerrainGeometry'
import { edgeStitchEqual } from '../utils/terrain/quadtree'

const arePropsEqual = (prevProps, nextProps) =>
	prevProps.node.key === nextProps.node.key &&
	prevProps.terrainMaterial === nextProps.terrainMaterial &&
	prevProps.waterMaterial === nextProps.waterMaterial &&
	edgeStitchEqual(prevProps.edgeStitchInfo, nextProps.edgeStitchInfo)

const TerrainTile = memo(({ node, edgeStitchInfo, terrainMaterial, waterMaterial }) => {
	const { centerX, centerZ } = node
	const position = useMemo(() => [centerX, 0, centerZ], [centerX, centerZ])

	const { terrainGeometry, waterGeometry } = useTerrainGeometry(node, edgeStitchInfo)

	return (
		<group position={position}>
			{terrainMaterial && <mesh geometry={terrainGeometry} material={terrainMaterial} receiveShadow />}
			{waterMaterial && waterGeometry && <mesh geometry={waterGeometry} material={waterMaterial} />}
		</group>
	)
}, arePropsEqual)

export default TerrainTile
