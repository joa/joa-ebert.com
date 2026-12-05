// Advent Glow
// ###########
//
// Forward, additive HDR sprites for the Advent installation's light sources:
// the garland bulbs (kind 0) and the candle flames (kind 1). Their glow on the
// surroundings is a separate deferred pass (advent-lights.wgsl); this draws
// the sources themselves.
//
// Sprites are sized in pixels from their true world size but never drawn
// smaller than ~1 px of Gaussian. When that floor kicks in, the intensity is
// scaled by the lost area so the emitted energy stays constant: a distant bulb
// keeps the same brightness from frame to frame instead of popping in and out
// of the pixel grid as the camera drifts (the "glitter" sub-pixel sources give).

struct FrameUniforms {
  projectionMatrix: mat4x4f,
  viewMatrix: mat4x4f,
  invProjectionMatrix: mat4x4f,
  invViewMatrix: mat4x4f,
  viewProjectionMatrix: mat4x4f,
  invViewProjectionMatrix: mat4x4f,
  prevViewProjectionMatrix: mat4x4f,
  lightSpaceMatrix: mat4x4f,
  cameraPosition: vec3f,
  time: f32,
  sunDirection: vec3f,
  windTime: f32,
  moonDirection: vec3f,
  windStrength: f32,
  windDirection: vec2f,
  resolution: vec2f,
  sunAboveHorizon: f32,
  near: f32,
  far: f32,
  deltaTime: f32,
  cursorWorldPos: vec3f,
  cursorRadius: f32,
}

struct GlowUniforms {
  bulbGlow: f32,
  flameGlow: f32,
  haloStrength: f32,
  pad: f32,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> glow: GlowUniforms;

const KIND_BULB = 0.0;
const MIN_SIGMA_PX = 0.85;
const QUAD_CORNERS = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));

struct VertexInput {
  @builtin(vertex_index) vertexIndex: u32,
  @location(0) posRadius: vec4f,  // xyz world, w = source radius (wu)
  @location(1) colorSeed: vec4f,  // rgb, w = per-source random
  @location(2) state: vec4f,      // x = kind, y = flicker gain, zw = flame sway (wu)
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) offsetPx: vec2f,                          // x across, y along world-up on screen
  @location(1) @interpolate(flat) color: vec3f,
  @location(2) @interpolate(flat) sizePx: vec4f,         // core σ / flame half-width, flame half-height, halo σ, energy
  @location(3) @interpolate(flat) kindSway: vec4f,       // kind, sway (in flame half-widths), seed, unused
}

fn toPixels(clip: vec4f) -> vec2f {
  return clip.xy / clip.w * frame.resolution * 0.5;
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  let corner = QUAD_CORNERS[input.vertexIndex];
  let center = input.posRadius.xyz;
  let radiusWu = input.posRadius.w;
  let isBulb = input.state.x == KIND_BULB;

  let clip = frame.viewProjectionMatrix * vec4f(center, 1.0);
  let w = max(clip.w, 1e-3);
  let pxPerWu = frame.projectionMatrix[1][1] * frame.resolution.y * 0.5 / w;

  // Screen-space axes: "up" follows world up through the projection, so
  // flames stay upright under camera roll.
  let upClip = frame.viewProjectionMatrix * vec4f(center + vec3f(0.0, 0.1, 0.0), 1.0);
  var upPx = toPixels(upClip) - toPixels(clip);
  upPx = select(vec2f(0.0, 1.0), normalize(upPx), length(upPx) > 1e-4);
  let rightPx = vec2f(upPx.y, -upPx.x);

  let flicker = input.state.y;
  var sizePx: vec4f;
  var extentPx: f32;
  if (isBulb) {
    let trueSigma = radiusWu * 0.6 * pxPerWu;
    let sigma = max(trueSigma, MIN_SIGMA_PX);
    let halo = max(radiusWu * 3.2 * pxPerWu, 2.6 * frame.resolution.y / 900.0);
    sizePx = vec4f(sigma, sigma, halo, (trueSigma * trueSigma) / (sigma * sigma));
    extentPx = 3.0 * max(sigma, halo);
  } else {
    let trueHalfWidth = radiusWu * pxPerWu;
    let halfWidth = max(trueHalfWidth, MIN_SIGMA_PX);
    let halfHeight = max(radiusWu * 2.6 * flicker * pxPerWu, MIN_SIGMA_PX * 2.2);
    let halo = max(radiusWu * 9.0 * pxPerWu, 5.0 * frame.resolution.y / 900.0);
    let energy = min(1.0, (trueHalfWidth * radiusWu * 2.6 * pxPerWu) / (halfWidth * halfHeight));
    sizePx = vec4f(halfWidth, halfHeight, halo, energy);
    extentPx = max(2.6 * halo, 1.6 * halfHeight);
  }

  // Depth-test from a point nudged toward the eye: the flame's glow must not be
  // clipped by its own candle, and a bulb nested in needles still peeks out.
  let toEye = normalize(frame.cameraPosition - center);
  let biased = frame.viewProjectionMatrix * vec4f(center + toEye * select(0.25, 0.035, isBulb), 1.0);
  let offsetPx = corner * extentPx;
  let screenOffset = rightPx * offsetPx.x + upPx * offsetPx.y;
  let ndcOffset = screenOffset / (frame.resolution * 0.5);
  let position = vec4f(clip.xy + ndcOffset * clip.w, biased.z / biased.w * clip.w, clip.w);

  // Sway in units of the flame's half-width; tilts the tip, not the base.
  let sway = select(input.state.z / max(radiusWu, 1e-4), 0.0, isBulb);
  return VertexOutput(position, offsetPx, input.colorSeed.rgb * flicker, sizePx, vec4f(input.state.x, sway, input.colorSeed.w, 0.0));
}

