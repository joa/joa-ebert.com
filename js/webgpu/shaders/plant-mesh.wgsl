// Plant Mesh
// ##########
//
// Scanned plants as real geometry: the dandelion blooms nearest the camera, where
// a flat card would give itself away, and the nettles by the letters. Dandelion
// placement matches the bloom cards in flower.wgsl, so the two are
// interchangeable per instance.

#include "gbuffer.inc.wgsl"
#include "flower.inc.wgsl"

const NETTLE = 4.0;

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
  @location(3) @interpolate(flat) kind: f32,
}

// Nettles die back in winter to short green shoots at the base.
fn nettlePresence(seed: f32) -> f32 {
  let shown = select(0.0, 1.0, fract(seed * 11.9) < flower.nettles);
  return shown * mix(1.0, 0.4, smoothstep(0.55, 0.9, flower.dormancy));
}

fn rotateY(v: vec3f, angleRad: f32) -> vec3f {
  let c = cos(angleRad);
  let s = sin(angleRad);
  return vec3f(v.x * c - v.z * s, v.y, v.x * s + v.z * c);
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  let rotationRad = input.iData.x;
  let kind = input.iData.z;
  let seed = input.iData.w;
  let presence = select(inBloom(seed), nettlePresence(seed), kind == NETTLE);
  let plantHeight = input.iData.y * flower.heightFactor * presence * unburied();
  let sway = windSway(input.iPos.xz, input.position.y, plantHeight);
  let worldPos = input.iPos + rotateY(input.position, rotationRad) * plantHeight + vec3f(sway.x, 0.0, sway.y);
  return VertexOutput(
    frame.projectionMatrix * frame.viewMatrix * vec4f(worldPos, 1.0),
    input.uv,
    rotateY(input.normal, rotationRad),
    input.position.y,
    kind,
  );
}

@fragment
fn fragmentMain(input: VertexOutput) -> GBufferOutput {
  let texel = textureSample(plantTex, plantSampler, input.uv);
  if (texel.a < max(0.3, bayerDither(input.position))) {
    discard;
  }
  // Nettle leaves are a deeper, bluer green than the sward; the scan is olive.
  let nettleColor = texel.rgb * vec3f(0.72, 0.95, 0.85);
  let color = select(dandelionColor(texel.rgb), nettleColor, input.kind == NETTLE);
  return encodeGBuffer(color, MAT_GRASS, normalize(input.normal), vec2f(input.height, 0.0), input.position.z);
}
