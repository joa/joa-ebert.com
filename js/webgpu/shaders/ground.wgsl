// Ground
// ######
//
// Ground plane with heightmap displacement, outputs to G-buffer.

#include "gbuffer.inc.wgsl"
#include "snow.inc.wgsl"
#include "moss.inc.wgsl"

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
  snowCover: f32,
}

struct GroundUniforms {
  moss: f32,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var groundHeightmap: texture_2d<f32>;
@group(1) @binding(1) var groundHeightmapSampler: sampler;
@group(1) @binding(2) var<uniform> ground: GroundUniforms;
@group(1) @binding(3) var mossTex: texture_2d<f32>; // rgb colour, a height
@group(1) @binding(4) var mossSampler: sampler;
@group(1) @binding(5) var letterShadeTex: texture_2d<f32>;
@group(1) @binding(6) var letterShadeSampler: sampler;

const MOSS_TILE_WU: f32 = 0.7;
const MOSS_TEXEL: f32 = 1.0 / 512.0;
const MOSS_RELIEF: f32 = 1.6;

struct VertexInput {
  @location(0) position: vec3f,
  @location(1) texCoord: vec2f,
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) texCoord: vec2f,
  @location(1) worldPos: vec3f,
  @location(2) normal: vec3f,
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  let hmUV = input.position.xz / 80.0 + 0.5;
  let hmData = textureSampleLevel(groundHeightmap, groundHeightmapSampler, hmUV, 0.0);
  let h = hmData.r;
  let nx = hmData.g * 2.0 - 1.0;
  let nz = hmData.b * 2.0 - 1.0;
  let ny = sqrt(max(0.0, 1.0 - nx * nx - nz * nz));
  let worldPos = vec4f(input.position.x, h + snowSurfaceHeightCoarse(input.position.xz, frame.snowCover), input.position.z, 1.0);
  return VertexOutput(
    frame.projectionMatrix * frame.viewMatrix * worldPos,
    input.texCoord,
    worldPos.xyz,
    normalize(vec3f(nx, ny, nz)),
  );
}

fn hash2d(p: vec2f) -> f32 {
  var q = fract(p * vec2f(0.1031, 0.1030));
  q += dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x);
}

