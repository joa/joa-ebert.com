// Dust
// ####
//
// Airborne dust: tens of thousands of motes placed procedurally — no vertex
// buffer and no CPU simulation. Each instance hashes a home position, drifts with
// the wind plus a slow Brownian wobble, and wraps toroidally inside a box around
// the camera, so motes stay fixed in the world while the box follows the viewer.
// A mote is almost invisible until it forward-scatters sunlight, which is how
// dust reads in a real meadow: a fine haze against the light, nothing with the
// sun behind you.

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
  cursorWorldPos: vec3f,
  cursorRadius: f32,
}

struct DustUniforms {
  skyColor: vec3f,
  intensity: f32,
  sunOcclusion: f32, // cloud × mountain cover of the sun
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> dust: DustUniforms;

const PI: f32 = 3.14159265;
const BOX_SIZE: vec3f = vec3f(14.0, 4.0, 14.0); // wu, centred on the camera horizontally
const BOX_FLOOR: f32 = -1.2;                    // box base, relative to camera height
const EDGE_FADE: f32 = 0.12;                    // share of the box over which motes fade at its faces
const MOTE_RADIUS_MIN: f32 = 0.0015;            // wu
const MOTE_RADIUS_MAX: f32 = 0.006;
const SPRITE_MIN_PX: f32 = 1.5;                 // smaller motes are drawn this size, dimmed by area
const SPRITE_MAX_PX: f32 = 7.0;                 // nearer ones are defocused blur, dimmed by area
const DUST_PHASE_G: f32 = 0.7;                  // Mie forward lobe of micron-scale dust

const QUAD = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));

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

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
  @location(1) quad: vec2f,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instance: u32) -> VertexOutput {
  let home = hash3(instance * 2u);
  let traits = hash3(instance * 2u + 1u);
  let t = frame.time;

  // Dust hangs in near-still air: a few cm/s of drift and a slow lazy sway.
  let wind = vec3f(frame.windDirection.x, 0.0, frame.windDirection.y) * (0.02 + 0.06 * frame.windStrength);
  let swayHz = 0.01 + 0.04 * traits;
  let wobble = sin(t * swayHz * 2.0 * PI + home * 40.0) * vec3f(0.06, 0.03, 0.06);
  let drifted = home * BOX_SIZE + wind * t * mix(0.6, 1.4, traits.x) + wobble;

  let boxMin = frame.cameraPosition + vec3f(-0.5 * BOX_SIZE.x, BOX_FLOOR, -0.5 * BOX_SIZE.z);
  let inBox = fract((drifted - boxMin) / BOX_SIZE);
  let pos = boxMin + inBox * BOX_SIZE;
  let faceDist = min(inBox, 1.0 - inBox);
  let edgeFade = smoothstep(0.0, EDGE_FADE, min(faceDist.x, min(faceDist.y, faceDist.z)));

  let toMote = pos - frame.cameraPosition;
  let dist = max(length(toMote), 0.05);
  let radius = mix(MOTE_RADIUS_MIN, MOTE_RADIUS_MAX, traits.z * traits.z * traits.z);
  let projectedPx = radius * frame.projectionMatrix[1][1] * frame.resolution.y / dist;
  let spritePx = clamp(projectedPx, SPRITE_MIN_PX, SPRITE_MAX_PX);
  // A sub-pixel mote drawn at the minimum size keeps its true light by dimming by
  // area; a near one is out of focus, its light spread thin over a blur disc.
  let energy = min((projectedPx * projectedPx) / (spritePx * spritePx), 1.0)
             * mix(1.0, 0.3, smoothstep(2.0, SPRITE_MAX_PX, spritePx));

  let albedo = 0.7 + 0.3 * traits.y;
  // Motes within arm's reach sweep across the screen with every camera sway and read as insects.
  let nearFade = smoothstep(0.4, 1.2, dist);

  let sunDir = normalize(frame.sunDirection);
  // Forward lobe capped so motes beside the sun glitter rather than blaze, plus a
  // little side-scatter so the haze is there, faintly, wherever the sun reaches.
  let phase = min(henyeyGreenstein(dot(toMote / dist, sunDir), DUST_PHASE_G) * 4.0 * PI, 2.5) + 0.4;
  let sunLow = (1.0 - smoothstep(0.0, 0.35, sunDir.y)) * frame.sunAboveHorizon;
  let sunColor = mix(vec3f(1.0, 0.97, 0.92), vec3f(1.0, 0.62, 0.34), sunLow);
  let sunlight = sunColor * phase * frame.sunAboveHorizon * dust.sunOcclusion;
  let light = (sunlight + dust.skyColor * 0.3) * albedo * dust.intensity * energy * edgeFade * nearFade;

  let clip = frame.viewProjectionMatrix * vec4f(pos, 1.0);
  let corner = QUAD[vertexIndex];
  let offsetNdc = corner * spritePx / frame.resolution * clip.w;
  return VertexOutput(clip + vec4f(offsetNdc, 0.0, 0.0), light, corner);
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
  let falloff = exp(-dot(input.quad, input.quad) * 4.0);
  return vec4f(input.color * falloff, 0.0);
}
