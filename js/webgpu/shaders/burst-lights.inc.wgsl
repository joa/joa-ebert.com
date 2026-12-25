// Burst Lights
// ############
//
// Firework shells as light sources, filled by js/webgpu/burst-lights.js. The
// including shader declares `burst: BurstLights`.

const MAX_BURST_LIGHTS = 8u;
const BURST_REFERENCE_DISTANCE_SQ = 10000.0; // colours are the irradiance at 100 wu
const BURST_ISOTROPIC_PHASE = 0.0796;        // 1 / 4π
const BURST_HAZE_PER_WU = 0.00045;           // scattering coefficient of clear night air

struct BurstLight {
  pos: vec3f,
  radius: f32, // wu, extent of the burst; softens the falloff near it
  color: vec3f,
  pad: f32,
}

struct BurstLights {
  count: u32, // 0 when nothing burns, else every slot (unused ones are black)
  haze: f32,
  pad: vec2f,
  lights: array<BurstLight, MAX_BURST_LIGHTS>,
}

fn burstIrradiance(light: BurstLight, pos: vec3f) -> vec3f {
  let toLight = light.pos - pos;
  return light.color * (BURST_REFERENCE_DISTANCE_SQ / (dot(toLight, toLight) + light.radius * light.radius + 1.0));
}

// Light of all bursts arriving at a point in a cloud, fog or smoke.
fn burstFluence(pos: vec3f) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < burst.count; i++) {
    sum += burstIrradiance(burst.lights[i], pos);
  }
  return sum;
}

// Light the air itself scatters toward the eye along a ray: the glow around a
// burst. For a point light in a thin homogeneous medium the integral of 1/d²
// has a closed form (Sun et al., "A Practical Analytic Single Scattering Model
// for Real Time Rendering", SIGGRAPH 2005, without the extinction term).
fn burstHaze(origin: vec3f, dir: vec3f, maxT: f32) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < burst.count; i++) {
    let light = burst.lights[i];
    let toLight = light.pos - origin;
    let nearestT = dot(toLight, dir);
    let h = sqrt(max(dot(toLight, toLight) - nearestT * nearestT, 0.0) + light.radius * light.radius + 1.0);
    sum += light.color * ((atan((maxT - nearestT) / h) + atan(nearestT / h)) / h);
  }
  return sum * (BURST_REFERENCE_DISTANCE_SQ * BURST_ISOTROPIC_PHASE * BURST_HAZE_PER_WU * burst.haze);
}
