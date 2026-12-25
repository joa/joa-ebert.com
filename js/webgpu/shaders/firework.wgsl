// Firework Stars
// ##############
//
// Every burning star is flown in closed form: a body under gravity, wind and
// linear drag has an exact position at any time, so there is no simulation state
// and a tail is simply the same flight evaluated a moment earlier. Two draws per
// layer: the tails (ribbons of sparks the star shed on its way) and the heads
// (the burning stars themselves).
//
// Everything is additive HDR. Sprites and ribbons never go below about a pixel;
// thinner ones are dimmed by the area they gained instead, so far shells keep
// their energy and do not glitter as they cross the pixel grid.

#include "firework-common.inc.wgsl"

// Written by NewYearModule#writeLayers.
struct Layer {
  origin: vec3f,
  ageSec: f32,
  velocity: vec3f,      // shared by all stars (comets)
  speed: f32,           // of the break, wu/s
  dragPerSec: f32,
  burnSec: f32,
  tailSec: f32,
  tailWidthWu: f32,
  color: vec3f,
  colorChangeAt: f32,   // share of the burn
  endColor: vec3f,
  headGain: f32,
  tailColor: vec3f,
  tailGain: f32,
  axis: vec3f,
  coneRad: f32,
  pattern: f32,
  starCount: f32,
  seed: f32,
  headSizeWu: f32,
  speedJitter: f32,
  burnJitter: f32,
  glitter: f32,
  style: f32,           // strobe (0, 1], crackle (1, 2], crossette split at (2, 3)
}

@group(1) @binding(1) var<storage, read> layers: array<Layer>;

const PATTERN_SPHERE = 0u;
const PATTERN_RING = 1u;
const PATTERN_CONE = 2u;

const GRAVITY = 9.8;
const GOLDEN_ANGLE = 2.39996323;
const HEAD_RADIANCE = 10.0;
const TAIL_RADIANCE = 6.0;
const MIN_HALF_WIDTH_PX = 0.8;
const MIN_SIGMA_PX = 0.62;
const HEAD_QUAD_SIGMAS = 7.0;
const CRACKLE_SEC = 0.9;     // over which the dying stars go off
const CRACKLE_POP_SEC = 0.05;
const SPLIT_SPEED = 0.42;    // of the break speed

// Hash without sine (Hoskins, https://www.shadertoy.com/view/4djSRW): stable across GPUs.
fn hash1(p: f32) -> f32 {
  var x = fract(p * 0.1031);
  x *= x + 33.33;
  x *= x + x;
  return fract(x);
}

