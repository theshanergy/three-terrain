import { useMemo, useEffect, useRef } from 'react'

import useTerrainStore from '../store/terrainStore'
import { useTerrainContext } from '../context/TerrainContext'
import useTerrainGeometry from '../hooks/useTerrainGeometry'
import useTerrainMaterial from '../hooks/useTerrainMaterial'
import useWaterMaterial from '../hooks/useWaterMaterial'
import Vegetation from './Vegetation'

const VEGETATION_ZONE_SIZE = 512

const Terrain = () => {
	const terrain = useTerrainContext()
	const { heightmapTexture, detailTexture, terrainSize } = terrain

	// Create terrain material with erosion textures
	const terrainMaterial = useTerrainMaterial(heightmapTexture, detailTexture)
	const waterMaterial = useWaterMaterial()

	// Create terrain + water geometry
	const { terrainGeometry, waterGeometry } = useTerrainGeometry()

	// Track geometry for disposal
	const terrainGeomRef = useRef(null)
	const waterGeomRef = useRef(null)

	useEffect(() => {
		if (terrainGeomRef.current && terrainGeomRef.current !== terrainGeometry) {
			terrainGeomRef.current.dispose()
		}
		terrainGeomRef.current = terrainGeometry
		return () => {
			if (terrainGeomRef.current) terrainGeomRef.current.dispose()
		}
	}, [terrainGeometry])

	useEffect(() => {
		if (waterGeomRef.current && waterGeomRef.current !== waterGeometry) {
			waterGeomRef.current.dispose()
		}
		waterGeomRef.current = waterGeometry
		return () => {
			if (waterGeomRef.current) waterGeomRef.current.dispose()
		}
	}, [waterGeometry])

	// Create vegetation zones covering the terrain area
	const vegetationZones = useMemo(() => {
		if (!terrainSize) return []
		const count = Math.ceil(terrainSize / VEGETATION_ZONE_SIZE)
		const halfTerrain = terrainSize / 2
		const zones = []
		for (let x = 0; x < count; x++) {
			for (let z = 0; z < count; z++) {
				zones.push({
					key: `zone-${x}-${z}`,
					centerX: (x + 0.5) * VEGETATION_ZONE_SIZE - halfTerrain,
					centerZ: (z + 0.5) * VEGETATION_ZONE_SIZE - halfTerrain,
					size: VEGETATION_ZONE_SIZE,
					lod: 0,
				})
			}
		}
		return zones
	}, [terrainSize])

	return (
		<group name='Terrain'>
			{terrainMaterial && terrainGeometry && <mesh geometry={terrainGeometry} material={terrainMaterial} receiveShadow castShadow />}
			{waterMaterial && waterGeometry && <mesh geometry={waterGeometry} material={waterMaterial} />}
			{vegetationZones.map((zone) => (
				<Vegetation key={zone.key} node={zone} />
			))}
		</group>
	)
}

export default Terrain
