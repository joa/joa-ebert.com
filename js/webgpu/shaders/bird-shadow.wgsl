// Bird Shadow
// ###########
//
// Depth-only pass: birds cast moving shadows across the field.

#include "bird.inc.wgsl"

struct VertexInput {
  @location(0) position: vec4f, // xyz = local position, w = body part
  @location(1) place: vec4f,    // xyz = world position, w = wing phase
  @location(2) flight: vec4f,   // xyz = forward dir,    w = bank angle
}

@vertex
fn vertexMain(input: VertexInput) -> @builtin(position) vec4f {
  let pose = poseBird(input.position.xyz, input.position.w, input.place.xyz, input.place.w, input.flight);
  return frame.lightSpaceMatrix * vec4f(pose.worldPos, 1.0);
}

@fragment
fn fragmentMain() {
}
