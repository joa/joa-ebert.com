// Snow
// ####
//
// Falling snow, placed procedurally like the dust: no vertex buffer, no CPU
// simulation. Every instance hashes a home position inside one of three
// camera-centred boxes (8, 24 and 72 wu wide) that hold the same flake count, so
// every distance octave adds the same amount to the screen. Beyond the last box
// the population is carried statistically by the visibility veil (postprocess,
// sky) — the near-particle / far-field split of Langer et al., "A
// Spectral-Particle Hybrid Method for Rendering Falling Snow", EGSR 2004.
//
// Motion stays continuous whatever the wind does: the CPU integrates one drift
// vector (Renderer#updateSnowDrift) and wraps it on a period every box and every
// speed class divides exactly, so a flake never jumps and the GPU never sees a
// large number. Flakes flutter and spiral as they fall — the steady, fluttering
// and tumbling regimes of a falling disc (Field et al., "Chaotic dynamics of
// falling disks", Nature 388, 1997) — with the phase driven by distance fallen,
// not by time, so it too wraps exactly.
//
// Flakes are lit objects, not glows: grey against a bright sky, white against
// dark trees, glowing only when the sun is behind them (forward scattering).
// They are composited premultiplied, so they can be darker than what is behind.

struct FrameUniforms {
  projectionMatrix: mat4x4f,
  viewMatrix: mat4x4f,
  invProjectionMatrix: mat4x4f,
  invViewMatrix: mat4x4f,
  viewProjectionMatrix: mat4x4f,
  invViewProjectionMatrix: mat4x4f,
  prevViewProjectionMatrix: mat4x4f,
  lightSpaceMatrix: mat4x4f,
  cameraPosition: vec3f,
  time: f32,
  sunDirection: vec3f,
  windTime: f32,
  moonDirection: vec3f,
  windStrength: f32,
  windDirection: vec2f,
  resolution: vec2f,
  sunAboveHorizon: f32,
  near: f32,
  far: f32,
  deltaTime: f32,
}

struct SnowLight {
  pos: vec4f,   // xyz world position, w reach (wu)
  color: vec4f, // rgb radiant colour × intensity
  dir: vec4f,   // xyz beam axis, w cos(half-angle); > 1 = omnidirectional
}

struct SnowUniforms {
  skyLight: vec3f,
  density: f32,        // share of each box's flakes alive, 0..1
  keyLight: vec3f,     // sun or moon colour × how much of it reaches the flakes
  flakeSize: f32,
  keyLightDir: vec3f,
  backlight: f32,      // forward-scattering glow when the light is behind a flake
  drift: vec3f,        // wrapped ∫ velocity dt (wu)
  flutter: f32,
  velocity: vec3f,     // wu/s, for the motion streak
  shutterSec: f32,
  bokeh: f32,
  opacity: f32,
  softDepthWu: f32,    // fade distance against the scene; 0 skips the depth read
  flakesPerShell: u32,
  lightCount: u32,
  smallFlakeCeil: f32, // brightest a sharp flake may be: just under the bloom threshold
  pad: vec2f,
  lights: array<SnowLight, 2>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> snow: SnowUniforms;
@group(1) @binding(1) var gDepthTex: texture_2d<f32>;

const PI: f32 = 3.14159265;
const SHELL_BASE_SIZE: vec3f = vec3f(8.0, 6.0, 8.0); // wu; each further shell is 3× larger
const SHELL_FLOOR: f32 = 0.3;                       // share of the box below the camera
const EDGE_FADE: f32 = 0.1;
// Calm snowfall near freezing falls as aggregates: 5 mm crystals clumped into
// flakes up to 2 cm across.
const FLAKE_RADIUS_MIN: f32 = 0.0025;               // wu
const FLAKE_RADIUS_MAX: f32 = 0.01;
const SPRITE_MIN_PX: f32 = 1.0;
const SPRITE_MAX_PX: f32 = 40.0;
const STREAK_MAX_PX: f32 = 24.0;
// Thin-lens circle of confusion for a lens focused far away, in screen heights at 1 wu.
const LENS_COC: f32 = 0.006;
// Flutter wavelengths are (54 / 16) / n wu of fall, so the drift wrap is exact.
const FLUTTER_WAVELENGTH: f32 = 3.375;
const SNOW_ALBEDO: f32 = 0.92;
// Pre-compensates filmicTonemap()'s transposed AgX inset so white reads white
// (see SNOW_AGX_NEUTRAL in renderer.js).
const SNOW_AGX_NEUTRAL: vec3f = vec3f(0.818, 1.054, 0.999);
const FORWARD_PHASE_G: f32 = 0.6;                   // ice crystals scatter strongly forward

// One triangle enclosing the [-1, 1]² sprite square: three vertex invocations
// per flake instead of a quad's four, which matters at 84k flakes; the corners
// outside the square cost only trivially rejected fragments.
const SPRITE_TRIANGLE = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
// Flakes are ≤ 40 px, so a frustum test on the centre with this much clip-space
// slack never drops a visible sprite.
const FRUSTUM_SLACK: f32 = 1.15;

// PCG hash (Jarzynski & Olano, "Hash Functions for GPU Rendering", JCGT 9(3), 2020).
fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

fn hash3(seed: u32) -> vec3f {
  let a = pcg(seed);
  let b = pcg(a);
  let c = pcg(b);
  return vec3f(vec3u(a, b, c)) * (1.0 / 4294967296.0);
}

fn henyeyGreenstein(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5));
}

