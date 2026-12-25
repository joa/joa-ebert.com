// Bird Renderer
// #############
//
// Instanced starling with an articulated wing beat. Outputs to G-buffer (MRT).

#include "gbuffer.inc.wgsl"
#include "bird.inc.wgsl"

// Flight feathers are browner and paler than the near-black body, the more so from below.
const WING_TOP_TINT = vec3f(1.7, 1.4, 1.05);
const WING_UNDER_TINT = vec3f(2.1, 1.85, 1.45);

struct VertexInput {
  @location(0) position: vec4f, // xyz = local position, w = body part
  @location(1) place: vec4f,    // xyz = world position, w = wing phase
  @location(2) flight: vec4f,   // xyz = forward dir,    w = bank angle
  @location(3) normal: vec3f,
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) normal: vec3f,
  @location(1) vane: f32, // 0 = body, 1 = thin flight feathers
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  let part = input.position.w;
  let pose = poseBird(input.position.xyz, part, input.place.xyz, input.place.w, input.flight);
  let c = cos(pose.wingSlopeRad);
  let s = sin(pose.wingSlopeRad);
  let n = vec3f(input.normal.x * c - input.normal.y * s, input.normal.x * s + input.normal.y * c, input.normal.z);
  return VertexOutput(
    frame.viewProjectionMatrix * vec4f(pose.worldPos, 1.0),
    pose.right * n.x + pose.up * n.y + pose.forward * n.z,
    min(part, 1.0),
  );
}

@fragment
fn fragmentMain(input: VertexOutput, @builtin(front_facing) isTopSide: bool) -> GBufferOutput {
  // Wings and tail are single sheets, so their underside flips the normal; the body is closed.
  let isUnderside = !isTopSide && input.vane > 0.5;
  let normal = select(input.normal, -input.normal, isUnderside);
  let vaneTint = select(WING_TOP_TINT, WING_UNDER_TINT, isUnderside);
  let albedo = bird.birdColor * mix(vec3f(1.0), vaneTint, input.vane);
  return encodeGBuffer(albedo, MAT_BIRD, normal, vec2f(input.vane, 0.0), input.position.z);
}