fn gaussian(d2: f32, sigma: f32) -> f32 {
  return exp(-d2 / (2.0 * sigma * sigma));
}

fn bulb(input: VertexOutput) -> vec3f {
  let d2 = dot(input.offsetPx, input.offsetPx);
  let seed = input.kindSway.z;
  // A slow, shallow breath per bulb — warmth, not sparkle.
  let breath = 1.0 + 0.06 * sin(frame.time * (0.45 + seed * 0.35) + seed * 40.0);
  let core = gaussian(d2, input.sizePx.x) * input.sizePx.w;
  let halo = gaussian(d2, input.sizePx.z);
  // The filament runs hotter (whiter) than the glass around it.
  let filament = mix(input.color, vec3f(1.0, 0.86, 0.66), 0.55);
  return (filament * core * 22.0 + input.color * halo * 0.22 * glow.haloStrength) * breath * glow.bulbGlow;
}

// Teardrop in flame space: x across in half-widths, y along the flame in
// half-heights (−1 at the wick, +1 at the tip). The tip leans with the sway.
fn flame(input: VertexOutput) -> vec3f {
  let halfWidth = input.sizePx.x;
  let halfHeight = input.sizePx.y;
  var q = vec2f(input.offsetPx.x / halfWidth, input.offsetPx.y / halfHeight);
  let alongFlame = clamp(q.y * 0.5 + 0.5, 0.0, 1.0);
  q.x -= input.kindSway.y * alongFlame * alongFlame;
  let taper = mix(1.0, 0.28, smoothstep(-0.7, 1.0, q.y));
  let s = length(vec2f(q.x / taper, q.y));
  let body = 1.0 - smoothstep(0.55, 1.0, s);
  let coreShape = vec2f(q.x / 0.5, (q.y + 0.3) / 0.55);
  let core = exp(-dot(coreShape, coreShape) * 1.6);
  let blueBase = exp(-pow((q.y + 0.85) / 0.22, 2.0)) * (1.0 - smoothstep(0.4, 1.0, abs(q.x))) * 0.6;

  let energy = input.sizePx.w;
  let outer = vec3f(1.0, 0.36, 0.08) * body * 5.0;
  let inner = vec3f(1.0, 0.84, 0.58) * core * 18.0;
  let blue = vec3f(0.12, 0.25, 1.0) * blueBase * 2.0;
  let d2 = dot(input.offsetPx, input.offsetPx);
  let halo = input.color * gaussian(d2, input.sizePx.z) * 0.3 * glow.haloStrength;
  return ((outer + inner + blue) * energy * length(input.color) * 0.58 + halo) * glow.flameGlow;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
  let color = select(flame(input), bulb(input), input.kindSway.x == KIND_BULB);
  if (max(color.r, max(color.g, color.b)) < 1e-3) {
    discard;
  }
  return vec4f(color, 0.0);
}
