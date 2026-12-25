// Bird Common
// ###########
//
// Bindings and pose shared by the bird G-buffer and shadow passes, so a bird and
// its shadow always beat their wings together.

#include "frame.inc.wgsl"

struct BirdUniforms {
  birdColor: vec3f,
  wingAmplitude: f32,
  birdScale: f32,
}

@group(1) @binding(0) var<uniform> bird: BirdUniforms;

// Mirrored in gpu-buffers.js (BIRD_PART, BIRD_WRIST_X) and boids-system.js (BEATS_PER_BURST).
const PART_WING = 1.0;
const PART_TAIL = 2.0;
const WRIST_X = 0.36;
const BEATS_PER_BURST = 16.0;

const SHOULDER_X = 0.06;
const STROKE_RAD_PER_AMPLITUDE = 1.7;
const GLIDE_DIHEDRAL_RAD = 0.1;
// The hand trails the arm through the stroke, which is what makes the wing look supple.
const HAND_LAG_RAD = 0.9;

struct BirdPose {
  worldPos: vec3f,
  right: vec3f,
  up: vec3f,
  forward: vec3f,
  wingSlopeRad: f32, // of the wing surface at this vertex, 0 when level
}

// Starlings flap in bursts and glide in between, unless they are climbing.
fn flapShare(wingPhaseRad: f32, climb: f32) -> f32 {
  let burst = fract(wingPhaseRad / (6.2831853 * BEATS_PER_BURST));
  let glide = smoothstep(0.66, 0.72, burst) * (1.0 - smoothstep(0.94, 1.0, burst));
  return 1.0 - 0.92 * glide * (1.0 - smoothstep(0.0, 0.3, climb));
}

// flight = (forward dir, bank angle in radians, positive to the right)
fn poseBird(position: vec3f, part: f32, birdPos: vec3f, wingPhaseRad: f32, flight: vec4f) -> BirdPose {
  let forward = flight.xyz;
  let levelRight = normalize(vec3f(-forward.z, 0.0, forward.x + 1e-5));
  let levelUp = cross(levelRight, forward);
  let cosBank = cos(flight.w);
  let sinBank = sin(flight.w);
  let up = levelUp * cosBank + levelRight * sinBank;
  let right = levelRight * cosBank - levelUp * sinBank;

  let flap = flapShare(wingPhaseRad, forward.y);
  let strokeRad = bird.wingAmplitude * STROKE_RAD_PER_AMPLITUDE * flap;
  var local = position;
  var wingSlopeRad = 0.0;

  if (part == PART_WING) {
    let armRad = GLIDE_DIHEDRAL_RAD + strokeRad * sin(wingPhaseRad);
    let handRad = armRad * 0.6 + strokeRad * 0.9 * sin(wingPhaseRad - HAND_LAG_RAD);
    // The hand half folds back on the upstroke to shed drag.
    let fold = flap * max(cos(wingPhaseRad), 0.0);
    let side = sign(position.x);
    let spanX = abs(position.x) - SHOULDER_X;
    let arm = min(spanX, WRIST_X - SHOULDER_X);
    let hand = (spanX - arm) * (1.0 - 0.35 * fold);
    local.x = side * (SHOULDER_X + arm * cos(armRad) + hand * cos(handRad));
    local.y += arm * sin(armRad) + hand * sin(handRad);
    local.z -= hand * (0.15 + 0.6 * fold);
    wingSlopeRad = side * select(armRad, handRad, abs(position.x) > WRIST_X);
  } else if (part == PART_TAIL) {
    // The tail fans out to steer.
    local.x *= 1.0 + 0.9 * abs(sinBank);
  }
  // The body sinks as the wings rise and is lifted by the downstroke.
  local.y -= 0.12 * strokeRad * sin(wingPhaseRad);

  let worldPos = birdPos + (right * local.x + up * local.y + forward * local.z) * bird.birdScale;
  return BirdPose(worldPos, right, up, forward, wingSlopeRad);
}
