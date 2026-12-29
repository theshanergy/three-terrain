import { TREE_WIND } from '../../config/environment'
import { TREE_PHASE_X, TREE_PHASE_Z, TREE_SQUALL_GLSL, WIND_GLSL } from '../environment/windField'

// Once individual twigs are subpixel, apply the same crown motion to the
// medium meshes and the baked canopy views. All sample the global squall field.
export const CROWN_WIND = /* glsl */ `
uniform vec3 uWindFrame;
${WIND_GLSL}
${TREE_SQUALL_GLSL}

vec2 crownSway(vec2 root, float height, float t) {
	if (uTreeWindLoad <= 0.005 || t <= 0.05) return vec2(0.0);
	vec2 p = root * uWindFrame.z + uWindFrame.xy;
	float wave = treeWindSquall(p);
	float phase = p.x * ${TREE_PHASE_X} + p.y * ${TREE_PHASE_Z};
	float swing = sin(uWindFlutterPhase * 0.95 + phase);
	float pulse = (0.34 + 0.44 * wave + (0.22 + 0.14 * wave) * swing)
	            * (1.0 + (uWindGust - 1.0) * (0.34 + 0.22 * wave));
	float bend = min(${TREE_WIND.maxCrownBend}, height * ${TREE_WIND.maxBendHeightRatio}) * t * t;
	float crossBend = 0.22 * (0.55 + 0.45 * wave) * cos(uWindFlutterPhase * 1.12 + phase * 1.3);
	return bend * uTreeWindLoad * (uWindDir * max(0.04, pulse) + vec2(-uWindDir.y, uWindDir.x) * crossBend);
}
`
