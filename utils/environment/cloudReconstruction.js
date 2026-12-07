import {
	BufferGeometry,
	DataTexture,
	Float32BufferAttribute,
	HalfFloatType,
	LinearFilter,
	Matrix3,
	Matrix4,
	Mesh,
	NoBlending,
	OrthographicCamera,
	Scene,
	ShaderMaterial,
	Vector2,
	Vector3,
	Vector4,
	WebGLRenderTarget,
} from 'three'
import { ATMOSPHERE_GLSL } from './atmosphere'
import { CLOUD_GLSL, CLOUD_UNIFORMS_GLSL } from './cloudMaterial'
import { CLOUD_JITTER_SIZE } from './cloudNoise'

const OVERSCAN = 1.15

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = position.xy * 0.5 + 0.5;
	gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const viewGlsl = /* glsl */ `
uniform mat4 uProjectionInverse;
uniform mat3 uViewRotation;
varying vec2 vUv;
vec3 cloudViewDir() {
	vec3 view = (uProjectionInverse * vec4(vUv * 2.0 - 1.0, 1.0, 1.0)).xyz;
	return normalize(uViewRotation * view);
}
`

const marchShader = /* glsl */ `
${ATMOSPHERE_GLSL}
${CLOUD_UNIFORMS_GLSL}
${viewGlsl}
uniform float uTime;
uniform vec3 uSunDirection;
uniform sampler2D uCloudJitter;
uniform vec2 uJitterOffset;
${CLOUD_GLSL}
void main() {
	float jitter = texture2D(uCloudJitter, (gl_FragCoord.xy + uJitterOffset) / ${CLOUD_JITTER_SIZE.toFixed(1)}).r;
	jitter = (jitter * 255.0 + 0.5) / 256.0;
	gl_FragColor = renderClouds(cloudViewDir(), uSunDirection, jitter);
}
`

const resolveShader = /* glsl */ `
${ATMOSPHERE_GLSL}
${viewGlsl}
uniform sampler2D uCurrent;
uniform sampler2D uHistory;
uniform vec2 uTexel;
uniform float uHistoryReady;
uniform mat4 uPreviousViewProjection;
uniform float uPreviousAltitude;
uniform vec2 uWindDelta;
uniform float uCloudBase;
uniform float uCloudTop;

void main() {
	vec4 filtered = vec4(0.0), sum = vec4(0.0), squareSum = vec4(0.0);
	vec4 lo = vec4(1e10), hi = vec4(-1e10);
	for (int y = -1; y <= 1; y++) {
		for (int x = -1; x <= 1; x++) {
			vec4 s = texture2D(uCurrent, vUv + vec2(float(x), float(y)) * uTexel);
			float w = float((x == 0 ? 2 : 1) * (y == 0 ? 2 : 1));
			filtered += s * w;
			sum += s;
			squareSum += s * s;
			lo = min(lo, s);
			hi = max(hi, s);
		}
	}
	filtered *= 0.0625;
	if (uHistoryReady < 0.5) {
		gl_FragColor = filtered;
		return;
	}

	vec3 dir = cloudViewDir();
	vec3 origin = vec3(0.0, ATM_RG + max(uAtmCamAlt, 1.0), 0.0);
	float t = max(atmRaySphere(origin, dir, ATM_RG + mix(uCloudBase, uCloudTop, 0.35)), 1.0);
	vec3 previousRay = dir * t + vec3(-uWindDelta.x, uAtmCamAlt - uPreviousAltitude, -uWindDelta.y);
	vec4 previousClip = uPreviousViewProjection * vec4(previousRay, 0.0);
	vec2 uv = previousClip.xy / previousClip.w * 0.5 + 0.5;
	if (previousClip.w <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
		gl_FragColor = filtered;
		return;
	}

	vec4 mean = sum / 9.0;
	vec4 sigma = sqrt(max(squareSum / 9.0 - mean * mean, vec4(0.0)));
	vec4 history = texture2D(uHistory, uv);
	history = clamp(history, max(lo, mean - 1.5 * sigma), min(hi, mean + 1.5 * sigma));
	gl_FragColor = mix(history, filtered, 0.12);
}
`

/**
 * Spatial + temporal volumetric cloud reconstruction buffer (exact port of offroadearth cloudReconstruction.ts).
 */
