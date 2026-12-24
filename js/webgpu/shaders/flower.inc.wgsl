// Flower Common
// #############
//
// Bindings and placement shared by the flower cards (flower.wgsl) and the
// plant meshes (plant-mesh.wgsl).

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

struct FlowerUniforms {
  sway: f32,
  alphaThreshold: f32,
  heightFactor: f32,
  bloom: f32,
  seedHeads: f32,
  dormancy: f32,
  nettles: f32,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> flower: FlowerUniforms;
@group(1) @binding(1) var windNoiseTex: texture_2d<f32>;
@group(1) @binding(2) var windNoiseSampler: sampler;
@group(1) @binding(3) var plantTex: texture_2d<f32>;
@group(1) @binding(4) var plantSampler: sampler;

const BAYER = array<i32, 16>(0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);

fn bayerDither(fragCoord: vec4f) -> f32 {
  return f32(BAYER[(i32(fragCoord.y) % 4) * 4 + i32(fragCoord.x) % 4]) / 16.0;
}

// 1 for a dandelion that is in bloom at this time of year, else 0.
fn inBloom(seed: f32) -> f32 {
  return select(0.0, 1.0, fract(seed * 7.31) < flower.bloom);
}

// Snow buries the low flowers.
fn unburied() -> f32 {
  return 1.0 - smoothstep(0.1, 0.5, frame.snowCover);
}

// Gentle wind sway of the upper part, sampled from the shared wind noise so it
// agrees with the grass around it. Squaring the height keeps the base planted.
fn windSway(rootXZ: vec2f, heightRatio: f32, plantHeight: f32) -> vec2f {
  let wt = frame.windTime * 0.05;
  let nX = textureSampleLevel(windNoiseTex, windNoiseSampler, (rootXZ * 0.33 + vec2f(wt, 0.0)) * 0.03125, 0.0).r;
  let nZ = textureSampleLevel(windNoiseTex, windNoiseSampler, (rootXZ * 0.33 + vec2f(0.0, wt * 0.85)) * 0.03125, 0.0).r;
  let wind = vec2f(nX, nZ) * 2.0 - 1.0 + frame.windDirection * 0.3;
  return wind * flower.sway * frame.windStrength * heightRatio * heightRatio * plantHeight;
}

// Scanned colour fitted to the scene. The scan's olive leaves would read yellow
// next to the grass palette, and dandelions fold shut at night: the yellow rays
// give way to the green bud.
fn dandelionColor(scan: vec3f) -> vec3f {
  let sunUp = smoothstep(0.0, 0.25, frame.sunAboveHorizon);
  let petal = smoothstep(0.35, 0.55, scan.r - scan.b);
  let rays = mix(vec3f(0.42, 0.52, 0.22) * scan.g, scan, sunUp);
  return mix(scan * vec3f(0.70, 0.95, 0.80), rays, petal);
}
