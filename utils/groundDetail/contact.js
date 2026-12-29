import { CustomBlending, DstColorFactor, ShaderMaterial, ZeroFactor } from 'three'
import contactVert from '../../shaders/groundDetail/contact.vert.glsl?raw'
import contactFrag from '../../shaders/groundDetail/contact.frag.glsl?raw'

export function contactMaterial() {
	return new ShaderMaterial({
		vertexShader: contactVert,
		fragmentShader: contactFrag,
		blending: CustomBlending, blendSrc: DstColorFactor, blendDst: ZeroFactor,
		depthWrite: false,
		polygonOffset: true, polygonOffsetUnits: -2, polygonOffsetFactor: -1,
	})
}