fn valueNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash2d(i);
  let b = hash2d(i + vec2f(1.0, 0.0));
  let c = hash2d(i + vec2f(0.0, 1.0));
  let d = hash2d(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn rot2(p: vec2f, a: f32) -> vec2f {
  let c = cos(a);
  let s = sin(a);
  return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}

fn leafNoise(p: vec2f, angle: f32) -> f32 {
  let q = rot2(p, angle);
  return valueNoise(q * vec2f(8.0, 1.0));
}

fn bladeLayer(p: vec2f) -> f32 {
  return leafNoise(p, 0.00) * 0.38
       + leafNoise(p, 1.05) * 0.34
       + leafNoise(p, -0.87) * 0.28;
}

fn patchNoise(p: vec2f) -> f32 {
  return valueNoise(p * 0.30) * 0.55
       + valueNoise(p * 0.92) * 0.30
       + valueNoise(p * 2.70) * 0.15;
}

fn bumpGrad(p: vec2f) -> vec2f {
  let e = 0.05;
  let h0 = bladeLayer(p * 11.0) + valueNoise(p * 6.0) * 0.35;
  let hR = bladeLayer((p + vec2f(e, 0.0)) * 11.0) + valueNoise((p + vec2f(e, 0.0)) * 6.0) * 0.35;
  let hU = bladeLayer((p + vec2f(0.0, e)) * 11.0) + valueNoise((p + vec2f(0.0, e)) * 6.0) * 0.35;
  return vec2f(h0 - hR, h0 - hU) * (1.0 / e * 0.60);
}

@fragment
fn fragmentMain(input: VertexOutput) -> GBufferOutput {
  let xz = input.worldPos.xz;

  // Sampled before any branch: textureSample needs uniform control flow.
  let mossUV = xz / MOSS_TILE_WU;
  let moss = textureSample(mossTex, mossSampler, mossUV);
  let mossRight = textureSample(mossTex, mossSampler, mossUV + vec2f(2.0 * MOSS_TEXEL, 0.0)).a;
  let mossDown = textureSample(mossTex, mossSampler, mossUV + vec2f(0.0, 2.0 * MOSS_TEXEL)).a;
  let letterShade = textureSample(letterShadeTex, letterShadeSampler, letterShadeUV(xz)).r;

  let soil = mix(vec3f(0.11, 0.19, 0.07), vec3f(0.18, 0.13, 0.07), 0.2);
  let darkLeaf = vec3f(0.11, 0.19, 0.07);
  let midLeaf = vec3f(0.22, 0.35, 0.13);
  let litLeaf = vec3f(0.34, 0.48, 0.20);
  let dry = vec3f(0.34, 0.32, 0.14);

  let pn = patchNoise(xz);
  var base = mix(soil, darkLeaf, smoothstep(0.18, 0.50, pn));
  base = mix(base, midLeaf, smoothstep(0.40, 0.70, pn));
  base = mix(base, litLeaf, smoothstep(0.68, 0.88, pn) * 0.40);

  let bl = bladeLayer(xz * 12.0);
  base *= 0.80 + bl * 0.32;

  let blFine = bladeLayer(xz * 26.0);
  base *= 0.88 + blFine * 0.18;

  let dryN = valueNoise(xz * 4.6 + vec2f(3.17, 1.89));
  base = mix(base, dry, smoothstep(0.70, 0.88, dryN) * 0.28);

  // Thin exposed-soil seams where both noises dip low. The noise product averages
  // ~0.25, so gating on it staying *under* the band keeps seams rare — the
  // un-negated form selected nearly every pixel and painted the whole ground soil.
  let seam = valueNoise(xz * 1.9 + vec2f(7.1, 2.3)) * valueNoise(xz * 3.6 + vec2f(1.5, 4.7));
  let soilMask = 1.0 - smoothstep(0.06, 0.09, seam);
  base = mix(base, soil, soilMask);

  let bg = bumpGrad(xz);
  let bumpN = normalize(input.normal + vec3f(-bg.x * 0.55, 0.0, -bg.y * 0.55));
  var creviceAO = mix(1.0, 0.76, soilMask);

  // Moss creeps in tips first: its height decides where the cushion's edge frays.
  let mossShare = smoothstep(0.0, 0.35, mossCover(xz, letterShade, ground.moss) * 1.35 - 1.0 + moss.a);
  // The scan is olive; the tint pulls it to the scene's greens, and the slow
  // drift between fresh and dull cushions hides the tiling.
  let mossTint = vec3f(0.80, 1.05, 0.75) * mix(0.8, 1.2, valueNoise(xz * 1.3 + 9.7));
  base = mix(base, moss.rgb * mossTint, mossShare);
  creviceAO = mix(creviceAO, 0.6 + 0.4 * moss.a, mossShare);

  // Under snow the turf disappears into soft, wind-shaped undulation; the
  // crystals keep a faint grain so the field never reads as flat paint.
  var snowShare = 0.0;
  let mossN = normalize(input.normal + vec3f(moss.a - mossRight, 0.0, moss.a - mossDown) * MOSS_RELIEF);
  let turfN = normalize(mix(bumpN, mossN, mossShare));
  var normal = turfN;
  if (frame.snowCover > 0.0) {
    snowShare = snowCoverage(xz, input.normal.y, frame.snowCover);
    let grain = snowNoise(xz * 40.0) * 0.5 + snowNoise(xz * 9.0) * 0.5;
    base = mix(base, SNOW_COVER_ALBEDO * (0.95 + 0.07 * grain), snowShare);
    normal = normalize(mix(turfN, snowSurfaceNormal(xz, input.normal, frame.snowCover), snowShare));
    // The hollows between the mounds see a little less of the sky.
    let hollow = mix(0.9, 1.0, smoothstep(0.3, 0.6, snowTussock(xz)));
    creviceAO = mix(creviceAO, hollow, snowShare);
  }

  return encodeGBuffer(base, MAT_GROUND, normal, vec2f(creviceAO, snowShare), input.position.z);
}