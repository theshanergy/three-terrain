import { useLoader, useThree } from '@react-three/fiber'
import { LoadingManager, RepeatWrapping } from 'three'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import basisUrl from 'three/addons/libs/basis/basis_transcoder.js?url'
import wasmUrl from 'three/addons/libs/basis/basis_transcoder.wasm?url'

const files = ['/assets/surfaces/albedo.ktx2', '/assets/surfaces/detail.ktx2']

// The decoder ships with Three and is emitted with the other build assets.
// A private manager keeps this URL mapping away from models and other loaders.
function configure(loader, renderer) {
	loader.manager = new LoadingManager().setURLModifier(url => {
		if (url === 'basis_transcoder.js') return basisUrl
		if (url === 'basis_transcoder.wasm') return wasmUrl
		return url
	})
	loader.detectSupport(renderer).setWorkerLimit(2)
}

export default function useSurfaceArrays() {
	const gl = useThree(state => state.gl)
	const arrays = useLoader(KTX2Loader, files, loader => configure(loader, gl))
	for (const texture of arrays) {
		texture.wrapS = texture.wrapT = RepeatWrapping
		texture.anisotropy = 4
	}
	return arrays
}
