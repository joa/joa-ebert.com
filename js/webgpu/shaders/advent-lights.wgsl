// Advent Lights (cast)
// ####################
//
// Fullscreen deferred pass, additive like the bike and firefly lights: the
// garland bulbs (merged into a few dozen clusters) and the candle flames as
// real point lights, so warm light pools on the letters, the needles, the
// baubles and the grass. The renderer scissors it to the lights' screen bounds.
//
// Falloff is the windowed inverse square from Karis, "Real Shading in Unreal
// Engine 4" (SIGGRAPH 2013): physically shaped near the source, smoothly zero
// at `reach` so a light's footprint has a hard bound.

#include "gbuffer.inc.wgsl"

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

const MAX_LIGHTS = 32u;
const PI = 3.14159265;

struct AdventLightUniforms {
  groups: vec4u,                   // [start, end) of group 0 in xy, of group 1 in zw
  pos: array<vec4f, MAX_LIGHTS>,   // xyz world, w = reach (wu)
  color: array<vec4f, MAX_LIGHTS>, // rgb radiant intensity (already scaled), w unused
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> lights: AdventLightUniforms;
@group(1) @binding(1) var gAlbedoTex: texture_2d<f32>;
@group(1) @binding(2) var gNormalTex: texture_2d<f32>;
@group(1) @binding(3) var gDepthTex: texture_2d<f32>;

struct FullscreenVertexOutput {
  @builtin(position) position: vec4f,
  @location(0) texCoord: vec2f,
  @location(1) @interpolate(flat) lightRange: vec2u,
}

// One draw per light group, each under its own scissor rectangle; the draw's
// firstInstance names the group.
@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) group: u32) -> FullscreenVertexOutput {
  let uv = vec2f(f32((vertexIndex << 1u) & 2u), f32(vertexIndex & 2u));
  let range = select(lights.groups.xy, lights.groups.zw, group == 1u);
  return FullscreenVertexOutput(vec4f(uv * 2.0 - 1.0, 0.0, 1.0), vec2f(uv.x, 1.0 - uv.y), range);
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4f {
  let gCoord = vec2i(input.position.xy);
  let depth = textureLoad(gDepthTex, gCoord, 0).r;
  if (depth >= 0.9999) {
    return vec4f(0.0);
  }

  let gAlb = textureLoad(gAlbedoTex, gCoord, 0);
  let gNrm = textureLoad(gNormalTex, gCoord, 0);
  let matID = decodeMatID(gAlb.a);
  if (matID == MAT_BIRD || matID == MAT_BIKE_LAMP) {
    return vec4f(0.0);
  }
  let albedo = gAlb.rgb;
  let N = decodeNormalOct(gNrm.rg);
  let mat = materialFor(matID, gNrm.ba);

  let ndc = vec4f(input.texCoord.x * 2.0 - 1.0, 1.0 - input.texCoord.y * 2.0, depth, 1.0);
  let worldP4 = frame.invViewProjectionMatrix * ndc;
  let worldPos = worldP4.xyz / worldP4.w;
  let V = normalize(frame.cameraPosition - worldPos);

  // Grass blade normals are noisy; a wide wrap lets the sward glow as a mass.
  let wrap = select(0.3, 0.6, matID == MAT_GRASS);
  // Lacquered baubles and gold leaf reflect tinted by their own colour.
  let peak = max(max(albedo.r, albedo.g), max(albedo.b, 1e-3));
  let specTint = select(vec3f(1.0), mix(vec3f(1.0), albedo / peak, 0.7), matID == MAT_EVENT);
  let hasSpec = mat.shininess > 1.0 && mat.specScale > 0.0;

  var accumulated = vec3f(0.0);
  for (var i = input.lightRange.x; i < input.lightRange.y; i++) {
    let reach = lights.pos[i].w;
    let toLight = lights.pos[i].xyz - worldPos;
    let dist2 = dot(toLight, toLight);
    if (dist2 >= reach * reach) {
      continue;
    }
    let L = toLight * inverseSqrt(max(dist2, 1e-8));
    let fade = saturate(1.0 - pow(dist2 / (reach * reach), 2.0));
    let falloff = fade * fade / (dist2 + 1.0);
    let ndl = dot(N, L);
    let diffuse = saturate((ndl + wrap) / (1.0 + wrap));
    var radiance = albedo * diffuse;
    if (hasSpec && ndl > 0.0) {
      let H = normalize(L + V);
      let norm = (mat.shininess + 8.0) / (8.0 * PI);
      radiance += specTint * mat.specScale * norm * pow(saturate(dot(N, H)), mat.shininess) * ndl;
    }
    accumulated += radiance * lights.color[i].rgb * falloff;
  }
  return vec4f(accumulated, 1.0);
}
