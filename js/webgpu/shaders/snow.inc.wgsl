// Lying snow, shared by every surface that carries it (ground, grass, letters)
// and by the grass shadow casters. Driven by frame.snowCover: 0 bare → 1 a
// full blanket. The G-buffer writers store the per-pixel snow share in the
// gNormal payload's second channel; deferred lighting reads it back (snowShare).

const SNOW_COVER_ALBEDO: vec3f = vec3f(0.88);
const SNOW_BLANKET_DEPTH_WU: f32 = 0.1;

fn snowHash(p: vec2f) -> f32 {
  var q = fract(p * vec2f(0.1031, 0.1030));
  q += dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x);
}

fn snowNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = snowHash(i);
  let b = snowHash(i + vec2f(1.0, 0.0));
  let c = snowHash(i + vec2f(0.0, 1.0));
  let d = snowHash(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Share of a surface under snow. Up-facing surfaces hold it and steep faces shed
// it (the normal-based accumulation of Ohlsson & Seipel, "Real-time Rendering
// of Accumulated Snow", SIGRAD 2004); a thin cover lies in drifts first and
// closes up into a blanket as it deepens.
fn snowCoverage(xz: vec2f, normalY: f32, amount: f32) -> f32 {
  let holds = smoothstep(0.35, 0.8, normalY);
  let drifts = snowNoise(xz * 0.35) * 0.65 + snowNoise(xz * 1.7 + 3.1) * 0.35;
  let threshold = 1.15 - amount * 1.5;
  return holds * smoothstep(threshold - 0.1, threshold + 0.1, drifts) * smoothstep(0.0, 0.08, amount);
}

// Snow does not lie flat on a meadow: it rides on the pressed sward, so its
// surface is a low-passed envelope of the grass. The sward is modelled as a
// smooth tussock field at clump scale. Where it is high the grass stands up
// through the snow and the snow mounds over it; between the tussocks the blades
// are pressed flat under a smooth blanket.
const SNOW_MOUND_GAIN: f32 = 2.0;  // mound relief, in blanket depths per unit of tussock field
const SNOW_NORMAL_STEP_WU: f32 = 0.03;

// The coarse octave is resolved by the ground mesh (0.31 wu vertex spacing); the
// fine one only reaches the shading normal.
fn snowTussockCoarse(xz: vec2f) -> f32 {
  return snowNoise(xz * 1.1);
}

fn snowTussock(xz: vec2f) -> f32 {
  return 0.6 * snowTussockCoarse(xz) + 0.4 * snowNoise(xz * 3.3 + 7.7);
}

fn snowDepth(xz: vec2f, amount: f32) -> f32 {
  return SNOW_BLANKET_DEPTH_WU * smoothstep(0.2, 0.9, amount) * (0.75 + 0.5 * snowNoise(xz * 0.6));
}

// The snow surface above the ground; it buries the blade roots and the feet of
// the letters through the ordinary depth test.
fn snowSurfaceHeight(xz: vec2f, amount: f32) -> f32 {
  return snowDepth(xz, amount) * (1.0 + SNOW_MOUND_GAIN * (snowTussock(xz) - 0.5));
}

// What the ground mesh can carry of it: the fine octave replaced by its mean.
fn snowSurfaceHeightCoarse(xz: vec2f, amount: f32) -> f32 {
  return snowDepth(xz, amount) * (1.0 + SNOW_MOUND_GAIN * 0.6 * (snowTussockCoarse(xz) - 0.5));
}

// Shading normal of the snow surface on ground with normal n, from central
// differences of the full height field: the mounds the mesh is too coarse for
// still catch the light.
fn snowSurfaceNormal(xz: vec2f, n: vec3f, amount: f32) -> vec3f {
  let dx = vec2f(SNOW_NORMAL_STEP_WU, 0.0);
  let dz = vec2f(0.0, SNOW_NORMAL_STEP_WU);
  let gradX = snowSurfaceHeight(xz + dx, amount) - snowSurfaceHeight(xz - dx, amount);
  let gradZ = snowSurfaceHeight(xz + dz, amount) - snowSurfaceHeight(xz - dz, amount);
  return normalize(n - vec3f(gradX, 0.0, gradZ) / (2.0 * SNOW_NORMAL_STEP_WU));
}

// Height left to a grass blade under snow. The blades on the tussocks stand and
// bow a little under the load; the rest are pressed flat beneath the blanket. A
// deeper cover leaves fewer tussocks standing. seed is a per-blade random that
// frays the tussock edges.
fn snowBladeHeightScale(xz: vec2f, seed: f32, amount: f32) -> f32 {
  let load = smoothstep(0.15, 0.8, amount);
  let standsAbove = mix(0.0, 0.66, load);
  let buried = step(snowTussock(xz) + (seed - 0.5) * 0.12, standsAbove);
  return mix(mix(1.0, 0.85, load), 0.0, buried);
}
