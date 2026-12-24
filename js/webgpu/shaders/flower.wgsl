// Flowers
// #######
//
// Instanced meadow plants drawn as cards. Clover and dandelion seed puffs are
// crossed billboards painted procedurally; dandelion blooms and grass seed heads
// are camera-facing cards cut from the scanned atlas (plants.webp). Near the
// camera, blooms are meshes instead (plant-mesh.wgsl). Everything resolves with an
// alpha-tested dither, matching the grass pipeline, and outputs to the G-buffer
// as foliage so it shares the grass lighting/translucency path.

#include "gbuffer.inc.wgsl"

#include "flower.inc.wgsl"

const CLOVER = 0.0;
const BLOOM = 1.0;
const PUFF = 2.0;
const SEED_HEAD = 3.0;

// Width over height of the two dandelion impostors (see build-plant-assets.mjs).
const DANDELION_ASPECT = vec2f(1.36, 1.81);
const SEED_HEAD_ASPECT = 0.5;
// Keeps bilinear taps and mips inside a card's atlas cell.
const CELL_INSET = 0.012;

struct VertexInput {
  @location(0) position: vec3f,
  @location(1) uv: vec2f,
  @location(2) cardNormal: vec2f,
  // Instance: iPos = (worldX, groundY, worldZ), iData = (rotationRad, scale, kind, seed)
  @location(3) iPos: vec3f,
  @location(4) iData: vec4f,
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) worldPos: vec3f,
  @location(2) normal: vec3f,
  @location(3) @interpolate(flat) kind: f32,
  @location(4) @interpolate(flat) seed: f32,
  @location(5) atlasUV: vec2f,
}

// Atlas layout: four seed heads in the top half, two dandelions in the bottom half.
fn atlasUVFor(kind: f32, seed: f32, cardUV: vec2f) -> vec2f {
  let isSeedHead = kind == SEED_HEAD;
  let columns = select(2.0, 4.0, isSeedHead);
  let column = floor(seed * columns);
  // Mirroring half of the plants doubles the apparent number of variants.
  let mirrored = fract(seed * 41.3) > 0.5;
  let u = clamp(select(cardUV.x, 1.0 - cardUV.x, mirrored), CELL_INSET, 1.0 - CELL_INSET);
  let v = clamp(1.0 - cardUV.y, CELL_INSET, 1.0 - CELL_INSET);
  return vec2f((column + u) / columns, (v + select(1.0, 0.0, isSeedHead)) * 0.5);
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  let rotationRad = input.iData.x;
  let scale = input.iData.y;
  let kind = input.iData.z;
  let seed = input.iData.w;

  // Clover sits low and spreads wide; dandelions stand tall and narrow.
  let isClover = kind == CLOVER;
  let isPhoto = kind == BLOOM || kind == SEED_HEAD;
  let widthMul = select(1.0, 1.7, isClover);
  let heightMul = select(1.0, 0.6, isClover);

  // Out of season, dandelion blooms and puffs are gone: collapse them to a
  // point (degenerate triangles cost nothing to raster). Clover stays green, and
  // seed heads stand through the winter as dry stalks that poke out of the snow.
  var presence = unburied();
  if (kind == SEED_HEAD) {
    presence = select(0.0, 1.0, fract(seed * 13.7) < flower.seedHeads);
  } else if (!isClover) {
    presence *= inBloom(seed);
  }

  // Flowers grow with the surrounding grass so they keep pace and aren't buried
  // when it's tall: height tracks grassHeightFactor linearly (like the blades),
  // footprint widens more gently so the silhouettes stay in proportion.
  let hf = flower.heightFactor;
  let vScale = scale * hf * presence;
  let hScale = scale * mix(1.0, hf, 0.5) * presence;

  // Photographed plants face the camera with a single card (crossing two would
  // show the same plant twice); the painted ones are crossed at a random yaw.
  let isSpareCard = isPhoto && input.cardNormal.x > 0.5;
  let toCamera = normalize(frame.cameraPosition.xz - input.iPos.xz);
  let axis = select(vec2f(cos(rotationRad), sin(rotationRad)), vec2f(toCamera.y, -toCamera.x), isPhoto);

  var local = vec3f(input.position.x * widthMul * hScale, input.position.y * heightMul * vScale, input.position.z * widthMul * hScale);
  if (isPhoto) {
    let aspect = select(select(DANDELION_ASPECT.x, DANDELION_ASPECT.y, seed >= 0.5), SEED_HEAD_ASPECT, kind == SEED_HEAD);
    local = vec3f(input.position.x * aspect * vScale, input.position.y * vScale, 0.0) * select(1.0, 0.0, isSpareCard);
  }

  let planar = axis * local.x + vec2f(-axis.y, axis.x) * local.z;
  let sway = windSway(input.iPos.xz, input.position.y, vScale);
  let worldPos = input.iPos + vec3f(planar.x + sway.x, local.y, planar.y + sway.y);

  // Card normal rotated into world, biased toward the sky so petals catch the
  // skylight the way real flat blooms do.
  let nPlanar = axis * input.cardNormal.x + vec2f(-axis.y, axis.x) * input.cardNormal.y;
  let normal = normalize(mix(normalize(vec3f(nPlanar.x, 0.0, nPlanar.y)), vec3f(0.0, 1.0, 0.0), 0.55));

  return VertexOutput(
    frame.projectionMatrix * frame.viewMatrix * vec4f(worldPos, 1.0),
    input.uv,
    worldPos,
    normal,
    kind,
    seed,
    atlasUVFor(kind, seed, input.uv),
  );
}

