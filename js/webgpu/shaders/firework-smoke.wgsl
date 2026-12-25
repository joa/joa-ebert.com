// Firework Smoke
// ##############
//
// What a shell leaves behind: one ray-marched ball of eroded noise per burst,
// drifting with the wind. Nearly invisible on its own, it shows in the light of
// its own stars and of every shell that opens near it later.

#include "firework-common.inc.wgsl"

struct Puff {
  center: vec3f,
  radius: f32,
  density: f32, // 0 … 1 over its life
  seed: f32,
  pad: vec2f,
}

@group(1) @binding(1) var<storage, read> puffs: array<Puff>;
@group(1) @binding(2) var<uniform> burst: BurstLights;
@group(1) @binding(3) var noiseTex: texture_3d<f32>;
@group(1) @binding(4) var noiseSampler: sampler;

#include "burst-lights.inc.wgsl"

override SMOKE_STEPS: i32 = 8;

const NOISE_PERIOD = 32.0;
const NOISE_CELLS_PER_RADIUS = 2.4;
const PEAK_OPTICAL_DEPTH = 1.1; // through the middle of a fresh puff
const SMOKE_ALBEDO = 0.22;

struct SmokeVertex {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) @interpolate(flat) sphere: vec4f,
  @location(2) @interpolate(flat) densitySeed: vec2f,
}

@vertex
fn smokeVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> SmokeVertex {
  let puff = puffs[instance];
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - 1.0;
  let forward = normalize(puff.center - frame.cameraPosition);
  let right = normalize(cross(forward, vec3f(0.0, 1.0, 0.0)));
  let up = cross(right, forward);
  let world = puff.center + (right * corner.x + up * corner.y) * puff.radius * 1.08;
  return SmokeVertex(frame.viewProjectionMatrix * vec4f(world, 1.0), world,
                     vec4f(puff.center, puff.radius), vec2f(puff.density * show.smoke, puff.seed));
}

fn smokeNoise(p: vec3f) -> f32 {
  return textureSampleLevel(noiseTex, noiseSampler, p / NOISE_PERIOD, 0.0).r;
}

// Density at a point in the unit ball: noise eats into it from the outside.
fn smokeDensity(p: vec3f, seed: f32) -> f32 {
  let q = p * NOISE_CELLS_PER_RADIUS + vec3f(seed, seed * 1.7, seed * 0.6);
  let noise = 0.62 * smokeNoise(q) + 0.38 * smokeNoise(q * 2.7 + vec3f(3.1, frame.time * 0.08, 1.7));
  return smoothstep(0.0, 0.45, noise * 1.25 - 0.14 - 0.62 * dot(p, p));
}

@fragment
fn smokeFragment(in: SmokeVertex) -> @location(0) vec4f {
  let radius = in.sphere.w;
  let dir = normalize(in.world - frame.cameraPosition);
  let origin = (frame.cameraPosition - in.sphere.xyz) / radius;
  let nearestT = -dot(origin, dir);
  let halfChordSq = 1.0 - (dot(origin, origin) - nearestT * nearestT);
  if (halfChordSq <= 0.0 || in.densitySeed.x <= 0.001) {
    discard;
  }
  let halfChord = sqrt(halfChordSq);
  let stepSize = 2.0 * halfChord / f32(SMOKE_STEPS);
  // Interleaved gradient noise (Jimenez, SIGGRAPH 2014) trades banding for dither.
  let jitter = fract(52.9829189 * fract(dot(in.position.xy, vec2f(0.06711056, 0.00583715))));
  let extinction = in.densitySeed.x * PEAK_OPTICAL_DEPTH * 0.5;

  var radiance = vec3f(0.0);
  var transmittance = 1.0;
  for (var i = 0; i < SMOKE_STEPS; i++) {
    let p = origin + dir * (nearestT - halfChord + (f32(i) + jitter) * stepSize);
    let density = smokeDensity(p, in.densitySeed.y);
    if (density <= 0.001) { continue; }
    let stepTransmittance = exp(-density * extinction * stepSize);
    // Towards the middle more smoke lies between a point and an outside light.
    let depthShade = mix(0.55, 1.0, smoothstep(0.0, 0.8, length(p)));
    let light = show.skyLight + burstFluence(in.sphere.xyz + p * radius) * (BURST_ISOTROPIC_PHASE * SMOKE_ALBEDO * depthShade);
    radiance += transmittance * (1.0 - stepTransmittance) * light;
    transmittance *= stepTransmittance;
  }
  return vec4f(radiance, 1.0 - transmittance);
}
