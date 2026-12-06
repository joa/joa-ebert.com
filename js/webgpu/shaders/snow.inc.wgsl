// Lying snow, shared by every surface that carries it (ground, grass, letters)
// and by the grass shadow casters. Driven by frame.snowCover: 0 bare → 1 a
// full blanket. The G-buffer writers store the per-pixel snow share in the
// gNormal payload's second channel; deferred lighting reads it back (snowShare).

// filmicTonemap()'s AgX inset matrix is entered transposed and turns neutral
// grey magenta; this inverse tint (luma 1) makes white come out white. Drop it
// once the matrix is fixed (see SNOW_AGX_NEUTRAL in renderer.js).
const SNOW_AGX_NEUTRAL: vec3f = vec3f(0.818, 1.054, 0.999);
const SNOW_COVER_ALBEDO: vec3f = vec3f(0.88) * SNOW_AGX_NEUTRAL;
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

// How far the blanket lifts the ground; it buries the blade roots and the feet
// of the letters through the ordinary depth test.
fn snowBlanketHeight(xz: vec2f, amount: f32) -> f32 {
  return SNOW_BLANKET_DEPTH_WU * smoothstep(0.2, 0.9, amount) * (0.75 + 0.5 * snowNoise(xz * 0.6));
}

// Height left to a grass blade under snow: a growing share is pressed flat
// beneath the blanket, the rest bow under the load. seed is a per-blade random.
fn snowBladeHeightScale(seed: f32, amount: f32) -> f32 {
  let load = smoothstep(0.15, 0.8, amount);
  let buried = step(seed, 0.75 * load);
  return mix(mix(1.0, 0.75, load), 0.12, buried);
}