struct FragmentInput {
  @builtin(position) fragCoord: vec4f,
  @location(0) uv: vec2f,
  @location(1) worldPos: vec3f,
  @location(2) normal: vec3f,
  @location(3) @interpolate(flat) kind: f32,
  @location(4) @interpolate(flat) seed: f32,
  @location(5) atlasUV: vec2f,
}

fn h11(x: f32) -> f32 {
  return fract(sin(x * 127.1) * 43758.5453);
}

fn vnoise1(x: f32) -> f32 {
  let i = floor(x);
  let f = fract(x);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(h11(i), h11(i + 1.0), u);
}

// Soft-edged coverage of a disc — 1 inside, ramping to 0 across `soft`.
fn disc(uv: vec2f, c: vec2f, r: f32, soft: f32) -> f32 {
  return 1.0 - smoothstep(r - soft, r, distance(uv, c));
}

// Clover: a low clump of three rounded leaflets with the pale watermark chevron,
// on short stalks, occasionally topped by a white pom-pom flower head.
fn clover(uv: vec2f, seed: f32, sway: f32) -> vec4f {
  var cover = 0.0;
  var col = vec3f(0.22, 0.44, 0.17); // rich, slightly blue-leaning clover green

  // Short stalk feeding the cluster.
  let stalkX = 0.5 + (seed - 0.5) * 0.06;
  let stalk = step(abs(uv.x - stalkX), 0.028) * (1.0 - smoothstep(0.32, 0.5, uv.y)) * step(0.04, uv.y);
  cover = max(cover, stalk);

  let center = vec2f(0.5, 0.62);
  let rot = seed * 6.2831;
  var wm = 0.0;
  for (var i = 0; i < 3; i++) {
    let a = rot + f32(i) * 2.0944;
    let dir = vec2f(cos(a), sin(a));
    let lc = center + dir * 0.15;
    let d = distance(uv, lc);
    let lobe = 1.0 - smoothstep(0.15, 0.175, d);
    // Heart notch: bite a small circle out of the outer tip of each leaflet.
    let notch = disc(uv, lc + dir * 0.16, 0.07, 0.02);
    cover = max(cover, lobe * (1.0 - notch));
    // Pale watermark arc near the leaflet base (toward the cluster centre).
    wm = max(wm, disc(uv, lc - dir * 0.06, 0.09, 0.03) * (1.0 - disc(uv, lc - dir * 0.06, 0.05, 0.02)));
  }
  col = mix(col, vec3f(0.46, 0.60, 0.34), wm * 0.8);
  // Per-leaflet shading gradient so the clump reads round, not flat.
  col *= 0.82 + 0.18 * (1.0 - smoothstep(0.0, 0.28, distance(uv, center)));

  // Occasional white clover flower.
  if (seed > 0.66) {
    let fc = vec2f(stalkX, 0.84);
    let head = disc(uv, fc, 0.15, 0.03);
    // Fluffy florets: nibble the rim with radial noise so it isn't a clean ball.
    let ang = atan2(uv.y - fc.y, uv.x - fc.x);
    let rim = vnoise1(ang * 5.0 + seed * 20.0) * 0.05;
    let headCover = 1.0 - smoothstep(0.12 - rim, 0.15 - rim, distance(uv, fc));
    if (headCover > 0.0) {
      cover = max(cover, headCover);
      let pink = smoothstep(0.6, 1.0, (uv.y - fc.y) / -0.15 + 0.5);
      col = mix(vec3f(0.95, 0.95, 0.93), vec3f(0.95, 0.78, 0.82), pink * 0.5) * (0.85 + 0.15 * head);
    }
  }

  return vec4f(col, cover);
}