fn hash2(p: vec2f) -> f32 {
  var q = fract(vec3f(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn anyPerpendicular(n: vec3f) -> vec3f {
  return normalize(cross(n, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(n.y) > 0.9)));
}

// A star's own constants, derived from its index.
struct Star {
  velocity: vec3f,
  splitVelocity: vec3f, // added when a crossette breaks
  splitSec: f32,
  burnSec: f32,
  seed: f32,
}

fn breakDirection(layer: Layer, index: f32, count: f32) -> vec3f {
  let pattern = u32(layer.pattern);
  if (pattern == PATTERN_RING) {
    let u = anyPerpendicular(layer.axis);
    let angle = 2.0 * PI * index / count;
    return u * cos(angle) + cross(layer.axis, u) * sin(angle);
  }
  if (pattern == PATTERN_CONE) {
    let u = anyPerpendicular(layer.axis);
    let angle = GOLDEN_ANGLE * index;
    let tilt = layer.coneRad * sqrt((index + 0.5) / count);
    return layer.axis * cos(tilt) + (u * cos(angle) + cross(layer.axis, u) * sin(angle)) * sin(tilt);
  }
  // Stars are packed in an even layer around the charge: a Fibonacci sphere,
  // turned at random, slightly disturbed (a perfect lattice shows its spirals).
  let y = 1.0 - 2.0 * (index + 0.5) / count;
  let r = sqrt(max(1.0 - y * y, 0.0));
  let angle = GOLDEN_ANGLE * index + layer.seed;
  let lattice = vec3f(cos(angle) * r, y, sin(angle) * r);
  let tilt = layer.seed * 1.7;
  let turned = vec3f(lattice.x, lattice.y * cos(tilt) - lattice.z * sin(tilt), lattice.y * sin(tilt) + lattice.z * cos(tilt));
  let jitter = vec3f(hash2(vec2f(index, layer.seed)), hash2(vec2f(index, layer.seed + 7.0)), hash2(vec2f(index, layer.seed + 13.0))) - 0.5;
  return normalize(turned + jitter * 0.16);
}

fn starOf(layer: Layer, index: u32) -> Star {
  var star: Star;
  let isCrossette = layer.style > 2.0;
  let parent = select(index, index / 4u, isCrossette);
  let parentCount = select(layer.starCount, layer.starCount / 4.0, isCrossette);
  let parentSeed = hash2(vec2f(f32(parent) + 0.5, layer.seed));
  star.seed = hash2(vec2f(f32(index) + 0.5, layer.seed + 31.0));
  let direction = breakDirection(layer, f32(parent), parentCount);
  star.velocity = layer.velocity + direction * layer.speed * (1.0 + layer.speedJitter * (2.0 * parentSeed - 1.0));
  star.burnSec = layer.burnSec * (1.0 + layer.burnJitter * (2.0 * star.seed - 1.0));
  star.splitSec = 1e6;
  if (isCrossette) {
    star.splitSec = layer.burnSec * (layer.style - 2.0) * (0.94 + 0.12 * parentSeed);
    let u = anyPerpendicular(direction);
    let angle = parentSeed * PI + f32(index % 4u) * 0.5 * PI;
    star.splitVelocity = (u * cos(angle) + cross(direction, u) * sin(angle)) * layer.speed * SPLIT_SPEED;
  }
  return star;
}

// Displacement after `t` seconds: v' = g − k (v − wind).
fn ballistic(velocity: vec3f, dragPerSec: f32, t: f32) -> vec3f {
  let terminal = vec3f(show.wind.x, -GRAVITY / dragPerSec, show.wind.y);
  return terminal * t + (velocity - terminal) * (1.0 - exp(-dragPerSec * t)) / dragPerSec;
}

fn starPosition(layer: Layer, star: Star, t: f32) -> vec3f {
  var pos = layer.origin + ballistic(star.velocity, layer.dragPerSec, t);
  // The split only adds to the velocity, and the equation of motion is linear, so
  // its share is a drag-only flight on top of the parent's.
  let sinceSplit = max(t - star.splitSec, 0.0);
  pos += star.splitVelocity * (1.0 - exp(-layer.dragPerSec * sinceSplit)) / layer.dragPerSec;
  return pos;
}

// Before a crossette breaks its four pieces are one star: only the first shows.
fn isHidden(layer: Layer, star: Star, index: u32, t: f32) -> bool {
  return layer.style > 2.0 && index % 4u != 0u && t < star.splitSec;
}

fn starColor(layer: Layer, star: Star, t: f32) -> vec3f {
  let changeAt = layer.colorChangeAt + (star.seed - 0.5) * 0.08;
  let color = mix(layer.color, layer.endColor, smoothstep(changeAt - 0.03, changeAt + 0.03, t / star.burnSec));
  // Hot from the charge at first.
  return mix(color, vec3f(1.0, 0.9, 0.75), exp(-t * 9.0) * 0.8);
}

struct Projected {
  clip: vec4f,
  px: vec2f,
  pxPerWu: f32,
}

fn project(pos: vec3f) -> Projected {
  let clip = frame.viewProjectionMatrix * vec4f(pos, 1.0);
  let w = max(clip.w, 1e-3);
  return Projected(clip, clip.xy / w * frame.resolution * 0.5,
                   frame.projectionMatrix[1][1] * frame.resolution.y * 0.5 / w);
}

const OFF_SCREEN = vec4f(0.0, 0.0, -2.0, 1.0);

// Tails
// #####

struct TailVertex {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
  @location(1) across: f32,                       // −1 … 1 over the ribbon
  @location(2) emitSec: f32,                      // when the sparks here left the star
  @location(3) @interpolate(flat) seed: f32,
  @location(4) @interpolate(flat) glitter: f32,
}

@vertex
fn tailVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> TailVertex {
  let stride = u32(show.layerStride);
  let layer = layers[instance / stride];
  let index = instance % stride;
  let star = starOf(layer, index);

  var out: TailVertex;
  out.position = OFF_SCREEN;
  // A star stops shedding when it burns out; what it shed glows on behind it.
  let newestSec = min(layer.ageSec, star.burnSec);
  var oldestSec = max(layer.ageSec - layer.tailSec, 0.0);
  if (layer.style > 2.0 && index % 4u != 0u) {
    oldestSec = max(oldestSec, star.splitSec);
  }
  if (newestSec <= oldestSec) {
    return out;
  }

  // Denser towards the head, where the light and the curvature are.
  let along = f32(vertex / 2u) / show.tailSegments;
  let emitSec = mix(newestSec, oldestSec, pow(along, 1.4));
  let sparkAge = layer.ageSec - emitSec;
  let decay = sparkAge / layer.tailSec;
  // Shed sparks are too light to coast: they stop, sink and go with the wind.
  let drift = vec3f(show.wind.x, -1.2, show.wind.y) * sparkAge * 0.8;
  let here = project(starPosition(layer, star, emitSec) + drift);
  let before = project(starPosition(layer, star, max(emitSec - 0.03, 0.0)) + drift);
  if (here.clip.w < 0.1) {
    return out;
  }
  let heading = here.px - before.px;
  let headingLength = length(heading);
  let side = select(vec2f(1.0, 0.0), vec2f(-heading.y, heading.x) / max(headingLength, 1e-4), headingLength > 1e-3);

  let halfWidthPx = 0.5 * layer.tailWidthWu * (0.45 + 1.1 * decay) * here.pxPerWu;
  let drawnHalfWidthPx = max(halfWidthPx, MIN_HALF_WIDTH_PX);
  let across = f32(vertex & 1u) * 2.0 - 1.0;
  out.position = here.clip;
  out.position.x += side.x * across * drawnHalfWidthPx * 2.0 / frame.resolution.x * here.clip.w;
  out.position.y += side.y * across * drawnHalfWidthPx * 2.0 / frame.resolution.y * here.clip.w;

  // Sparks cool as they fall behind: the star's colour, then ember orange.
  let fresh = mix(layer.tailColor, starColor(layer, star, emitSec), 0.35);
  let ember = layer.tailColor * vec3f(1.0, 0.62, 0.4);
  let fade = exp(-2.6 * decay) * (1.0 - decay);
  let burnout = 1.0 - 0.75 * smoothstep(0.55, 1.0, emitSec / star.burnSec);
  let radiance = TAIL_RADIANCE * layer.tailGain * fade * burnout * halfWidthPx / drawnHalfWidthPx;
  out.color = mix(fresh, ember, smoothstep(0.1, 0.8, decay)) * radiance * show.trails * show.brightness;
  out.across = across;
  out.emitSec = emitSec;
  out.seed = star.seed * 97.0;
  out.glitter = layer.glitter;
  return out;
}

@fragment
fn tailFragment(in: TailVertex) -> @location(0) vec4f {
  let profile = exp(-2.8 * in.across * in.across);
  // The tail is not a line but thousands of separate sparks. Each cell of
  // emission time × width holds one, with a skewed brightness (mean 1, so the
  // tail as a whole keeps its energy) that flickers on its own clock.
  const SPARKS_PER_SEC = 55.0;
  let cell = vec2f(floor(in.emitSec * SPARKS_PER_SEC), floor(in.across * 1.5 + 1.5));
  let spark = hash2(cell + in.seed);
  let twinkle = hash2(vec2f(spark * 311.0, floor(frame.time * 14.0 + spark * 9.0)));
  let grain = 5.0 * pow(hash2(cell * 1.7 + in.seed + 5.0), 4.0) * 2.0 * twinkle;
  return vec4f(in.color * profile * mix(1.0, grain, in.glitter), 0.0);
}

// Heads
// #####

struct HeadVertex {
  @builtin(position) position: vec4f,
  @location(0) offset: vec2f,                     // in σ
  @location(1) @interpolate(flat) color: vec3f,
}

// Brightness of a star over its life; 0 once it is out.
fn headLevel(layer: Layer, star: Star, t: f32) -> f32 {
  if (t < star.burnSec) {
    let life = t / star.burnSec;
    let burn = (1.0 + 1.6 * exp(-t * 7.0)) * (1.0 - 0.25 * life) * (1.0 - smoothstep(0.85, 1.0, life));
    let flicker = 0.8 + 0.4 * hash2(vec2f(floor(frame.time * 24.0), star.seed * 517.0));
    if (layer.style > 0.0 && layer.style <= 1.0) {
      // Strobe stars smoulder, flare and smoulder again, each at its own rhythm.
      let phase = fract(t * mix(3.0, 6.0, star.seed) + star.seed * 7.0);
      return mix(burn, select(0.04, 3.2 * (1.0 - phase * 4.0), phase < 0.2), smoothstep(0.25, 0.35, life));
    }
    // No two stars are pressed alike.
    return burn * flicker * mix(0.45, 1.5, hash1(star.seed * 63.0));
  }
  if (layer.style > 1.0 && layer.style <= 2.0) {
    let sincePop = t - star.burnSec - hash1(star.seed * 91.0) * CRACKLE_SEC;
    return select(0.0, 5.0 * exp(-sincePop / CRACKLE_POP_SEC), sincePop >= 0.0);
  }
  return 0.0;
}

@vertex
fn headVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> HeadVertex {
  let stride = u32(show.layerStride);
  let layer = layers[instance / stride];
  let index = instance % stride;
  let star = starOf(layer, index);

  var out: HeadVertex;
  out.position = OFF_SCREEN;
  let level = headLevel(layer, star, layer.ageSec);
  if (level < 0.005 || isHidden(layer, star, index, layer.ageSec)) {
    return out;
  }
  let center = project(starPosition(layer, star, layer.ageSec));
  if (center.clip.w < 0.1) {
    return out;
  }
  let isPopping = layer.ageSec > star.burnSec;
  let sigmaPx = 0.5 * layer.headSizeWu * center.pxPerWu * select(1.0, 1.5, isPopping);
  let drawnSigmaPx = max(sigmaPx, MIN_SIGMA_PX);
  let coverage = pow(sigmaPx / drawnSigmaPx, 2.0);
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - 1.0;
  let offsetPx = corner * drawnSigmaPx * HEAD_QUAD_SIGMAS;
  out.position = center.clip + vec4f(offsetPx * 2.0 / frame.resolution * center.clip.w, 0.0, 0.0);
  out.offset = corner * HEAD_QUAD_SIGMAS;
  let color = select(starColor(layer, star, layer.ageSec), vec3f(1.0, 0.9, 0.72), isPopping);
  out.color = color * HEAD_RADIANCE * layer.headGain * level * coverage * show.brightness;
  return out;
}

@fragment
fn headFragment(in: HeadVertex) -> @location(0) vec4f {
  let r = length(in.offset);
  // The star, and the glare it leaves in the lens: the core burns out to white in
  // the tonemapper, the halo is where the eye reads its colour.
  let core = exp(-0.5 * r * r);
  let halo = 0.05 * exp(-0.6 * r) * (1.0 - smoothstep(0.6, 1.0, r / HEAD_QUAD_SIGMAS));
  return vec4f(in.color * (core + halo), 0.0);
}
