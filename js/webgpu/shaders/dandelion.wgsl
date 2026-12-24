// Dandelion
// #########
//
// Scanned dandelion meshes for the blooms nearest the camera, where a flat card
// would give itself away. Placement matches the bloom cards in flower.wgsl, so
// the two are interchangeable per instance.

#include "gbuffer.inc.wgsl"
#include "flower.inc.wgsl"

struct VertexInput {
  @location(0) position: vec3f, // plant height normalized to 1
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  // Instance: iPos = (worldX, groundY, worldZ), iData = (rotationRad, scale, kind, seed)
  @location(3) iPos: vec3f,
  @location(4) iData: vec4f,
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) normal: vec3f,
  @location(2) height: f32,
}

fn rotateY(v: vec3f, angleRad: f32) -> vec3f {
  let c = cos(angleRad);
  let s = sin(angleRad);
  return vec3f(v.x * c - v.z * s, v.y, v.x * s + v.z * c);
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  let rotationRad = input.iData.x;
  let plantHeight = input.iData.y * flower.heightFactor * inBloom(input.iData.w) * unburied();
  let sway = windSway(input.iPos.xz, input.position.y, plantHeight);
  let worldPos = input.iPos + rotateY(input.position, rotationRad) * plantHeight + vec3f(sway.x, 0.0, sway.y);
  return VertexOutput(
    frame.projectionMatrix * frame.viewMatrix * vec4f(worldPos, 1.0),
    input.uv,
    rotateY(input.normal, rotationRad),
    input.position.y,
  );
}

@fragment
fn fragmentMain(input: VertexOutput) -> GBufferOutput {
  let texel = textureSample(plantTex, plantSampler, input.uv);
  if (texel.a < max(0.3, bayerDither(input.position))) {
    discard;
  }
  let color = dandelionColor(texel.rgb);
  return encodeGBuffer(color, MAT_GRASS, normalize(input.normal), vec2f(input.height, 0.0), input.position.z);
}
