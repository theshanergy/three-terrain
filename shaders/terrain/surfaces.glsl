// An array lookup keeps the total below WebGL2's 16 fragment samplers even
// with cascaded shadows. Indices and layer controls come from the material.
uniform highp sampler2DArray uAlbedo;
uniform highp sampler2DArray uRelief;
const mat2 ALT_ROT = mat2(-0.39430339, 0.91898033, -0.91898033, -0.39430339);
const mat2 AXIS = mat2(1.0);

struct Layer {
	float id;
	vec2 freq;
	vec3 tint;
	float weight;
};
struct Layers {
	Layer a;
	Layer b;
	Layer c;
};

struct Choices {
	vec3 index;
	vec3 weights;
	float uncovered;
};

// Insert a weight into three sorted lanes. Carry just the layer indices
// through selection, then fetch the palette for the winning scans once.
void deposit(inout Choices stack, float index, float opacity) {
	float w = clamp(opacity, 0.0, 1.0) * stack.uncovered;
	stack.uncovered -= w;
	bvec3 above = greaterThan(vec3(w), stack.weights);
	vec3 ids = mix(stack.index, vec3(index), above);
	stack.index = mix(ids, stack.index.xxy, bvec3(false, above.xy));
	stack.weights = vec3(max(w, stack.weights.x),
		clamp(w, stack.weights.y, stack.weights.x), clamp(w, stack.weights.z, stack.weights.y));
}

Layer lookupLayer(float index, float weight) {
	int i = int(index) * 2;
	vec4 scan = uPalette[i];
	return Layer(scan.x, scan.yz, uPalette[i + 1].rgb, weight);
}

struct Surface {
	vec3 color;
	vec3 bump;
	float height;
	float rough;
};

Surface blendSurface(Surface a, Surface b, float t) {
	return Surface(mix(a.color, b.color, t), mix(a.bump, b.bump, t),
		mix(a.height, b.height, t), mix(a.rough, b.rough, t));
}

// Derivatives are captured once, before any non-uniform layer or axis
// branches. This keeps trilinear and anisotropic filtering continuous.
vec3 pixelX, pixelY;
vec3 surfacePoint;
vec3 axes;
float variant, distanceM, normalFade;
vec2 patchA, patchB;
vec2 coarseWarp;
vec2 fractureWarp;

Surface samplePlane(float id, vec2 p, vec2 dx, vec2 dy, float scale, mat2 spin, bool coarse) {
	vec2 uv = spin * (p * scale);
	vec2 sx = spin * (dx * scale);
	vec2 sy = spin * (dy * scale);
	vec3 at = vec3(uv, id);
	vec3 color = textureGrad(uAlbedo, at, sx, sy).rgb;
	if (normalFade < 0.005 && !coarse) return Surface(color, vec3(0.0), 0.5, 0.85);
	vec4 relief = textureGrad(uRelief, at, sx, sy);
	// Scans have OpenGL normals and the arrays keep the top-first row order
	// of the original images. Rotate gradients back into the projection plane.
	vec2 grad = ((relief.rg - 0.5) * vec2(2.0, -2.0)) * spin;
	return Surface(color, vec3(grad.x, 0.0, grad.y), relief.b, relief.a);
}