export function createCloudReconstruction(sky, steps, scale, maxWidth = 960) {
	const makeTarget = () =>
		new WebGLRenderTarget(1, 1, {
			type: HalfFloatType,
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			depthBuffer: false,
			stencilBuffer: false,
			generateMipmaps: false,
		})
	const current = makeTarget()
	const empty = new DataTexture(new Uint8Array(4), 1, 1)
	empty.needsUpdate = true
	let history = makeTarget()
	let resolved = makeTarget()

	const common = {
		uProjectionInverse: { value: new Matrix4() },
		uViewRotation: { value: new Matrix3() },
	}
	const march = new ShaderMaterial({
		vertexShader,
		fragmentShader: marchShader,
		uniforms: { ...sky, ...common, uJitterOffset: { value: new Vector2() } },
		defines: { CLOUD_STEPS: steps },
		depthTest: false,
		depthWrite: false,
		blending: NoBlending,
		toneMapped: false,
	})
	const resolve = new ShaderMaterial({
		vertexShader,
		fragmentShader: resolveShader,
		uniforms: {
			...common,
			uAtmCamAlt: sky.uAtmCamAlt,
			uCloudBase: sky.uCloudBase,
			uCloudTop: sky.uCloudTop,
			uCurrent: { value: current.texture },
			uHistory: { value: history.texture },
			uTexel: { value: new Vector2(1, 1) },
			uHistoryReady: { value: 0 },
			uPreviousViewProjection: { value: new Matrix4() },
			uPreviousAltitude: { value: 0 },
			uWindDelta: { value: new Vector2() },
		},
		depthTest: false,
		depthWrite: false,
		blending: NoBlending,
		toneMapped: false,
	})

	const geometry = new BufferGeometry()
	geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
	const quad = new Mesh(geometry, march)
	quad.frustumCulled = false
	const scene = new Scene()
	scene.add(quad)
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)

	const viewport = new Vector4()
	const viewRotation = new Matrix4()
	const viewProjection = sky.uCloudViewProjection.value
	const forward = new Vector3()
	const previousForward = new Vector3()
	const previousSun = new Vector3()
	const previousLight = new Vector3()
	const previousAmbient = new Vector3()
	const previousCloudFrame = new Vector3()
	let width = 0
	let height = 0
	let frame = 0
	let ready = false
	let previousTime = -1
	let previousAltitude = 0
	let previousCoverage = Number.NaN
	let previousAloftTime = 0

	return {
		reset() {
			ready = false
		},
		render(renderer, view) {
			renderer.getCurrentViewport(viewport)
			const rawW = viewport.z * scale
			const rawH = viewport.w * scale
			const capScale = rawW > maxWidth ? maxWidth / rawW : 1
			const w = Math.max(1, Math.ceil(rawW * capScale))
			const h = Math.max(1, Math.ceil(rawH * capScale))
			if (w !== width || h !== height) {
				width = w
				height = h
				for (const target of [current, history, resolved]) target.setSize(w, h)
				resolve.uniforms.uTexel.value.set(1 / w, 1 / h)
				ready = false
			}

			const time = sky.uTime.value
			const altitude = sky.uAtmCamAlt.value
			const sun = sky.uSunDirection.value
			const aloftTime = sky.uCloudAloftTime.value
			const cloudFrame = sky.uCloudFrame.value
			const aloftDelta = aloftTime - previousAloftTime
			const viewDx = cloudFrame.x - previousCloudFrame.x
			const viewDz = cloudFrame.y - previousCloudFrame.y
			const light = sky.uCloudSunE.value
			const ambient = sky.uCloudAmbient.value

			view.updateMatrixWorld()
			view.getWorldDirection(forward)
			if (
				Math.abs(sky.uCloudCoverage.value - previousCoverage) > 0.06 ||
				!sun.equals(previousSun) ||
				light.distanceToSquared(previousLight) > 0.01 ||
				ambient.distanceToSquared(previousAmbient) > 0.01 ||
				time < previousTime ||
				time - previousTime > 0.25 ||
				aloftDelta < 0 ||
				aloftDelta > 1 ||
				cloudFrame.z !== previousCloudFrame.z ||
				viewDx * viewDx + viewDz * viewDz > 200 * 200 ||
				Math.abs(altitude - previousAltitude) > 100 ||
				forward.dot(previousForward) < 0.8
			) {
				ready = false
			}

			common.uViewRotation.value.setFromMatrix4(view.matrixWorld)
			viewRotation.copy(view.matrixWorldInverse).setPosition(0, 0, 0)
			viewProjection.copy(view.projectionMatrix)
			viewProjection.elements[0] /= OVERSCAN
			viewProjection.elements[5] /= OVERSCAN
			common.uProjectionInverse.value.copy(viewProjection).invert()
			viewProjection.multiply(viewRotation)

			if (altitude >= sky.uCloudTop.value) {
				sky.uCloudResolved.value = empty
				sky.uCloudReady.value = 1
				ready = false
				return
			}

			march.uniforms.uJitterOffset.value.set(
				Math.floor(((frame * 0.754877666) % 1) * CLOUD_JITTER_SIZE),
				Math.floor(((frame * 0.569840296) % 1) * CLOUD_JITTER_SIZE),
			)
			resolve.uniforms.uHistoryReady.value = ready ? 1 : 0
			resolve.uniforms.uHistory.value = history.texture
			const wind = sky.uCloudWind.value
			resolve.uniforms.uWindDelta.value.set(
				(wind.x * aloftDelta - viewDx) / cloudFrame.z,
				(wind.y * aloftDelta - viewDz) / cloudFrame.z,
			)

			const target = renderer.getRenderTarget()
			const cubeFace = renderer.getActiveCubeFace()
			const mip = renderer.getActiveMipmapLevel()
			const autoClear = renderer.autoClear
			try {
				renderer.autoClear = false
				quad.material = march
				renderer.setRenderTarget(current)
				renderer.render(scene, camera)
				quad.material = resolve
				renderer.setRenderTarget(resolved)
				renderer.render(scene, camera)
			} finally {
				renderer.setRenderTarget(target, cubeFace, mip)
				renderer.autoClear = autoClear
			}

			sky.uCloudResolved.value = resolved.texture
			sky.uCloudReady.value = 1
			const swap = history
			history = resolved
			resolved = swap
			resolve.uniforms.uPreviousViewProjection.value.copy(viewProjection)
			resolve.uniforms.uPreviousAltitude.value = altitude
			previousTime = time
			previousAltitude = altitude
			previousAloftTime = aloftTime
			previousCloudFrame.copy(cloudFrame)
			previousCoverage = sky.uCloudCoverage.value
			previousSun.copy(sun)
			previousLight.copy(light)
			previousAmbient.copy(ambient)
			previousForward.copy(forward)
			ready = true
			frame++
		},
		dispose() {
			for (const target of [current, history, resolved]) target.dispose()
			geometry.dispose()
			march.dispose()
			resolve.dispose()
			empty.dispose()
			sky.uCloudResolved.value = null
			sky.uCloudReady.value = 0
		},
	}
}