fn lineariseDepth(ndcDepth: f32) -> f32 {
  return frame.near * frame.far / (frame.far - ndcDepth * (frame.far - frame.near));
}

fn luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn lampLight(pos: vec3f, toEye: vec3f) -> vec3f {
  var light = vec3f(0.0);
  for (var i = 0u; i < snow.lightCount; i++) {
    let lamp = snow.lights[i];
    let toLamp = lamp.pos.xyz - pos;
    let dist = length(toLamp);
    let reach = lamp.pos.w;
    if (dist >= reach) {
      continue;
    }
    let fromLamp = -toLamp / max(dist, 1e-3);
    let inCone = select(smoothstep(lamp.dir.w, mix(lamp.dir.w, 1.0, 0.35), dot(fromLamp, lamp.dir.xyz)), 1.0, lamp.dir.w > 1.0);
    let falloff = (1.0 - dist / reach) * (1.0 - dist / reach);
    // A flake between the lamp and the eye scatters the beam forward and lights up.
    let phase = 0.3 + min(henyeyGreenstein(dot(fromLamp, toEye), FORWARD_PHASE_G) * 4.0 * PI, 6.0);
    light += lamp.color.rgb * falloff * inCone * phase;
  }
  return light;
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
  @location(1) alpha: f32,
  @location(2) local: vec2f,          // px along / across the streak
  @location(3) halfStreakPx: f32,
  @location(4) spritePx: f32,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instance: u32) -> VertexOutput {
  let shell = instance / snow.flakesPerShell;
  let rank = (f32(instance % snow.flakesPerShell) + 0.5) / f32(snow.flakesPerShell);
  // Flakes beyond the density share fade out one by one, so intensity changes never pop.
  let alive = 1.0 - smoothstep(snow.density - 0.04, snow.density, rank);

  let home = hash3(instance * 3u);
  let traits = hash3(instance * 3u + 1u);
  let phases = hash3(instance * 3u + 2u);

  // Nine speed classes from 0.75× to 1.25×: big aggregates fall faster.
  let speedClass = f32(pcg(instance ^ 0x9e3779b9u) % 9u);
  let speed = (12.0 + speedClass) / 16.0;

  let boxSize = SHELL_BASE_SIZE * select(select(9.0, 3.0, shell == 1u), 1.0, shell == 0u);
  let fallen = -snow.drift.y * speed;
  let flutterN = 2.0 + floor(traits.x * 3.0); // 2, 3 or 4 swings per wavelength
  let flutterPhase = fallen * 2.0 * PI * flutterN / FLUTTER_WAVELENGTH + phases.x * 2.0 * PI;
  let flutterAmp = mix(0.02, 0.08, traits.y) * snow.flutter;
  // Spiral: a lateral swing plus a slower, smaller helix on the other axis.
  let flutter = vec3f(sin(flutterPhase), 0.0, cos(flutterPhase * 0.5 + phases.y * 6.0) * 0.6) * flutterAmp;
  // Gust sheets: a slow swirl coherent across metres, bounded so it never builds up.
  let t = frame.time;
  let gust = vec3f(sin(t * 0.37 + home.z * 2.1 + home.y), 0.0, cos(t * 0.29 + home.x * 1.7)) * (0.15 + 0.6 * frame.windStrength);
  let drifted = home * boxSize + snow.drift * speed + flutter + gust;

  let boxMin = frame.cameraPosition - vec3f(0.5 * boxSize.x, SHELL_FLOOR * boxSize.y, 0.5 * boxSize.z);
  let inBox = fract((drifted - boxMin) / boxSize);
  let pos = boxMin + inBox * boxSize;
  let faceDist = min(inBox, 1.0 - inBox);
  let edgeFade = smoothstep(0.0, EDGE_FADE, min(faceDist.x, min(faceDist.y, faceDist.z)));

  // Most of each box lies outside the view: skip all lighting for those flakes.
  let clip = frame.viewProjectionMatrix * vec4f(pos, 1.0);
  let outside = clip.w < 0.05 || any(abs(clip.xy) > vec2f(clip.w * FRUSTUM_SLACK));
  if (outside || alive <= 0.0) {
    var hidden: VertexOutput;
    hidden.position = vec4f(0.0, 0.0, 2.0, 1.0); // beyond the far plane: clipped
    return hidden;
  }

  let toFlake = pos - frame.cameraPosition;
  let dist = max(length(toFlake), 0.05);
  let toEye = -toFlake / dist;
  let pxPerWu = frame.projectionMatrix[1][1] * frame.resolution.y * 0.5 / dist;
  let radius = mix(FLAKE_RADIUS_MIN, FLAKE_RADIUS_MAX, traits.z * traits.z) * snow.flakeSize;
  let projectedPx = radius * pxPerWu;
  let cocPx = snow.bokeh * LENS_COC * frame.resolution.y / dist;
  let spritePx = clamp(sqrt(projectedPx * projectedPx + cocPx * cocPx), SPRITE_MIN_PX, SPRITE_MAX_PX);
  // A flake drawn larger than it is (sub-pixel, or spread over a blur disc)
  // keeps its true coverage by dimming by area.
  var coverage = min((projectedPx * projectedPx) / (spritePx * spritePx), 1.0);

  // Motion streak: how far the flake moves on screen while the shutter is open.
  let velocity = snow.velocity * speed;
  let clipBefore = frame.viewProjectionMatrix * vec4f(pos - velocity * snow.shutterSec, 1.0);
  let streakPx = (clip.xy / clip.w - clipBefore.xy / max(clipBefore.w, 1e-4)) * 0.5 * frame.resolution;
  let streakLenPx = min(length(streakPx), STREAK_MAX_PX);
  let along = select(vec2f(0.0, 1.0), streakPx / max(length(streakPx), 1e-4), streakLenPx > 0.01);
  let across = vec2f(-along.y, along.x);
  let halfStreakPx = 0.5 * streakLenPx;
  coverage *= spritePx / (spritePx + halfStreakPx);

  // Flakes brushing the lens would fill the frame; let them pass unseen.
  let nearFade = smoothstep(0.12, 0.45, dist);
  // Tumbling plates turn their faces to the eye and away: a slow shimmer, never a glint.
  let tumble = 1.0 + 0.12 * sin(t * mix(1.5, 4.0, phases.z) + phases.y * 40.0);

  // Lighting. Wrapped key light plus a capped forward-scattering lobe.
  let keyDir = snow.keyLightDir;
  let phase = min(henyeyGreenstein(dot(-keyDir, toEye), FORWARD_PHASE_G) * 4.0 * PI, 4.0);
  let key = snow.keyLight * (0.35 + 0.2 * keyDir.y + phase * snow.backlight * 0.5);
  var color = SNOW_ALBEDO * SNOW_AGX_NEUTRAL * (snow.skyLight + key + lampLight(pos, toEye)) * tumble;
  // Bloom thresholds one tap: a 1–2 px flake above it would flicker as it moves.
  // Only defocused discs, spread over many pixels, may glow.
  let ceiling = mix(snow.smallFlakeCeil, 3.0, smoothstep(4.0, 12.0, spritePx));
  color *= min(1.0, ceiling / max(luma(color), 1e-4));

  let alpha = snow.opacity * coverage * edgeFade * nearFade * alive;

  let corner = SPRITE_TRIANGLE[vertexIndex];
  let local = vec2f(corner.x * (spritePx + halfStreakPx), corner.y * spritePx);
  let offsetPx = along * local.x + across * local.y;
  // The quad centres on the streak's midpoint, half a streak behind the flake.
  let center = clip.xy - streakPx / frame.resolution * clip.w;
  let culled = select(1.0, 0.0, alpha < 1e-3);
  let outPos = vec4f(center + offsetPx * 2.0 / frame.resolution * clip.w, clip.z, clip.w) * culled;
  return VertexOutput(outPos, color, alpha, local, halfStreakPx, spritePx);
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
  // Capsule distance: the flake's disc swept along its streak.
  let d = vec2f(max(abs(input.local.x) - input.halfStreakPx, 0.0), input.local.y) / input.spritePx;
  let r = length(d);
  // Sharp flakes are soft dots; out-of-focus ones are flat discs with a soft rim.
  let defocus = smoothstep(3.0, 10.0, input.spritePx);
  let profile = mix(exp(-r * r * 4.0), 1.0 - smoothstep(0.7, 1.0, r), defocus);
  // Peak that makes the profile's integral equal the flake's true disc area
  // (the vertex coverage): the Gaussian spreads over π/4 of the unit disc, the
  // soft-rimmed disc over ~0.72 of it.
  let areaNorm = mix(4.0, 1.39, defocus);

  var depthFade = 1.0;
  if (snow.softDepthWu > 0.0) {
    let sceneDepth = textureLoad(gDepthTex, vec2i(input.position.xy), 0).r;
    let gap = lineariseDepth(sceneDepth) - lineariseDepth(input.position.z);
    depthFade = saturate(gap / snow.softDepthWu);
  }

  let alpha = saturate(input.alpha * profile * areaNorm * depthFade);
  return vec4f(input.color * alpha, alpha);
}