Surface groundSample(Layer layer) {
	float id = layer.id;
	float rockScale = id == SCAN_GRANITE || id == SCAN_TALUS || id == SCAN_JOINTED ? 3.0 : 1.0;
	float fade = smoothstep(15.0, 125.0, distanceM / rockScale);
	float coarseLevel = 0.88 * fade + 0.12 * smoothstep(100.0, 370.0, distanceM / rockScale);
	vec2 p = surfacePoint.xz;
	Surface s;
	if (coarseLevel < 0.998) {
		if (variant < 0.999) s = samplePlane(id, p + patchA, pixelX.xz, pixelY.xz, layer.freq.x, AXIS, false);
		if (variant > 0.001) {
			Surface second = samplePlane(id, p + patchB, pixelX.xz, pixelY.xz, layer.freq.x * 0.74, ALT_ROT, false);
			if (variant >= 0.999) s = second;
			else {
				float influence = clamp(variant + 2.0 * variant * (1.0 - variant) * (second.height - s.height), 0.0, 1.0);
				s = blendSurface(s, second, influence);
			}
		}
	}
	if (coarseLevel > 0.002) {
		Surface farField = samplePlane(id, p + coarseWarp, pixelX.xz, pixelY.xz, layer.freq.y, MACRO_ROT, true);
		farField.bump *= mix(0.62, 0.23, smoothstep(350.0, 2100.0, distanceM));
		if (coarseLevel >= 0.998) return farField;
		s = blendSurface(s, farField, coarseLevel);
	}
	return s;
}

Surface sideSample(Layer layer, vec2 p, vec2 dx, vec2 dy) {
	// Opposing sets of joints cut the intrusive rock. Sedimentary bedding
	// stays flatter. Shear across both elevation and strike so the same
	// vertical column never repeats all the way from talus to summit.
	bool bed = layer.id == SCAN_BEDS || layer.id == SCAN_SANDSTONE;
	mat2 strike = bed ? mat2(0.998, 0.057, -0.057, 0.998)
		: layer.id == SCAN_JOINTED ? mat2(0.795, -0.607, 0.607, 0.795)
		: mat2(0.923, 0.385, -0.385, 0.923);
	vec2 offset = fractureWarp * (bed ? vec2(0.79, 0.25) : vec2(1.0));
	float fade = smoothstep(42.0, 685.0, distanceM);
	Surface coarse = samplePlane(layer.id, p + offset, dx, dy, layer.freq.y, strike, true);
	coarse.bump *= bed ? 0.81 : 1.18;
	if (fade > 0.998) return coarse;
	Surface fine = samplePlane(layer.id, p, dx, dy, layer.freq.x, bed ? AXIS : ALT_ROT, false);
	return blendSurface(fine, coarse, mix(0.19 + 0.34 * variant, 1.0, fade));
}

Surface projectSurface(Layer layer) {
	Surface s = Surface(vec3(0.0), vec3(0.0), 0.0, 0.0);
	if (axes.y > 0.002) s = groundSample(layer);
	if (axes.x > 0.002) {
		Surface x = sideSample(layer, vec2(surfacePoint.z, -surfacePoint.y),
			vec2(pixelX.z, -pixelX.y), vec2(pixelY.z, -pixelY.y));
		x.bump = vec3(0.0, -x.bump.z, x.bump.x);
		s = blendSurface(s, x, axes.x / (axes.x + axes.y));
	}
	if (axes.z > 0.002) {
		Surface z = sideSample(layer, vec2(surfacePoint.x, -surfacePoint.y),
			vec2(pixelX.x, -pixelX.y), vec2(pixelY.x, -pixelY.y));
		z.bump = vec3(z.bump.x, -z.bump.z, 0.0);
		s = blendSurface(s, z, axes.z);
	}
	s.color *= layer.tint;
	return s;
}

Surface combineLayers(Layers stack) {
	Surface s = projectSurface(stack.a);
	float w = stack.a.weight;
	if (stack.b.weight > 0.008) {
		Surface b = projectSurface(stack.b);
		w += stack.b.weight;
		float a = stack.b.weight / w;
		s = blendSurface(s, b, clamp(a + 2.2 * (b.height - s.height) * a * (1.0 - a), 0.0, 1.0));
	}
	if (stack.c.weight > 0.025) {
		Surface c = projectSurface(stack.c);
		float cWeight = stack.c.weight * smoothstep(0.025, 0.08, stack.c.weight);
		float a = cWeight / (w + cWeight);
		s = blendSurface(s, c, clamp(a + 1.6 * (c.height - s.height) * a * (1.0 - a), 0.0, 1.0));
	}
	return s;
}
