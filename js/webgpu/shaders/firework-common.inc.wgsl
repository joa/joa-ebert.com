// Frame and show constants shared by the firework passes.

#include "frame.inc.wgsl"

struct ShowUniforms {
  wind: vec2f,        // wu/s, xz
  brightness: f32,
  trails: f32,
  smoke: f32,
  tailSegments: f32,
  layerStride: f32,   // stars, spacing of the layers' first instances
  pad: f32,
  skyLight: vec3f,    // what unlit smoke scatters: about the night sky behind it
}

@group(1) @binding(0) var<uniform> show: ShowUniforms;

const PI = 3.14159265;
