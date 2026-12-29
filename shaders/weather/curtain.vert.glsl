attribute vec4 aPhase;
uniform vec4 uOffsets[3];
uniform vec3 uVelocities[3];
uniform vec3 uWindFrame;
uniform float uWindTime;
uniform vec2 uWindTravel;
uniform float uWindStrength;
%%SQUALL%%
%%STREAK%%

void main() {
	int band = gl_InstanceID % 3;
	vec4 offset = uOffsets[band];
	vec3 local = (fract(aPhase.xyz + offset.xyz) - 0.5) * offset.w;
	vec2 world = (cameraPosition.xz + local.xz) * uWindFrame.z + uWindFrame.xy;
	float squall = treeWindSquall(world);
	float windEnergy = smoothstep(2.5, 11.0, uWindStrength);
	float curtain = mix(1.0, 0.44 + 1.03 * squall * squall, windEnergy * (0.37 + 0.63 * uRain));
	// Wrapping all particles beyond a soft spherical boundary avoids
	// reappearing drops at opposite edges when looking up or down.
	float range = length(local) / offset.w;
	float fade = 1.0 - smoothstep(0.36, 0.50, range);
	float size = 0.21 * float(band) + 0.58 * aPhase.w;
	float shelter = canopyAt(local);
	vShape = position.xy;
	vOpacity = 0.0;
	streak(local, uVelocities[band], size, fade * curtain * (1.0 - 0.65 * shelter));
}
