// Advent Mesh
// ###########
//
// The Advent installation (fir garland, bows, baubles, wreath, candles, plinth)
// baked into one static vertex-coloured mesh. Writes the G-buffer so it gets
// the full deferred treatment — sun/moon light, shadows, SSAO, wet sheen — and
// a depth-only entry point for the shadow pass.
//
// Vertex: position float32x3, normal snorm8x4, color unorm8x4 (rgb albedo,
// a = smoothness → shininess payload).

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

@group(0) @binding(0) var<uniform> frame: FrameUniforms;

struct VertexInput {
  @location(0) position: vec3f,
  @location(1) normal: vec4f,
  @location(2) color: vec4f,
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) color: vec4f,
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  return VertexOutput(
    frame.viewProjectionMatrix * vec4f(input.position, 1.0),
    input.position,
    input.normal.xyz,
    input.color,
  );
}

@fragment
fn fragmentMain(input: VertexOutput) -> GBufferOutput {
  // Needles and ribbons are double-sided; closed solids never show a back face
  // through the depth test, so facing every normal toward the eye is safe.
  var n = normalize(input.worldNormal);
  if (dot(n, frame.cameraPosition - input.worldPos) < 0.0) {
    n = -n;
  }
  return encodeGBuffer(input.color.rgb, MAT_EVENT, n, vec2f(input.color.a, 0.0), input.position.z);
}

@vertex
fn shadowVertexMain(@location(0) position: vec3f) -> @builtin(position) vec4f {
  return frame.lightSpaceMatrix * vec4f(position, 1.0);
}

@fragment
fn shadowFragmentMain() {
}
