// Shared sky foundation — uniform structs, sky bindings 0–4, Preetham
// atmosphere, and the mountain heightfield march. Included by sky.wgsl (the
// per-pixel sky) and mountain-pano-bake.wgsl (which renders the mountains into
// a lat-long panorama so the sky pass can replace the march with one sample).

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

struct SkyUniforms {
  zenithColor: vec3f,
  sunIntensity: f32,
  horizonColor: vec3f,
  cloudBase: f32,
  cloudTop: f32,
  cloudCoverage: f32,
  cloudSigmaE: f32,
  cloudSteps: u32,
  cloudShadowSteps: u32,
  moonPhase: f32,
  chemtrailCount: u32,
  chemtrailOpacity: f32,
  chemtrailWidth: f32,
  turbidity: f32,
  overcast: f32,
  forestCoverage: f32,
  // Preetham per-frame constants precomputed on CPU (bytes 80–167):
  pYz: f32, pXz: f32, pYzc: f32,
  pFY0: f32, pFx0: f32, pFy0: f32,
  pAY: f32, pBY: f32, pCY: f32, pDY: f32, pEY: f32,
  pAx: f32, pBx: f32, pCx: f32, pDx: f32, pEx: f32,
  pAy: f32, pBy: f32, pCy: f32, pDy: f32, pEy: f32,
  mountainSteps: u32,
  cloudClumping: f32,
  cloudClumpScale: f32,
  cloudBaseLift: f32,
  leafCover: f32,
  leafTurn: f32,
  dormancy: f32,
  chemtrailClockSec: f32,
  chemtrailPersistence: f32,
  snowCover: f32,            // lying snow, 0 bare → 1 blanketed (see snow.inc.wgsl)
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> sky: SkyUniforms;
@group(1) @binding(1) var mountainHeightmap: texture_2d<f32>;
@group(1) @binding(2) var mountainSampler: sampler;
@group(1) @binding(3) var noiseTex: texture_3d<f32>;
@group(1) @binding(4) var noiseSampler: sampler;

const PI: f32 = 3.14159265;
const NOISE_WRAP: f32 = 32.0;
const NOISE_WRAP_SCALE: vec3f = vec3f(NOISE_WRAP, NOISE_WRAP, NOISE_WRAP); // note: allows us to stretch clouds visually

// Mountain panorama band: as baked by mountain-bake.wgsl, no ridge or tree top
// rises above dir.y ≈ 0.10 from anywhere on the field (the peaks are tall but
// kilometres out), so the strip spans only this slice — every row above it
// would be empty sky, and rows are better spent on azimuth, where the trees
// need them. Raise PANO_Y_MAX if the range ever grows taller: renderMountains
// clips there. Bake writes the strip, the sky pass samples it — both must agree.
const PANO_Y_MIN: f32 = -0.05;
const PANO_Y_MAX: f32 = 0.2;

// Noise primitives

fn noise3(p: vec3f) -> f32 {
  let uv = vec3f(p.x + frame.time * 0.1, p.y, p.z + frame.time * 0.11) / NOISE_WRAP_SCALE;
  return textureSampleLevel(noiseTex, noiseSampler, uv, 0.0).r;
}

fn fbm5(p_in: vec3f) -> f32 {
  var f: f32 = 0.0;
  var amp: f32 = 0.5;
  var p = p_in;
  for (var i: i32 = 0; i < 4; i++) {
    f += noise3(p) * amp;
    p = p * 2.02 + vec3f(5.1, 1.3, 3.7);
    amp *= 0.5;
  }
  return f;
}

fn fbmDetail(p_in: vec3f) -> f32 {
  var f: f32 = 0.0;
  var amp: f32 = 0.5;
  var p = p_in;
  for (var i: i32 = 0; i < 3; i++) {
    f += noise3(p) * amp;
    p = p * 2.05 + vec3f(1.7, 9.2, 5.3);
    amp *= 0.5;
  }
  return f;
}

// Preetham 1999 atmospheric scattering

fn perez(cosTheta: f32, gamma: f32, cosGamma: f32,
         A: f32, B: f32, C: f32, D: f32, E: f32) -> f32 {
  return max(0.0, 1.0 + A * exp(B / max(cosTheta, 0.035)))
       * (1.0 + C * exp(D * gamma) + E * cosGamma * cosGamma);
}

fn xyYToRgb(x: f32, y: f32, Y: f32) -> vec3f {
  let yInv = Y / max(y, 0.001);
  let X = yInv * x;
  let Z = yInv * (1.0 - x - y);
  return max(vec3f(
     3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
    -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z,
     0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
  ), vec3f(0.0)) * 0.0625;
}

fn preethamSky(dir: vec3f, sunDir: vec3f) -> vec3f {
  let cosTheta = max(dir.y, 0.01);
  let cosGamma = clamp(dot(dir, sunDir), -1.0, 1.0);
  let gamma = acos(cosGamma);

  let fY = perez(cosTheta, gamma, cosGamma, sky.pAY, sky.pBY, sky.pCY, sky.pDY, sky.pEY);
  let fx = perez(cosTheta, gamma, cosGamma, sky.pAx, sky.pBx, sky.pCx, sky.pDx, sky.pEx);
  let fy = perez(cosTheta, gamma, cosGamma, sky.pAy, sky.pBy, sky.pCy, sky.pDy, sky.pEy);

  let Y = sky.pYz * fY / max(sky.pFY0, 0.001);
  let x = sky.pXz * fx / max(sky.pFx0, 0.001);
  let y = sky.pYzc * fy / max(sky.pFy0, 0.001);
  let clear = xyYToRgb(x, y, Y);
  let overcastY = sky.pYz * ((1.0 + 2.0 * cosTheta) / 3.0);
  let oc = xyYToRgb(sky.pXz, sky.pYzc, overcastY);
  return mix(clear, oc, clamp(sky.overcast, 0.0, 1.0));
}

// Clear-sky horizon in high sun: pale, close to white, still blue.
const CLEAR_HORIZON_BLUE: vec3f = vec3f(0.62, 0.74, 0.92);

fn atmosphere(dir: vec3f) -> vec3f {
  let sunDir = normalize(frame.sunDirection);
  let sunElev = sunDir.y;
  let elevation = clamp(dir.y, 0.0, 1.0);
  let nightSky = mix(sky.horizonColor, sky.zenithColor, pow(elevation, 0.5));
  if (sunElev <= -0.1) {
    return nightSky;
  }
  let daySky = preethamSky(dir, sunDir);
  // Preetham chromaticity trends magenta, so build a clean gradient here, a rich
  // zenith easing to a pale horizon, and anchor the physical sky to it. While the
  // sun is high the horizon is a fixed pale blue (the keyframes start blending
  // toward sunset hours early); the keyframe horizon takes over as it drops.
  // Anchor hard when the sun is high (where Preetham reads purple), but release
  // it near the horizon so golden-hour warmth survives.
  let highSun = smoothstep(0.12, 0.35, sunElev);
  let horizonRef = mix(sky.horizonColor, CLEAR_HORIZON_BLUE, highSun);
  let refSky = mix(horizonRef, sky.zenithColor, pow(elevation, 0.5));
  // Preetham is brightest and most purple right at the horizon; when the sun is
  // high, push the anchor to near-full there to erase the residual purple strip
  // along the mountain line. Gated by highSun so low-sun warmth is untouched.
  let horizonExtra = (1.0 - smoothstep(0.0, 0.15, elevation)) * highSun * 0.06;
  let anchorStr = min(mix(0.2, 0.92, highSun) + horizonExtra, 0.98);
  let corrected = mix(daySky, refSky, anchorStr);
  let blend = smoothstep(-0.1, 0.15, sunElev);
  return mix(nightSky, corrected, blend);
}

// Mountains

// R + A / 255 = height / 420, GB = packed normal.xz (see mountain-bake.wgsl).
fn sampleMtn(xz: vec2f) -> vec4f {
  let uv = clamp(xz / 20000.0 + 0.5, vec2f(0.0), vec2f(1.0));
  return textureSampleLevel(mountainHeightmap, mountainSampler, uv, 0.0);
}

fn mtnHeight(s: vec4f) -> f32 {
  return (s.r + s.a / 255.0) * 420.0;
}

fn mtnNormal(s: vec4f) -> vec3f {
  return normalize(vec3f(s.g * 2.0 - 1.0, 1.0, s.b * 2.0 - 1.0));
}

// Forest
//
// Trees are solid primitives — a trunk cylinder under a conifer cone or a
// broadleaf ellipsoid — so sky and farther trees show between the trunks and
// under the crowns. Two jittered grids (offset by half a cell) each hold at most
// one tree per cell, sized to stay inside it. A ray visits the cells it crosses
// with a 2D DDA (Amanatides & Woo 1987, "A Fast Voxel Traversal Algorithm for
// Ray Tracing") and intersects each tree analytically; because a tree never
// leaves its cell, the first hit in traversal order is the nearest one in that
// grid. Density thins toward clearings, the treeline and steep slopes; toward
// the field the forest ends in a wall with a few groves in front of it (see
// forestDensity).

const TREE_CELL: f32 = 20.0;
const TREE_JITTER: f32 = 0.12;       // fraction of a cell
const TREE_MAX_HEIGHT: f32 = 28.0;
const TREE_MAX_RADIUS: f32 = (0.5 - TREE_JITTER) * TREE_CELL;
const PLANTING_NEAR: f32 = 330.0;    // nothing grows nearer: the march starts 300 wu from a camera that roams the field
const FOREST_NEAR: f32 = 450.0;      // mean distance from the field centre where woods begin
const FOREST_EDGE_SWING: f32 = 110.0; // how far the forest edge advances/recedes from it
const FOREST_EDGE_DEPTH: f32 = 90.0; // from the first trees to full forest
const FIRS_FROM: f32 = 800.0;        // no conifers nearer the field centre than this
const FOREST_FAR: f32 = 5000.0;      // beyond this a tree is far below a panorama texel
const WOODS_MAX_DENSITY: f32 = 0.8;  // keeps gaps between crowns even in dense forest
const TREELINE: f32 = 150.0;
const DDA_MAX_CELLS: i32 = 24;
const NO_HIT: f32 = 1e9;

struct ForestHit {
  t: f32,                            // NO_HIT when nothing was hit
  normal: vec3f,
  albedo: vec3f,
  leafy: f32,                        // 1 on a crown, 0 on a trunk
}

const FOREST_MISS: ForestHit = ForestHit(NO_HIT, vec3f(0.0, 1.0, 0.0), vec3f(0.0), 0.0);

fn treeHash(cell: vec2f) -> vec4f {
  let p = vec4f(dot(cell, vec2f(127.1, 311.7)), dot(cell, vec2f(269.5, 183.3)),
                dot(cell, vec2f(419.2, 371.9)), dot(cell, vec2f(74.7, 246.1)));
  return fract(sin(p) * 43758.5453);
}

// 0..1 tree density from clearings (static noise patches scaled by
// forestCoverage), the snow/treeline band, slope and a ragged forest edge.
//
// Trees never stand alone. A single tree out on the flats is a dark, symmetric
// shape against pale haze, tilted by the wide-angle view — it reads as a stage
// prop however it is modelled, while the same trees overlapping in a mass read
// as woodland. So the forest starts as a wall, and the open ground in front
// of it carries tight groves with bare meadow between them.
fn forestDensity(xz: vec2f, groundH: f32, normalY: f32) -> f32 {
  let patchUV = fract(vec3f(xz.x * 0.0035, xz.y * 0.0035, 0.71) / NOISE_WRAP_SCALE);
  let patchNoise = textureSampleLevel(noiseTex, noiseSampler, patchUV, 0.0).r;
  let clearing = smoothstep(0.92 - sky.forestCoverage, 1.08 - sky.forestCoverage, patchNoise);
  let belowTreeline = 1.0 - smoothstep(TREELINE - 45.0, TREELINE, groundH + patchNoise * 40.0);
  let gentle = smoothstep(0.5, 0.75, normalY);
  // The forest edge reaches toward the field in places and falls back in
  // others, so the nearest trees sit at different depths and haze levels.
  let edgeUV = fract(vec3f(xz.x * 0.0011, xz.y * 0.0011, 0.29) / NOISE_WRAP_SCALE);
  let edgeNoise = textureSampleLevel(noiseTex, noiseSampler, edgeUV, 0.0).r;
  let forestStart = FOREST_NEAR + (edgeNoise - 0.5) * 2.0 * FOREST_EDGE_SWING;
  let dist = length(xz);
  let woods = clearing * smoothstep(forestStart, forestStart + FOREST_EDGE_DEPTH, dist);
  // Groves: islands of a ~50 wu noise, a few crowns across. The steep threshold
  // packs them full inside and leaves nothing straggling outside.
  let groveUV = fract(vec3f(xz.x * 0.02, xz.y * 0.02, 0.87) / NOISE_WRAP_SCALE);
  let groveNoise = textureSampleLevel(noiseTex, noiseSampler, groveUV, 0.0).r;
  let groveThreshold = 1.0 - 0.55 * sky.forestCoverage;
  let grove = smoothstep(groveThreshold, groveThreshold + 0.05, groveNoise);
  let planted = max(woods, grove) * smoothstep(PLANTING_NEAR, PLANTING_NEAR + 20.0, dist);
  return planted * WOODS_MAX_DENSITY * belowTreeline * gentle;
}

// Nearest root of a·s² + 2b·s + c = 0 in [tMin, tMax] whose hit height lies in
// [yLo, yHi], tested near-to-far; NO_HIT otherwise.
fn firstRoot(a: f32, b: f32, c: f32, tMin: f32, tMax: f32, o: vec3f, d: vec3f, yLo: f32, yHi: f32) -> f32 {
  let disc = b * b - a * c;
  if (disc < 0.0 || abs(a) < 1e-8) {
    return NO_HIT;
  }
  let root = sqrt(disc);
  let s0 = (-b - root) / a;
  let s1 = (-b + root) / a;
  let near = min(s0, s1);
  let far = max(s0, s1);
  let yNear = o.y + d.y * near;
  if (near >= tMin && near <= tMax && yNear >= yLo && yNear <= yHi) {
    return near;
  }
  let yFar = o.y + d.y * far;
  if (far >= tMin && far <= tMax && yFar >= yLo && yFar <= yHi) {
    return far;
  }
  return NO_HIT;
}

// Detail levels, by distance of the traced segment:
// - hero (the groves and roughly the first five forest rows): the crown is
//   a foliage density field marched inside its bounding cylinder — fir tiers
//   end in branch-tip spokes, broadleaf lobes break into clumps with holes
//   that show the sky and the trees behind;
// - detailed: the same tiers and lobes as exact cones and spheres;
// - far: one cone or an ellipsoid with two lobes, where a tree spans only a
//   few panorama texels and anything finer is invisible.
const TREE_HERO_DISTANCE: f32 = 900.0;
const TREE_DETAIL_DISTANCE: f32 = 1500.0;
const LOD_HERO: i32 = 0;
const LOD_DETAILED: i32 = 1;
const LOD_FAR: i32 = 2;
const HERO_MARCH_STEPS: i32 = 20;
// Noise can push foliage up to 1.3 lobe radii out (see broadleafDensity), so
// lobes are inflated by this much when bounding the march.
const FOLIAGE_REACH: f32 = 1.3;
const CORE_BIT: u32 = 1u << 12u;
const BISECT_STEPS: i32 = 4;
const GRADIENT_EPS: f32 = 0.2;
const MARCH_STAGE: i32 = 0;
const BISECT_STAGE: i32 = 1;
const GRADIENT_STAGE: i32 = 2;
const CONIFER_TIERS: i32 = 7;
const BROADLEAF_LOBES: i32 = 12;
const BROADLEAF_LOBES_FAR: i32 = 2;
const GOLDEN_ANGLE_RAD: f32 = 2.39996;

struct Surface {
  t: f32,
  normal: vec3f,
}

struct TreeShape {
  height: f32,
  crownBase: f32,
  radius: f32,                       // widest crown extent, always ≤ TREE_MAX_RADIUS
  conifer: bool,
}

struct Tier {
  baseY: f32,
  apexY: f32,
  radius: f32,
  shift: vec2f,
}

fn lobeHash(h: vec4f, i: f32) -> vec3f {
  let p = vec3f(i * 12.9898 + h.x * 78.233, i * 39.346 + h.y * 11.135, i * 73.156 + h.w * 52.235);
  return fract(sin(p) * 43758.5453);
}

// Whorls: each tier is a cone overlapping the one above, narrowing with height
// and nudged off-axis (by at most the slack to the widest tier, so the tree
// stays within shape.radius).
fn coniferTier(shape: TreeShape, h: vec4f, tier: i32) -> Tier {
  let fi = f32(tier);
  let j = lobeHash(h, fi);
  let tierSpan = (shape.height - shape.crownBase) / f32(CONIFER_TIERS);
  let baseY = shape.crownBase + fi * tierSpan;
  let apexY = select(min(shape.height, baseY + tierSpan * 2.2), shape.height, tier == CONIFER_TIERS - 1);
  let radius = shape.radius * (1.0 - 0.75 * fi / f32(CONIFER_TIERS)) * mix(0.7, 1.0, j.x);
  return Tier(baseY, apexY, radius, (j.yz - 0.5) * (shape.radius - radius));
}

fn broadleafCentre(shape: TreeShape) -> vec3f {
  return vec3f(0.0, (shape.height + shape.crownBase) * 0.5, 0.0);
}

fn broadleafCoreRadii(shape: TreeShape) -> vec3f {
  let halfHeight = (shape.height - shape.crownBase) * 0.5;
  return vec3f(shape.radius * 0.7, halfHeight * 0.85, shape.radius * 0.7);
}

// Sphere lobes of varied size spread over the crown at golden-angle spacing,
// hanging down the trunk too, so the crown is not a ball on a stick. Returns
// centre (xyz) and radius (w).
fn broadleafLobe(shape: TreeShape, h: vec4f, lobe: i32, detailed: bool) -> vec4f {
  let fi = f32(lobe);
  let j = lobeHash(h, fi);
  let halfHeight = (shape.height - shape.crownBase) * 0.5;
  let centre = broadleafCentre(shape);
  // Many small lobes up close, a few big ones where only the outline survives.
  let radius = shape.radius * select(mix(0.32, 0.5, j.x), mix(0.22, 0.38, j.x), detailed);
  let yRel = mix(-0.7, 0.6, j.y);
  let reach = (shape.radius - radius) * sqrt(max(1.0 - yRel * yRel * 0.6, 0.2)) * mix(0.6, 1.0, j.z);
  let angleRad = h.z * 6.2832 + fi * GOLDEN_ANGLE_RAD;
  let y = min(yRel * halfHeight, shape.height - centre.y - radius * 0.6);
  return vec4f(centre + vec3f(cos(angleRad) * reach, y, sin(angleRad) * reach), radius);
}

// Cone with its apex at apexY and a skirt of `radius` at baseY; the skirt's
// underside is closed so a camera below it sees a solid whorl.
fn intersectCone(o: vec3f, d: vec3f, tMin: f32, tMax: f32, apexY: f32, baseY: f32, radius: f32) -> Surface {
  var surface = Surface(NO_HIT, vec3f(0.0, 1.0, 0.0));
  let k2 = (radius * radius) / ((apexY - baseY) * (apexY - baseY));
  let w = apexY - o.y;
  let a = d.x * d.x + d.z * d.z - k2 * d.y * d.y;
  let b = o.x * d.x + o.z * d.z + k2 * w * d.y;
  let c = o.x * o.x + o.z * o.z - k2 * w * w;
  let t = firstRoot(a, b, c, tMin, tMax, o, d, baseY, apexY);
  if (t < NO_HIT) {
    let p = o + d * t;
    surface = Surface(t, normalize(vec3f(p.x, k2 * (apexY - p.y), p.z)));
  }
  if (d.y > 0.0) {
    let sCap = (baseY - o.y) / d.y;
    let capXZ = o.xz + d.xz * sCap;
    if (sCap >= tMin && sCap < min(surface.t, tMax) && dot(capXZ, capXZ) <= radius * radius) {
      surface = Surface(sCap, vec3f(0.0, -1.0, 0.0));
    }
  }
  return surface;
}

fn intersectEllipsoid(o: vec3f, d: vec3f, tMin: f32, tMax: f32, centre: vec3f, radii: vec3f) -> Surface {
  let oe = (o - centre) / radii;
  let de = d / radii;
  let t = firstRoot(dot(de, de), dot(oe, de), dot(oe, oe) - 1.0, tMin, tMax, o, d, -NO_HIT, NO_HIT);
  if (t >= NO_HIT) {
    return Surface(NO_HIT, vec3f(0.0, 1.0, 0.0));
  }
  return Surface(t, normalize((o + d * t - centre) / (radii * radii)));
}

fn intersectConifer(o: vec3f, d: vec3f, tMin: f32, tMax: f32, shape: TreeShape, h: vec4f, lod: i32) -> Surface {
  if (lod == LOD_FAR) {
    return intersectCone(o, d, tMin, tMax, shape.height, shape.crownBase, shape.radius);
  }
  var crown = Surface(NO_HIT, vec3f(0.0, 1.0, 0.0));
  for (var i: i32 = 0; i < CONIFER_TIERS; i++) {
    let tier = coniferTier(shape, h, i);
    let surface = intersectCone(o - vec3f(tier.shift.x, 0.0, tier.shift.y), d, tMin, min(tMax, crown.t),
                                tier.apexY, tier.baseY, tier.radius);
    if (surface.t < crown.t) {
      crown = surface;
    }
  }
  return crown;
}

fn intersectBroadleaf(o: vec3f, d: vec3f, tMin: f32, tMax: f32, shape: TreeShape, h: vec4f, lod: i32) -> Surface {
  let detailed = lod != LOD_FAR;
  var crown = intersectEllipsoid(o, d, tMin, tMax, broadleafCentre(shape), broadleafCoreRadii(shape));
  let lobes = select(BROADLEAF_LOBES_FAR, BROADLEAF_LOBES, detailed);
  for (var i: i32 = 0; i < lobes; i++) {
    let lobe = broadleafLobe(shape, h, i, detailed);
    let surface = intersectEllipsoid(o, d, tMin, min(tMax, crown.t), lobe.xyz, vec3f(lobe.w));
    if (surface.t < crown.t) {
      crown = surface;
    }
  }
  return crown;
}

// Hero level: signed foliage density, > 0 inside the crown.

fn foliageNoise(p: vec3f, h: vec4f) -> f32 {
  let uv = (p + h.xyz * 61.0) * 0.55 / NOISE_WRAP_SCALE;
  return textureSampleLevel(noiseTex, noiseSampler, fract(uv), 0.0).r;
}

// Each tier's skirt is scalloped into eight branch-tip spokes that fade toward
// its apex, and noise swells or thins whole branch clumps.
fn coniferDensity(p: vec3f, shape: TreeShape, h: vec4f) -> f32 {
  let clump = 0.8 + 0.4 * foliageNoise(p, h);
  var density = -1.0;
  for (var i: i32 = 0; i < CONIFER_TIERS; i++) {
    let tier = coniferTier(shape, h, i);
    if (p.y < tier.baseY || p.y > tier.apexY) {
      continue;
    }
    let q = p.xz - tier.shift;
    let towardSkirt = (tier.apexY - p.y) / (tier.apexY - tier.baseY);
    let spokes = pow(abs(cos(atan2(q.y, q.x) * 4.0 + f32(i) * 1.7)), 0.6);
    let radius = tier.radius * towardSkirt * mix(1.0, 0.5 + 0.5 * spokes, towardSkirt) * clump;
    density = max(density, 1.0 - length(q) / max(radius, 1e-3));
  }
  return density;
}

// Lobes become leaf clumps: deep inside they are solid, but near their surface
// the noise decides, which frays the outline and opens holes through thin parts.
// Only the lobes in `lobeMask` (those the ray passes near) are evaluated.
fn broadleafDensity(p: vec3f, shape: TreeShape, h: vec4f, lobeMask: u32) -> f32 {
  var density = -1.0;
  if ((lobeMask & CORE_BIT) != 0u) {
    density = 1.0 - length((p - broadleafCentre(shape)) / broadleafCoreRadii(shape));
  }
  for (var i: i32 = 0; i < BROADLEAF_LOBES; i++) {
    if ((lobeMask & (1u << u32(i))) == 0u) {
      continue;
    }
    let lobe = broadleafLobe(shape, h, i, true);
    density = max(density, 1.0 - length(p - lobe.xyz) / lobe.w);
  }
  return density + (foliageNoise(p, h) - 0.5) * 0.8 - 0.1;
}

fn crownDensity(p: vec3f, shape: TreeShape, h: vec4f, lobeMask: u32) -> f32 {
  if (shape.conifer) {
    return coniferDensity(p, shape, h);
  }
  return broadleafDensity(p, shape, h, lobeMask);
}

// Entry/exit of a ray through an axis-aligned ellipsoid (x > y means a miss).
fn ellipsoidSpan(o: vec3f, d: vec3f, centre: vec3f, radii: vec3f) -> vec2f {
  let oe = (o - centre) / radii;
  let de = d / radii;
  let a = dot(de, de);
  let b = dot(oe, de);
  let disc = b * b - a * (dot(oe, oe) - 1.0);
  if (disc < 0.0) {
    return vec2f(NO_HIT, -NO_HIT);
  }
  let root = sqrt(disc);
  return vec2f((-b - root) / a, (-b + root) / a);
}

// Entry/exit of a ray through the vertical cylinder around the crown (x > y
// means it misses).
fn cylinderSpan(o: vec3f, d: vec3f, radius: f32, yLo: f32, yHi: f32, tMin: f32, tMax: f32) -> vec2f {
  let a = dot(d.xz, d.xz);
  let b = dot(o.xz, d.xz);
  let c = dot(o.xz, o.xz) - radius * radius;
  let disc = b * b - a * c;
  if (disc < 0.0 || a < 1e-8) {
    return vec2f(1.0, 0.0);
  }
  let root = sqrt(disc);
  var span = vec2f(max((-b - root) / a, tMin), min((-b + root) / a, tMax));
  if (abs(d.y) > 1e-6) {
    let tLo = (yLo - o.y) / d.y;
    let tHi = (yHi - o.y) / d.y;
    span = vec2f(max(span.x, min(tLo, tHi)), min(span.y, max(tLo, tHi)));
  } else if (o.y < yLo || o.y > yHi) {
    return vec2f(1.0, 0.0);
  }
  return span;
}

// Fixed-count march, bisected at the first sign change; the normal is the
// density gradient. The march spans the crown's bounding cylinder, narrowed
// for a broadleaf to the inflated lobes the ray actually crosses — most rays
// through a crown's cylinder miss every lobe and skip the march entirely.
fn marchCrown(o: vec3f, d: vec3f, tMin: f32, tMax: f32, shape: TreeShape, h: vec4f) -> Surface {
  let yLo = select(shape.crownBase - shape.radius * 0.5, shape.crownBase, shape.conifer);
  // Frayed broadleaf clumps poke above the top lobes; a tight lid would shear them flat.
  let yHi = shape.height + select(shape.radius * 0.5, 0.5, shape.conifer);
  var span = cylinderSpan(o, d, shape.radius, yLo, yHi, tMin, tMax);
  var lobeMask = 0u;
  if (!shape.conifer) {
    var lobeSpan = ellipsoidSpan(o, d, broadleafCentre(shape), broadleafCoreRadii(shape) * FOLIAGE_REACH);
    if (lobeSpan.x <= lobeSpan.y) {
      lobeMask = CORE_BIT;
    }
    for (var i: i32 = 0; i < BROADLEAF_LOBES; i++) {
      let lobe = broadleafLobe(shape, h, i, true);
      let s = ellipsoidSpan(o, d, lobe.xyz, vec3f(lobe.w * FOLIAGE_REACH));
      if (s.x <= s.y) {
        lobeMask |= 1u << u32(i);
        lobeSpan = vec2f(min(lobeSpan.x, s.x), max(lobeSpan.y, s.y));
      }
    }
    if (lobeMask == 0u) {
      return Surface(NO_HIT, vec3f(0.0, 1.0, 0.0));
    }
    span = vec2f(max(span.x, lobeSpan.x), min(span.y, lobeSpan.y));
  }
  if (span.x >= span.y) {
    return Surface(NO_HIT, vec3f(0.0, 1.0, 0.0));
  }
  // One density call site driven by a small state machine (march, then bisect,
  // then gradient): every extra inlined copy of crownDensity bloats the whole
  // bake shader's registers and slows even pixels that never reach a tree.
  let dt = (span.y - span.x) / f32(HERO_MARCH_STEPS);
  var stage = MARCH_STAGE;
  var step = 1;
  var lo = span.x;
  var hi = span.x;
  var hitPos = vec3f(0.0);
  var centreDensity = 0.0;
  var gradient = vec3f(0.0);
  for (var n: i32 = 0; n < HERO_MARCH_STEPS + BISECT_STEPS + 4; n++) {
    var query: vec3f;
    if (stage == MARCH_STAGE) {
      query = o + d * (span.x + dt * f32(step));
    } else if (stage == BISECT_STAGE) {
      query = o + d * (0.5 * (lo + hi));
    } else {
      // step 0 samples the hit itself, steps 1–3 one offset per axis.
      query = hitPos + GRADIENT_EPS * vec3f(f32(step == 1), f32(step == 2), f32(step == 3));
    }
    let density = crownDensity(query, shape, h, lobeMask);

    if (stage == MARCH_STAGE) {
      if (density > 0.0) {
        hi = span.x + dt * f32(step);
        lo = hi - dt;
        stage = BISECT_STAGE;
        step = 0;
      } else {
        step++;
        if (step > HERO_MARCH_STEPS) {
          break;
        }
      }
    } else if (stage == BISECT_STAGE) {
      let mid = 0.5 * (lo + hi);
      if (density > 0.0) {
        hi = mid;
      } else {
        lo = mid;
      }
      step++;
      if (step == BISECT_STEPS) {
        hitPos = o + d * hi;
        stage = GRADIENT_STAGE;
        step = 0;
      }
    } else {
      if (step == 0) {
        centreDensity = density;
      } else {
        gradient[step - 1] = density - centreDensity;
      }
      step++;
      if (step == 4) {
        let normal = select(-d, -normalize(gradient), dot(gradient, gradient) > 1e-10);
        return Surface(hi, normal);
      }
    }
  }
  return Surface(NO_HIT, vec3f(0.0, 1.0, 0.0));
}

// o is the ray origin relative to the tree base (trunk foot on the ground).
fn intersectTree(o: vec3f, d: vec3f, tMin: f32, tMax: f32, h: vec4f, density: f32, firShare: f32, lod: i32) -> ForestHit {
  var hit = FOREST_MISS;
  let fullHeight = TREE_MAX_HEIGHT * mix(0.55, 1.0, h.y) * mix(0.75, 1.0, density);
  let conifer = h.w < firShare;
  // No two trees share a green: each leans toward a sun-bleached yellow or a
  // deep blue-green, and is a little lighter or darker than its neighbours.
  let tint = lobeHash(h, 31.0);
  let shade = mix(0.75, 1.25, tint.x);
  var shape: TreeShape;
  var leaves = 1.0;
  if (conifer) {
    // Slim spires of very uneven height: equal firs along a ridge draw a comb.
    let height = fullHeight * mix(0.5, 1.0, tint.z);
    shape = TreeShape(height, height * mix(0.05, 0.15, h.z), height * 0.2, true);
    hit.albedo = mix(vec3f(0.065, 0.15, 0.05), vec3f(0.12, 0.2, 0.045), tint.y) * shade;
  } else {
    // Broadleaves stay below the firs and carry their crown wide and almost to
    // the ground, the way trees at a wood's edge do. Bare trunks under a level
    // crown line would show the bright haze behind them like a colonnade.
    let height = fullHeight * 0.82;
    shape = TreeShape(height, height * mix(0.03, 0.12, h.z), min(height * 0.42, TREE_MAX_RADIUS), false);
    // Season: each tree leafs out, turns and drops on its own schedule (tint.z
    // staggers it), turning rust to gold, then leaves a grey-brown twig crown.
    leaves = smoothstep(tint.z * 0.5, tint.z * 0.5 + 0.5, sky.leafCover);
    let summerLeaf = mix(vec3f(0.1, 0.22, 0.04), vec3f(0.22, 0.3, 0.05), tint.y);
    let autumnLeaf = mix(vec3f(0.3, 0.13, 0.04), vec3f(0.36, 0.28, 0.06), tint.y);
    let turned = clamp(sky.leafTurn * mix(0.35, 1.2, tint.z), 0.0, 1.0);
    let twigs = vec3f(0.085, 0.07, 0.06);
    hit.albedo = mix(twigs, mix(summerLeaf, autumnLeaf, turned), leaves) * shade;
  }
  let height = shape.height;

  var crown: Surface;
  if (lod == LOD_HERO) {
    crown = marchCrown(o, d, tMin, tMax, shape, h);
  } else if (conifer) {
    crown = intersectConifer(o, d, tMin, tMax, shape, h, lod);
  } else {
    crown = intersectBroadleaf(o, d, tMin, tMax, shape, h, lod);
  }
  if (crown.t < NO_HIT) {
    // Self-shadowing: the lower crown sits in its own and its neighbours' shade.
    let p = o + d * crown.t;
    let crownHeight = clamp((p.y - shape.crownBase) / (height - shape.crownBase), 0.0, 1.0);
    hit.albedo *= mix(0.45, 1.0, crownHeight);
    if (lod != LOD_FAR) {
      // Structure inside the crown, where a flat fill would read as a cutout.
      // A fir is light on each whorl's skirt and dark in the recess under the
      // next one; a broadleaf is light on its lobes' tips and dark in the
      // crevices between them. Leaf clumps mottle both.
      var exposure: f32;
      if (conifer) {
        let recess = fract(crownHeight * f32(CONIFER_TIERS));
        exposure = mix(1.0, 0.4, recess * recess);
      } else {
        let fromCentre = (p - broadleafCentre(shape)) / vec3f(shape.radius, (height - shape.crownBase) * 0.5, shape.radius);
        exposure = mix(0.5, 1.0, smoothstep(0.45, 1.0, length(fromCentre)));
      }
      hit.albedo *= exposure * mix(0.7, 1.25, foliageNoise(p, h));
    }
    hit.t = crown.t;
    hit.normal = crown.normal;
    hit.leafy = leaves; // a bare crown has no leaves to glow through
  }

  // Trunk: buried a little so slopes never show its foot floating. Up close it
  // runs on into the crown, where the holes between broadleaf clumps show it.
  let trunkRadius = max(height * 0.035, 0.45);
  let trunkTop = select(shape.crownBase + 1.0, (height + shape.crownBase) * 0.5, lod == LOD_HERO && !conifer);
  let a = d.x * d.x + d.z * d.z;
  let b = o.x * d.x + o.z * d.z;
  let c = o.x * o.x + o.z * o.z - trunkRadius * trunkRadius;
  let trunkT = firstRoot(a, b, c, tMin, min(tMax, hit.t), o, d, -4.0, trunkTop);
  if (trunkT < hit.t) {
    let p = o + d * trunkT;
    hit.t = trunkT;
    hit.normal = normalize(vec3f(p.x, 0.0, p.z));
    hit.albedo = vec3f(0.045, 0.035, 0.028); // dark: a trunk stands in its own crown's shade
    hit.leafy = 0.0;
  }
  return hit;
}

fn traceTreeGrid(ro: vec3f, rd: vec3f, t0: f32, t1: f32, grid: vec2f) -> ForestHit {
  let q0 = (ro.xz + rd.xz * t0) / TREE_CELL + grid;
  let dq = rd.xz / TREE_CELL;
  let dqSafe = select(vec2f(1e-6), dq, abs(dq) > vec2f(1e-6));
  let stepDir = sign(dqSafe);
  let tDelta = abs(1.0 / dqSafe);
  var cell = floor(q0);
  var tNext = t0 + (cell + max(stepDir, vec2f(0.0)) - q0) / dqSafe;
  let crownReach = TREE_MAX_RADIUS * length(rd.xz);

  for (var i: i32 = 0; i < DDA_MAX_CELLS; i++) {
    let h = treeHash(cell + grid * 17.0);
    let baseXZ = (cell + 0.5 + (h.yz - 0.5) * 2.0 * TREE_JITTER - grid) * TREE_CELL;
    // Two tests that need no texture reject most cells: no cell is denser than
    // WOODS_MAX_DENSITY, and the ray has to pass within the widest possible
    // crown of the trunk axis (as a 2D cross product — the difference of
    // squared distances would cancel away its precision kilometres out).
    let toAxis = baseXZ - ro.xz;
    if (h.x < WOODS_MAX_DENSITY && abs(toAxis.x * rd.z - toAxis.y * rd.x) < crownReach) {
      let s = sampleMtn(baseXZ);
      let groundH = mtnHeight(s);
      let density = forestDensity(baseXZ, groundH, mtnNormal(s).y);
      if (h.x < density) {
        let o = ro - vec3f(baseXZ.x, groundH, baseXZ.y);
        let lod = select(select(LOD_FAR, LOD_DETAILED, t0 < TREE_DETAIL_DISTANCE), LOD_HERO, t0 < TREE_HERO_DISTANCE);
        // Firs take over toward the treeline, but stay out of the woods by the
        // field: the header's wide view tilts every vertical at its edges by
        // some 30°, which turns a nearby spire into a leaning fin. Round
        // broadleaf crowns carry the same tilt without showing it.
        let firShare = mix(0.3, 0.95, smoothstep(20.0, TREELINE, groundH)) * smoothstep(FIRS_FROM, FIRS_FROM + 700.0, length(baseXZ));
        let hit = intersectTree(o, rd, t0, t1, h, density, firShare, lod);
        if (hit.t < NO_HIT) {
          return hit;
        }
      }
    }
    if (min(tNext.x, tNext.y) >= t1) {
      break;
    }
    if (tNext.x < tNext.y) {
      cell.x += stepDir.x;
      tNext.x += tDelta.x;
    } else {
      cell.y += stepDir.y;
      tNext.y += tDelta.y;
    }
  }
  return FOREST_MISS;
}

// Both grids go through one looped traceTreeGrid call site: a second inlined
// copy of the tree intersection would bloat the whole bake shader (see marchCrown).
fn traceForest(ro: vec3f, rd: vec3f, t0: f32, t1: f32) -> ForestHit {
  var nearest = FOREST_MISS;
  for (var grid: i32 = 0; grid < 2; grid++) {
    let hit = traceTreeGrid(ro, rd, t0, min(t1, nearest.t), vec2f(0.5 * f32(grid)));
    if (hit.t < nearest.t) {
      nearest = hit;
    }
  }
  return nearest;
}

// Multi-layer surface albedo: height stratification, slope-aware snow, geological strata.
fn mtnMaterial(pos: vec3f, normal: vec3f) -> vec3f {
  let relH = clamp(pos.y / 420.0, 0.0, 1.0);
  let slope = 1.0 - normal.y;  // 0 = flat, 1 = vertical

  // Height-stratified rock palette (warm lower → cool upper)
  let lowRock   = vec3f(0.23, 0.20, 0.16);
  let midRock   = vec3f(0.19, 0.20, 0.22);
  let highRock  = vec3f(0.16, 0.18, 0.24);
  let cliffRock = vec3f(0.09, 0.10, 0.12);

  var rock = mix(lowRock, midRock, smoothstep(0.12, 0.42, relH));
  rock = mix(rock, highRock, smoothstep(0.52, 0.82, relH));

  // Geological strata: subtle sinusoidal height bands
  let strata = sin(pos.y * 0.48) * 0.012 + sin(pos.y * 1.25) * 0.006;
  rock += vec3f(strata * 0.80, strata * 0.65, strata * 0.45);

  // Micro surface variation from 3D noise
  let detailUV = fract(vec3f(pos.x * 0.007, pos.z * 0.007, 0.37) / NOISE_WRAP_SCALE);
  let detail = textureSampleLevel(noiseTex, noiseSampler, detailUV, 0.0).r;
  rock *= 0.85 + 0.30 * detail;

  // Steep face darkening (vertical cliffs and shadowed crevices)
  rock = mix(rock, cliffRock, smoothstep(0.38, 0.78, slope));

  // Distant vegetation hint at base (seen as subtle green from far away)
  let vegBand = smoothstep(0.04, 0.18, relH) * (1.0 - smoothstep(0.18, 0.33, relH));
  let vegFlat = 1.0 - smoothstep(0.0, 0.42, slope);
  rock = mix(rock, mix(vec3f(0.14, 0.20, 0.09), vec3f(0.17, 0.15, 0.1), sky.dormancy), vegBand * vegFlat * 0.50);

  // Snow: height threshold + slope gate (no snow on cliffs)
  let snowUV = fract(vec3f(pos.x * 0.010, pos.z * 0.010, 0.13) / NOISE_WRAP_SCALE);
  let snowNoise = textureSampleLevel(noiseTex, noiseSampler, snowUV, 0.0).r;
  // Winter snow reaches ~50 wu further down the range; lying snow reaches the valley floor.
  let snowLine = 110.0 + snowNoise * 60.0 - sky.dormancy * 50.0 - sky.snowCover * 200.0;
  let snowFlat = smoothstep(0.50, 0.78, normal.y);
  let snowFactor = smoothstep(snowLine, snowLine + 28.0, pos.y) * snowFlat;
  rock = mix(rock, vec3f(0.92, 0.95, 1.00), snowFactor);

  return rock;
}

// Lowland meadow: the flats and gentle foothills carry on the field's grass, so
// the field's far edge dissolves into green instead of bare rock and the trees
// have something to stand on. Under the canopy the floor lies in shade.
// Returns albedo (rgb) and coverage (a).
fn meadowCover(pos: vec3f, normal: vec3f) -> vec4f {
  let lowland = 1.0 - smoothstep(40.0, 130.0, pos.y);
  let gentle = smoothstep(0.55, 0.8, normal.y);
  let patchUV = fract(vec3f(pos.x * 0.004, pos.z * 0.004, 0.53) / NOISE_WRAP_SCALE);
  let patchNoise = textureSampleLevel(noiseTex, noiseSampler, patchUV, 0.0).r;
  let canopyShade = 1.0 - 0.65 * forestDensity(pos.xz, pos.y, normal.y) / WOODS_MAX_DENSITY;
  let summerMeadow = mix(vec3f(0.13, 0.24, 0.05), vec3f(0.22, 0.3, 0.07), patchNoise);
  let winterMeadow = mix(vec3f(0.12, 0.15, 0.06), vec3f(0.2, 0.19, 0.1), patchNoise);
  let albedo = mix(summerMeadow, winterMeadow, sky.dormancy) * canopyShade;
  // Under snow the meadow hands over to the bare-surface path, which snows.
  return vec4f(albedo, lowland * gentle * (1.0 - sky.snowCover));
}

// Leaf-clump shading: static 3D noise at a ~2 wu scale tilts crown normals so
// the light breaks up across a tree instead of shading it like a smooth solid.
fn foliageNormal(normal: vec3f, pos: vec3f) -> vec3f {
  let uv = pos * 0.45 / NOISE_WRAP_SCALE;
  let jitter = vec3f(
    textureSampleLevel(noiseTex, noiseSampler, fract(uv), 0.0).r,
    textureSampleLevel(noiseTex, noiseSampler, fract(uv + vec3f(0.37, 0.11, 0.73)), 0.0).r,
    textureSampleLevel(noiseTex, noiseSampler, fract(uv + vec3f(0.61, 0.83, 0.29)), 0.0).r,
  ) - 0.5;
  return normalize(normal + jitter * 1.4);
}

// Foliage lighting
//
// Leaves scatter light rather than reflect it off a surface, so a crown is
// shaded unlike the rock around it:
// - the sun term wraps past the terminator (no hard shadow line across a
//   crown) and, as for the clouds, carries no cosine of the sun's elevation: a
//   crown always has leaves facing the sun, and the dimming toward dusk is air
//   mass, which the sun colour holds;
// - leaves transmit about as much light as they reflect, yellow-shifted, so
//   the far side of a crown is lit through — diffusely from any angle, and
//   strongly when the view runs toward the sun and crosses the thin crown rim.
//   The default camera faces south, into the sun, so this is the term that
//   keeps the groves from standing as black cutouts for most of the day;
// - the sky lights a crown from above and the sunlit meadow from below.
const SHADED_AIR_LIGHT: f32 = 0.5;   // radiance of sunless haze, as a share of the light overhead
const FOLIAGE_WRAP: f32 = 0.4;
const LEAF_TRANSMISSION: vec3f = vec3f(0.85, 1.0, 0.2);
const CROWN_TRANSLUCENCY: f32 = 0.35;

// Share of the direct sun that clears the ranges ringing the field. From down
// here their ridges stand up to ~0.1 high, so a lower sun is behind rock in
// most directions, and the lowland — with the air above it — lies in shadow.
fn sunOverRange(sunDir: vec3f) -> f32 {
  return smoothstep(0.02, 0.12, sunDir.y);
}

// sunReach: 0 where the terrain under the foliage turns away from the sun. Wrap
// and transmission describe light passing through a crown; a hillside is not
// translucent, so without this a slope lit only on its far side glowed.
fn foliageRadiance(albedo: vec3f, normal: vec3f, leafy: f32, sunReach: f32, rd: vec3f, sunDir: vec3f) -> vec3f {
  let toSun = normalize(sunDir);
  let sunStrength = (1.0 - exp(-4.0 * max(sunDir.y, 0.0))) * sunOverRange(sunDir) * sunReach;
  let sunCol = mix(sky.horizonColor * 1.5, vec3f(1.02, 1.0, 0.97), smoothstep(0.0, 0.45, sunDir.y)) * sunStrength;
  let facing = dot(normal, toSun);
  let wrapped = clamp((facing + FOLIAGE_WRAP) / (1.0 + FOLIAGE_WRAP), 0.0, 1.0);
  let towardSun = clamp(dot(rd, toSun), 0.0, 1.0);
  let transmitted = clamp(0.3 - facing, 0.0, 1.0) * mix(CROWN_TRANSLUCENCY, 1.0, towardSun * towardSun) * leafy;
  let up = normal.y * 0.5 + 0.5;
  // Half-desaturated: clouds whiten the real sky's fill light, and a pure
  // zenith blue would turn every shaded crown navy.
  let skyTint = mix(sky.horizonColor, sky.zenithColor, up);
  let skyLight = mix(vec3f(dot(skyTint, vec3f(0.2126, 0.7152, 0.0722))), skyTint, 0.5) * mix(0.15, 0.5, up);
  let meadowBounce = vec3f(0.05, 0.08, 0.03) * (1.0 - up) * sunStrength;
  return albedo * (sunCol * (wrapped + transmitted * LEAF_TRANSMISSION) + skyLight + meadowBounce);
}

fn renderMountains(ro: vec3f, rd: vec3f, sunDir: vec3f) -> vec4f {
  if (rd.y > PANO_Y_MAX) {
    return vec4f(0.0);
  }

  let T_NEAR: f32 = 300.0;          // the nearest groves stand on the flats before the range
  let T_FAR: f32 = 8000.0;
  let STEPS: i32 = i32(sky.mountainSteps);
  // Exponential step distribution — dense near T_NEAR, coarse near T_FAR.
  // stepMult = (T_FAR / T_NEAR) ^ (1 / STEPS) ≈ 1.053 at the default 64 steps.
  // The 8-iteration binary refinement keeps the terrain surface accurate even
  // at coarse step counts; only thin-ridge silhouettes degrade.
  let stepMult = pow(T_FAR / T_NEAR, 1.0 / f32(STEPS));

  // Each coarse step that touches the tree layer (within TREE_MAX_HEIGHT of
  // ground below the treeline) is traced through the forest exactly; terrain
  // crossings are bracketed by the coarse step and binary-refined.
  let forestOn = sky.forestCoverage > 0.0;
  var t: f32 = T_NEAR;
  var prevT: f32 = T_NEAR;
  var prevInLayer = false;
  var tree = FOREST_MISS;
  var hit = false;

  for (var i: i32 = 0; i < STEPS; i++) {
    let pos = ro + rd * t;
    let groundH = mtnHeight(sampleMtn(pos.xz));
    let inLayer = forestOn && t < FOREST_FAR && groundH < TREELINE && pos.y < groundH + TREE_MAX_HEIGHT;
    let groundHit = pos.y < groundH;
    var segmentEnd = t;
    if (groundHit) {
      var lo = prevT;
      var hi = t;
      for (var j: i32 = 0; j < 8; j++) {
        let mid = 0.5 * (lo + hi);
        let midPos = ro + rd * mid;
        if (midPos.y < mtnHeight(sampleMtn(midPos.xz))) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      segmentEnd = 0.5 * (lo + hi);
    }
    if ((inLayer || prevInLayer) && segmentEnd > prevT) {
      tree = traceForest(ro, rd, prevT, segmentEnd);
      if (tree.t < NO_HIT) {
        t = tree.t;
        hit = true;
        break;
      }
    }
    if (groundHit) {
      t = segmentEnd;
      hit = true;
      break;
    }
    prevInLayer = inLayer;
    prevT = t;
    t *= stepMult;
  }

  if (!hit) {
    return vec4f(0.0);
  }

  // Trees and the lowland meadow are foliage; the rest of the range is rock.
  let pos = ro + rd * t;
  let groundNormal = mtnNormal(sampleMtn(pos.xz));
  var normal: vec3f;
  var rockCol = vec3f(0.0);
  var foliage: vec4f;                // albedo (rgb) and its share of the pixel (a)
  var foliageFacing: vec3f;          // the normal the foliage is lit by
  var leafy = 1.0;
  if (tree.t < NO_HIT) {
    normal = foliageNormal(tree.normal, pos);
    // Snow dusts the up-facing crowns; flanks and the shaded interior stay dark.
    let dusted = sky.snowCover * 0.5 * smoothstep(0.3, 0.9, normal.y);
    foliage = vec4f(mix(tree.albedo, vec3f(0.88), dusted), 1.0);
    foliageFacing = normal;
    leafy = tree.leafy;
  } else {
    normal = groundNormal;
    rockCol = mtnMaterial(pos, normal);
    foliage = meadowCover(pos, normal);
    // Grass seen from afar shows the sides of its blades, not the ground plane.
    foliageFacing = normalize(normal - 0.5 * vec3f(rd.x, 0.0, rd.z));
  }

  let sunUp = max(sunDir.y, 0.0);
  let diffuse = max(dot(normal, normalize(sunDir)), 0.0);

  // Hemisphere ambient: sky tint from above, faint ground bounce from below
  let skyAmbient = mix(sky.horizonColor, sky.zenithColor, normal.y * 0.5 + 0.5) * 0.20;
  let groundBounce = vec3f(0.06, 0.07, 0.05) * max(0.0, 0.2 - normal.y);
  let ambient = skyAmbient + groundBounce;

  let rockLit = rockCol * (diffuse * sunUp + ambient);
  let sunReach = smoothstep(-0.05, 0.12, dot(groundNormal, normalize(sunDir)));
  var col = mix(rockLit, foliageRadiance(foliage.rgb, foliageFacing, leafy, sunReach, rd, sunDir), foliage.a);

  // Night: moon lighting
  if (sunDir.y < 0.1) {
    let nightFactor = smoothstep(0.1, -0.2, sunDir.y);
    let moonDir = normalize(vec3f(-sunDir.x, -sunDir.y + 0.10, sunDir.z));
    let moonDiffuse = max(dot(normal, moonDir), 0.0);
    col += rockCol * moonDiffuse * 0.15 * nightFactor;
    col = mix(col, col * vec3f(0.50, 0.60, 1.0), nightFactor * 0.5);
  }

  // Aerial perspective, denser in the low air: forests and foothills fade to
  // the horizon blue over a few kilometres while the peaks keep their contrast.
  // Half of the way to the panorama's start is left out of the low-air share
  // (the fog pass already hazes the air on this side of it): the nearest
  // groves keep their greens, yet are hazed enough to sit in the same air as
  // the rows behind them instead of standing pasted in front.
  let lowAirDensity = 0.0006 * exp(-max(pos.y, 0.0) / 80.0);
  let haze = exp(-t * 0.00045 - max(t - 0.5 * T_NEAR, 0.0) * lowAirDensity);
  // The haze takes the horizon's colour, but never the glow around the sun: a
  // range with the sun behind it shows its shaded side through air its own
  // ridges shadow, so the lookup turns away from the sun's azimuth and the
  // range stays a silhouette against the glow instead of joining it.
  // And it glows at all only while the sun reaches the air in front of the
  // range. Once the sun is under the ridges that air holds just the dim light
  // of the sky overhead; tinted with the horizon colour regardless, the range
  // stood brighter than the sky at dusk.
  let viewXZ = normalize(rd.xz);
  let sunXZ = normalize(sunDir.xz + vec2f(1e-5, 0.0));
  let awayXZ = normalize(viewXZ - sunXZ * max(dot(viewXZ, sunXZ), 0.0) * 1.5 + vec2f(0.0, 1e-5));
  let hazeDir = normalize(vec3f(awayXZ.x, 0.08, awayXZ.y));
  // Mostly grey: sunless haze is lit by the whole overcast-or-clear dome, and
  // the keyframe zenith alone would paint the range a saturated navy.
  let overheadLuma = dot(sky.zenithColor, vec3f(0.2126, 0.7152, 0.0722));
  let shadedAir = mix(vec3f(overheadLuma), sky.zenithColor, 0.35) * SHADED_AIR_LIGHT;
  col = mix(mix(shadedAir, atmosphere(hazeDir), sunOverRange(sunDir)), col, haze);

  return vec4f(col * vec3f(0.9, 0.9, 1.0), 1.0);
}
