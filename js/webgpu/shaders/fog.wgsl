// Fog March
// #########
//
// The volumetric ground fog, marched once per half-res texel instead of once
// per canvas pixel; postprocess.wgsl upsamples it depth-aware. Fog is soft
// enough that a quarter of the rays lose nothing visible, and the march was the
// single most expensive part of the full-res composite.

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

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> fog: FogUniforms;
@group(1) @binding(1) var depthTex: texture_depth_2d;
@group(1) @binding(2) var noiseTex: texture_3d<f32>;
@group(1) @binding(3) var noiseSampler: sampler;

#include "fog.inc.wgsl"

struct FullscreenVertexOutput {
  @builtin(position) position: vec4f,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> FullscreenVertexOutput {
  let uv = vec2f(f32((vertexIndex << 1u) & 2u), f32(vertexIndex & 2u));
  return FullscreenVertexOutput(vec4f(uv * 2.0 - 1.0, 0.0, 1.0));
}

fn worldPosFromDepth(uv: vec2f, rawDepth: f32) -> vec3f {
  let ndc = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, rawDepth, 1.0);
  let wp = frame.invViewProjectionMatrix * ndc;
  return wp.xyz / wp.w;
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4f {
  let low = vec2i(input.position.xy);
  let depthSize = textureDimensions(depthTex);
  let texel = fogDepthTexel(low, vec2u(fog.fogTargetSize), depthSize);
  let rawDepth = textureLoad(depthTex, texel, 0);
  let uv = (vec2f(texel) + 0.5) / vec2f(depthSize);
  return marchFog(frame.cameraPosition, worldPosFromDepth(uv, rawDepth), rawDepth >= 0.9999, uv);
}