// A plant cut from the scan. Seed heads bleach from green to straw, some sooner
// than others and all of them by winter.
fn photographed(texel: vec4f, kind: f32, seed: f32) -> vec4f {
  if (kind == BLOOM) {
    return vec4f(dandelionColor(texel.rgb), texel.a);
  }
  let straw = vec3f(0.60, 0.52, 0.34) * (0.18 + dot(texel.rgb, vec3f(0.2126, 0.7152, 0.0722)));
  let dryness = mix(0.35 * fract(seed * 5.3), 0.85, flower.dormancy);
  return vec4f(mix(texel.rgb, straw, dryness), texel.a);
}

// Dandelion seed puff: a stem topped by a soft spherical "clock" of white pappi.
// The rim is feathered with noise so the silhouette reads fluffy, not solid.
fn puff(uv: vec2f, seed: f32) -> vec4f {
  var cover = 0.0;
  let stemX = 0.5 + (seed - 0.5) * 0.05;
  let headC = vec2f(stemX, 0.8);
  let headR = 0.22;

  let stem = step(abs(uv.x - stemX), 0.02) * (1.0 - smoothstep(headC.y - 0.06, headC.y, uv.y)) * step(0.02, uv.y);
  cover = max(cover, stem);

  let d = uv - headC;
  let ang = atan2(d.y, d.x);
  let r = length(d);
  // Feathered edge: density fades out over the rim, dithered by radial noise.
  let feather = vnoise1(ang * 9.0 + seed * 30.0) * 0.05 + vnoise1(ang * 23.0) * 0.02;
  let density = 1.0 - smoothstep(headR * 0.55, headR + feather, r);
  // Thin the interior slightly so it looks airy rather than a painted disc.
  let airy = 0.55 + 0.45 * vnoise1(ang * 40.0 + r * 60.0);
  let head = density * airy;
  cover = max(cover, head);

  // Faint radial filaments catching light, brown seed core at the base.
  let filament = 0.85 + 0.15 * abs(sin(ang * 30.0));
  var col = vec3f(0.9, 0.91, 0.9) * filament;
  col = mix(col, vec3f(0.42, 0.34, 0.22), disc(uv, headC + vec2f(0.0, -0.02), 0.03, 0.02));
  let stemCol = vec3f(0.30, 0.46, 0.20);
  col = select(stemCol, col, head > stem);

  return vec4f(col, cover);
}

@fragment
fn fragmentMain(input: FragmentInput) -> GBufferOutput {
  // Sampled before any branch: textureSample needs uniform control flow.
  let texel = textureSample(plantTex, plantSampler, input.atlasUV);

  var res: vec4f;
  var minCover = flower.alphaThreshold;
  if (input.kind == CLOVER) {
    res = clover(input.uv, input.seed, flower.sway);
  } else if (input.kind == PUFF) {
    res = puff(input.uv, input.seed);
  } else {
    res = photographed(texel, input.kind, input.seed);
    minCover = 0.3;
  }

  // Alpha-tested silhouette, ordered dither like the grass pass.
  if (res.a < max(minCover, bayerDither(input.fragCoord))) {
    discard;
  }

  // Foliage shares the grass material, and so its lighting/translucency path.
  return encodeGBuffer(res.rgb, MAT_GRASS, input.normal, vec2f(input.uv.y, 0.0), input.fragCoord.z);
}
