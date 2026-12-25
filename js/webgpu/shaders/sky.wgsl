// Sky
// ###
//
// Preetham atmosphere, volumetric clouds, stars, moon, mountains, chemtrails.
//
// NOTE: There is a CPU version of renderClouds and cloudDensity in gpu-bake.js.
//       You MUST always keep it in sync when updating sky.wgsl.
//       The authority is always sky.wgsl.
#include "sky-common.inc.wgsl"

@group(1) @binding(5) var mountainPanoTex: texture_2d<f32>;
@group(1) @binding(6) var mountainPanoSampler: sampler;

const TIME_SCALE: f32 = 0.0001;
const MOON_RADIUS: f32 = 0.03162;
const CLOUD_OVERSHOOT: f32 = 0.2; // clouds spill this fraction of slab height past the base/top planes so the boundary isn't a flat wall
// Output ceiling for the HDR scene buffer. AgX in postprocess maps up to EV +4
// (2^4.026 ≈ 16.3), so 16 lets the ~14× sun disc reach the tonemapper as intended
// while still guarding against runaway values. Must stay ≥ the sun disc drive.
const HDR_CEIL: f32 = 16.0;

struct SkyVertexOutput {
  @builtin(position) position: vec4f,
  @location(0) texCoord: vec2f,
  @location(1) rayDir: vec3f,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> SkyVertexOutput {
  let uv = vec2f(f32((vertexIndex << 1u) & 2u), f32(vertexIndex & 2u));
  let pos = uv * 2.0 - 1.0;
  let viewDir = vec4f((frame.invProjectionMatrix * vec4f(pos, 0.0, 1.0)).xy, -1.0, 0.0);
  return SkyVertexOutput(
    vec4f(pos, 0.9999, 1.0),
    vec2f(uv.x, 1.0 - uv.y),
    (frame.invViewMatrix * viewDir).xyz,
  );
}

// Fireworks
@group(1) @binding(7) var<uniform> burst: BurstLights;
#include "burst-lights.inc.wgsl"
const BURST_CLOUD_CEILING = 1.0; // luminance a burst-lit cloud approaches but never reaches

// The panorama holds the mountains' moonlit colour, not their albedo or depth,
// so a burst lights them as one distant slope of a typical reflectance.
const MOUNTAIN_DISTANCE_WU: f32 = 320.0;
const MOUNTAIN_ALBEDO: f32 = 0.14;

fn burstLitMountains(dir: vec3f, mountainColor: vec3f) -> vec3f {
  if (burst.count == 0u) {
    return mountainColor;
  }
  let slope = frame.cameraPosition + dir * MOUNTAIN_DISTANCE_WU;
  let relief = clamp(dot(mountainColor, vec3f(0.33)) * 12.0, 0.4, 1.6);
  return mountainColor + burstFluence(slope) * (MOUNTAIN_ALBEDO * relief)
                       + burstHaze(frame.cameraPosition, dir, MOUNTAIN_DISTANCE_WU);
}

// Cloud volume

// Mesoscale weather field, returned in [0, 1] with mean 0.5.
//
// Real cloud fields are not statistically stationary: convection organises them
// into clumps kilometres across with open lanes between, and a single global
// coverage threshold applied to a stationary fbm cannot express that — it gives
// the same puff size and the same spacing everywhere. This is the analytic
// stand-in for the painted weather map of Schneider, "Real-Time Volumetric
// Cloudscapes of Horizon: Zero Dawn" (SIGGRAPH 2015): one low-frequency field
// that pushes coverage and cloud depth up inside a cell and down between cells.
//
// Sampled in the same wind-advected space as the base shape so clumps travel
// *with* the clouds rather than the clouds drifting through a static pattern.
// The mean of 0.5 keeps the modulation mean-preserving, so the keyframed
// cloudCoverage still sets average sky cover.
fn weatherField(qXZ: vec2f) -> f32 {
  let cellsPerQ = 45.0 / sky.cloudClumpScale;
  let boil = frame.time * 0.1;
  var p = vec3f(qXZ.x + boil, 21.7, qXZ.y + boil * 1.1) * cellsPerQ;
  var f: f32 = 0.0;
  var amp: f32 = 0.5;
  for (var i: i32 = 0; i < 3; i++) {
    f += textureSampleLevel(noiseTex, noiseSampler, p / NOISE_WRAP_SCALE, 0.0).r * amp;
    p = p * 2.03 + vec3f(3.3, 7.1, 1.9);
    amp *= 0.5;
  }
  // An fbm sum is a narrow near-Gaussian about its mean; widen it so the field
  // saturates into solidly covered cells and genuinely open lanes.
  return smoothstep(0.30, 0.70, f * (1.0 / 0.875));
}

// Bounded multiplicative cascade (Cahalan et al., "The albedo of fractal
// stratocumulus clouds", J. Atmos. Sci. 51, 1994 — the standard model for cloud
// liquid water). Water content is not a *sum* of scales: each scale modulates
// the one above it, so real fields are intermittent — mostly thin, occasionally
// very dense. An additive fbm is near-Gaussian by the central limit theorem
// (measured skew −0.01 against this cascade's +0.56), which is why every puff
// came out the same weight. Same octaves and lacunarity as fbm5, multiplied
// rather than summed, then mapped affinely onto fbm5's mean and spread so the
// keyframed cloudCoverage threshold still means what it did. The per-octave
// weight decays steeply — the "bounded" in bounded cascade — because carrying
// full intermittency down to the finest octave shatters the long horizon rays
// into speckle rather than cloud.
const FBM5_MEAN: f32 = 0.4682;
const CASCADE_MEAN: f32 = 0.9976;
const CASCADE_GAIN: f32 = 0.2695;

const CASCADE_FIRST_WEIGHT: f32 = 0.85;
// Π(1 + 0.85 · 0.6^i) over the four octaves, rounded up: the largest product
// the cascade can reach.
const CASCADE_MAX_PRODUCT: f32 = 4.3182;

// Cascade product the value must beat to exceed `threshold`.
fn cascadeProductFor(threshold: f32) -> f32 {
  return CASCADE_MEAN + (threshold - FBM5_MEAN) / CASCADE_GAIN;
}

// First cascade factor; cloudDensity() fetches it early for its cheapest rejection.
fn cascadeFirstOctave(p: vec3f) -> f32 {
  return 1.0 + CASCADE_FIRST_WEIGHT * (2.0 * noise3(p) - 1.0);
}

// The cascade value continued from its first factor `f0`, or `threshold` itself
// as soon as the value provably cannot exceed it. Every factor is positive and
// at most 1 + weight, so after each octave f · Π(remaining maxima) bounds the
// final product — a branch-and-bound exit.
fn cascadeFbmAbove(p_in: vec3f, f0: f32, threshold: f32) -> f32 {
  let fNeeded = cascadeProductFor(threshold);
  var f = f0;
  var weight = CASCADE_FIRST_WEIGHT;
  var headroom = CASCADE_MAX_PRODUCT / (1.0 + weight);
  var p = p_in;
  for (var i: i32 = 1; i < 4; i++) {
    if (f * headroom <= fNeeded) {
      return threshold;
    }
    p = p * 2.02 + vec3f(5.1, 1.3, 3.7);
    weight *= 0.6;
    f *= 1.0 + weight * (2.0 * noise3(p) - 1.0);
    headroom /= 1.0 + weight;
  }
  return FBM5_MEAN + (f - CASCADE_MEAN) * CASCADE_GAIN;
}

fn cloudDensity(p: vec3f) -> f32 {
  var q = p * (1.0 / 45.0);
  let windDrift = frame.windDirection * (frame.windStrength * frame.time * TIME_SCALE * 8.0);
  q += vec3f(windDrift.x, 0.0, windDrift.y);

  // Cheapest rejection first, one fetch instead of the slab wobble and weather
  // field's seven: no column's threshold is below the densest weather cell's
  // coverage with no base lift, and the first octave bounds the cascade.
  let f0 = cascadeFirstOctave(q);
  let lowestThreshold = clamp(sky.cloudCoverage - 0.5 * sky.cloudClumping, 0.02, 0.98);
  if (f0 * CASCADE_MAX_PRODUCT / (1.0 + CASCADE_FIRST_WEIGHT) <= cascadeProductFor(lowestThreshold)) {
    return 0.0;
  }

  // Wobble the slab's base/top per column with slow, low-frequency noise so cloud
  // bottoms undulate past the nominal cloudBase plane instead of shearing flat.
  let margin = (sky.cloudTop - sky.cloudBase) * CLOUD_OVERSHOOT;
  let wobble = (fbm5(p * (1.0 / 260.0) + vec3f(8.3, 0.0, 2.1)) - 0.47) * margin;
  let slabBase = sky.cloudBase + wobble;
  let slabTop = sky.cloudTop + wobble;

  if (p.y < slabBase || p.y > slabTop) {
    return 0.0;
  }

  // Coverage is a *clear* threshold, so a well-covered cell lowers it. Cells also
  // build deeper: convection towers where it is strong and flattens to wisps
  // between, which is what varies cloud size rather than just cloud count.
  let weather = weatherField(q.xz);
  let coverage = clamp(sky.cloudCoverage - (weather - 0.5) * sky.cloudClumping, 0.02, 0.98);
  let ceiling = mix(0.70, 1.0, weather);

  let relH = (p.y - slabBase) / (slabTop - slabBase);
  let vEnv = smoothstep(0.0, 0.15 * ceiling, relH) * (1.0 - smoothstep(ceiling * 0.40, ceiling, relH));

  // Height-dependent coverage (Schneider 2015): with one threshold at every
  // height, every cloud reaches the same floor and the underside shears flat.
  // Raising it toward the base lets only dense cores hang down, so the underside
  // follows the 3D noise contours. Lanes between weather cells lift the most.
  let baseLift = (1.0 - smoothstep(0.0, 0.4, relH)) * sky.cloudBaseLift * (1.5 - weather);
  let threshold = coverage + baseLift;
  if (vEnv <= 0.0) {
    return 0.0;
  }

  // Erosion only subtracts (the detail fbms are non-negative), so a base at or
  // below the threshold is empty however it erodes: skip both detail stacks.
  let base = cascadeFbmAbove(q, f0, threshold);
  if (base <= threshold) {
    return 0.0;
  }

  let detail = fbm5(q * 3.0 + vec3f(0.5, 1.7, 3.1));
  let detail2 = fbmDetail(q * 6.5 + vec3f(2.3, 0.8, 4.1)) * 0.5;
  let erode = (detail * 0.7 + detail2 * 0.3) * 0.25
            * (1.0 - smoothstep(threshold, threshold + 0.15, base));
  let shaped = base - erode;

  let density = smoothstep(threshold, threshold + 0.08, shaped) * vEnv;
  return density;
}

fn henyeyGreenstein(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5));
}

fn shadowOD(pos: vec3f, sunDir: vec3f) -> f32 {
  let SH_DIST: f32 = 24.0;
  let stepSize = SH_DIST / f32(sky.cloudShadowSteps);
  var od: f32 = 0.0;
  for (var i: i32 = 0; i < i32(sky.cloudShadowSteps); i++) {
    let sp = pos + sunDir * (f32(i) + 0.5) * stepSize;
    od += cloudDensity(sp) * stepSize;
  }
  return od;
}

fn skyRand(co: vec2f) -> f32 {
  return fract(sin(dot(co, vec2f(12.9898, 78.2333))) * 43758.5453);
}

fn renderClouds(rayOrigin: vec3f, rayDir: vec3f, sunDir: vec3f, sunY: f32, noiseUV: vec2f) -> vec4f {
  let rd = normalize(rayDir);
  if (rd.y <= 0.0) {
    return vec4f(0.0);
  }

  let slabMargin = (sky.cloudTop - sky.cloudBase) * CLOUD_OVERSHOOT;
  let tBot = (sky.cloudBase - slabMargin - rayOrigin.y) / rd.y;
  let tTop = (sky.cloudTop + slabMargin - rayOrigin.y) / rd.y;
  if (tBot < 0.0 && tTop < 0.0) {
    return vec4f(0.0);
  }
  let tMin_raw = max(min(tBot, tTop), 0.0);
  let tMax = max(tBot, tTop);
  let stepSize = (tMax - tMin_raw) / f32(sky.cloudSteps);

  let jitter = skyRand(noiseUV + fract(frame.time * 17.37));
  let tMin = tMin_raw + jitter * stepSize;

  let warmth = smoothstep(0.0, 0.45, sunY);
  let sunCol = mix(sky.horizonColor * 1.5, vec3f(1.02, 1.00, 0.97), warmth);

  // Dual-lobe Henyey–Greenstein (Wrenninge / Schneider): a strong forward lobe
  // gives the sunward silver lining, a weak back lobe keeps anti-solar cloud
  // faces softly filled instead of flat.
  let cosTheta = dot(rd, normalize(sunDir));
  let hgBoost = mix(henyeyGreenstein(cosTheta, -0.2), henyeyGreenstein(cosTheta, 0.5), 0.7) * 4.0 * PI;

  let moonBlend = smoothstep(0.0, -0.2, sunY);
  let moonDir = normalize(vec3f(-sunDir.x, -sunDir.y + 0.1, sunDir.z));
  let lightDir = normalize(mix(sunDir, moonDir, moonBlend));
  let lightY = mix(sunY, moonDir.y, moonBlend) - 0.2;
  let lightCol = mix(sunCol, vec3f(0.72, 0.78, 1.0) * 0.12, moonBlend);
  // A cloud is lit by the sun's full irradiance at any elevation (unlike a ground
  // plane, there is no cosine term); the dimming toward the horizon is air mass,
  // which sunCol already carries. Saturating ramp, so midday tops reach ~1.
  let litScale = select(0.4 * sin(clamp(-lightY / 0.15, 0.0, 1.0) * PI), 1.0 - exp(-4.0 * lightY), lightY >= 0.0);
  // Powder darkening is a back-lit-edge effect; looking into the sun, forward
  // scattering makes those same edges the silver lining, so fade it out there.
  let powderWeight = 1.0 - smoothstep(-0.2, 0.7, cosTheta);

  let slopeFactor = clamp(abs(lightDir.y) * 10.0, 0.0, 1.0);
  let signLY = select(1.0, -1.0, lightDir.y + 0.001 < 0.0);
  let shadowDir = normalize(mix(vec3f(0.0, signLY, 0.0), lightDir, slopeFactor));

  var radiance = vec3f(0.0);
  var transmittance: f32 = 1.0;

  for (var i: i32 = 0; i < i32(sky.cloudSteps); i++) {
    let t = tMin + (f32(i) + 0.5) * stepSize;
    let pos = rayOrigin + rd * t;
    let rho = cloudDensity(pos);
    if (rho < 0.001) {
      continue;
    }

    let od = shadowOD(pos, shadowDir);
    // Single-scatter Beer alone turns interiors grey; multiply-scattered light
    // penetrates far deeper. Max of the Beer term and a weaker, slower-decaying
    // one (Schneider, "Nubis: Authoring Real-Time Volumetric Cloudscapes",
    // SIGGRAPH 2017).
    let shadowAtt = max(exp(-od * sky.cloudSigmaE), 0.4 * exp(-0.25 * od * sky.cloudSigmaE));
    // Beer–powder (Schneider, "Real-Time Volumetric Cloudscapes of Horizon:
    // Zero Dawn"): light in optically thin regions has not yet in-scattered, so
    // lit cloud edges darken into the cauliflower look. Floored at 0.4 so thin
    // wisps dim rather than go black.
    let powder = mix(1.0, mix(0.4, 1.0, 1.0 - exp(-2.0 * od * sky.cloudSigmaE)), powderWeight);

    let relH = clamp((pos.y - sky.cloudBase) / (sky.cloudTop - sky.cloudBase), 0.0, 1.0);
    let topSoften = 1.0 - 0.22 * pow(relH * shadowAtt, 2.5);

    let Ldirect = lightCol * litScale
                * shadowAtt * powder
                * (0.72 + 0.28 * hgBoost) * 1.05
                * topSoften;

    // Light bounced around inside the cloud loses most of the sky's tint, so
    // half-desaturate it.
    let skyFill = sky.zenithColor * (0.12 + 0.28 * relH)
                + sky.horizonColor * (0.15 + 0.18 * (1.0 - relH));
    let Lambient = mix(vec3f(dot(skyFill, vec3f(0.2126, 0.7152, 0.0722))), skyFill, 0.5);

    // Bursts light the deck from below, so its undersides catch most of it.
    // A cloud among the shells would bleach and hide them: roll it off, hue intact.
    let burstRaw = burstFluence(pos) * (BURST_ISOTROPIC_PHASE * (1.0 - 0.6 * relH));
    let Lburst = burstRaw / (1.0 + dot(burstRaw, vec3f(0.2126, 0.7152, 0.0722)) / BURST_CLOUD_CEILING);

    let Lsample = Ldirect + Lambient + Lburst;
    let extinction = rho * sky.cloudSigmaE * stepSize;
    let stepTrans = exp(-extinction);
    let contrib = transmittance * (1.0 - stepTrans);

    radiance += contrib * Lsample;
    transmittance *= stepTrans;

    if (transmittance < 0.01) {
      break;
    }
  }

  // Radiance is premultiplied (each step is weighted by its own opacity), so the
  // caller composites with `sky * (1 - a) + rgb`, not `mix`.
  let horizFade = smoothstep(0.01, 0.1, rd.y);
  return vec4f(radiance, 1.0 - transmittance) * horizFade;
}

// Stars / moon

fn hash2(p_in: vec2f) -> f32 {
  var p = fract(p_in * vec2f(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}

fn stars(dir: vec3f) -> f32 {
  let d = normalize(dir);
  if (d.y < 0.0) {
    return 0.0;
  }
  let ad = abs(d);
  var uv: vec2f;
  var faceKey: f32;
  if (ad.x >= ad.y && ad.x >= ad.z) {
    uv = d.yz / ad.x;
    if (d.x > 0.0) { faceKey = 37.1; } else { faceKey = 73.4; }
  } else if (ad.y >= ad.z) {
    uv = d.xz / ad.y;
    faceKey = 113.7;
  } else {
    uv = d.xy / ad.z;
    if (d.z > 0.0) { faceKey = 157.2; } else { faceKey = 211.9; }
  }
  let CELL: f32 = 0.004;
  let cell = floor(uv / CELL);
  let fr = fract(uv / CELL) - 0.5;
  let h = hash2(cell + faceKey);
  if (h < 0.997) {
    return 0.0;
  }
  let magUV = fract((d * 0.28 + vec3f(5.7, 2.1, 8.3)) / NOISE_WRAP_SCALE);
  let mag = textureSampleLevel(noiseTex, noiseSampler, magUV, 0.0).r;
  let spot = smoothstep(0.35, 0.05, length(fr));
  // Magnitude falloff: the hash margin above the gate doubles as a star
  // magnitude, power-shaped so most stars sit dim and a rare few blaze —
  // instead of every star popping in at identical full brightness.
  let magnitude = mix(0.18, 1.0, pow((h - 0.997) / 0.003, 1.5));
  return spot * magnitude * (0.5 + 0.5 * mag) * (0.9 + 0.1 * sin(frame.time * TIME_SCALE * 8.0 + h * 100.0));
}

// Moon

fn moonValueNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let a = hash2(i);
  let b = hash2(i + vec2f(1.0, 0.0));
  let c = hash2(i + vec2f(0.0, 1.0));
  let d = hash2(i + vec2f(1.0, 1.0));
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn moonRender(dir: vec3f, moonDir: vec3f) -> vec4f {
  let mDir = normalize(moonDir);
  let dotD = dot(normalize(dir), mDir);

  let illumination = (1.0 - cos(2.0 * PI * sky.moonPhase)) / 2.0;

  let discAlpha_raw = smoothstep(0.9991, 0.9995, dotD);
  let coronaAlpha = smoothstep(0.986, 0.999, dotD) * 0.25 * illumination;
  if (discAlpha_raw + coronaAlpha <= 0.0) {
    return vec4f(0.0);
  }

  let worldUp = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(mDir.y) >= 0.99);
  let mRight = normalize(cross(mDir, worldUp));
  let mUpOrtho = cross(mDir, mRight);

  let perp = normalize(dir) - dotD * mDir;
  let mu = dot(perp, mRight) / MOON_RADIUS;
  let mv = dot(perp, mUpOrtho) / MOON_RADIUS;
  let muv = vec2f(mu, mv);

  let termCoef = cos(2.0 * PI * sky.moonPhase);
  let sinAlpha = sqrt(max(0.0, 1.0 - termCoef * termCoef));
  let sunLocal = vec3f(sinAlpha, 0.0, -termCoef);

  let sphereNorm = vec3f(muv.x, muv.y, sqrt(max(0.0, 1.0 - dot(muv, muv))));
  let diffuse = max(0.0, dot(sphereNorm, sunLocal));

  let warp = vec2f(
    moonValueNoise(muv * 2.0 + vec2f(7.31, 3.17)),
    moonValueNoise(muv * 2.0 + vec2f(1.93, 8.42))
  ) * 0.35;
  let wuv = muv + warp;

  let n1 = moonValueNoise(wuv * 1.3 + vec2f(4.73, 1.21));
  let n2 = moonValueNoise(wuv * 2.8 + vec2f(8.14, 5.62));
  let n3 = moonValueNoise(wuv * 5.5 + vec2f(2.91, 7.43));
  let n4 = moonValueNoise(muv * 9.0 + vec2f(5.29, 1.87));
  let n5 = moonValueNoise(muv * 16.0 + vec2f(2.47, 6.13));
  let maria = 0.36 * n1 + 0.27 * n2 + 0.19 * n3 + 0.11 * n4 + 0.07 * n5;

  let deepMare = smoothstep(0.35, 0.52, maria);
  let midMare = smoothstep(0.28, 0.48, maria) * 0.6;
  let lightMare = smoothstep(0.20, 0.42, maria) * 0.3;
  let mariaMask = clamp(deepMare + midMare + lightMare, 0.0, 1.0);

  let highlands = vec3f(0.84, 0.82, 0.78);
  let mariaWarm = vec3f(0.52, 0.51, 0.48);
  let mariaCool = vec3f(0.48, 0.50, 0.53);
  let coolMix = moonValueNoise(muv * 1.6 + vec2f(9.12, 4.56));
  let mariaColor = mix(mariaWarm, mariaCool, coolMix);
  var surf = mix(highlands, mariaColor, mariaMask * 0.58);

  let craterN = moonValueNoise(muv * 11.0 + vec2f(3.71, 7.29));
  let craterN2 = moonValueNoise(muv * 18.0 + vec2f(6.45, 2.18));
  surf += smoothstep(0.85, 0.95, craterN) * 0.12
        + smoothstep(0.88, 0.96, craterN2) * 0.08;

  surf *= 0.95 + 0.05 * n4 + 0.02 * n5;

  let r2 = clamp(dot(muv, muv), 0.0, 1.0);
  surf *= (1.0 - 0.25 * r2);

  surf *= mix(0.06, 1.0, diffuse);
  surf *= vec3f(0.90, 0.92, 1.02);

  let discAlpha = discAlpha_raw * mix(0.15, 1.0, diffuse);

  let moonCol = surf * discAlpha
              + vec3f(0.78, 0.82, 1.0) * coronaAlpha * (1.0 - discAlpha);
  return vec4f(moonCol, max(discAlpha, coronaAlpha));
}

// Mountains — sampled from the panorama that mountain-pano-bake.wgsl
// re-renders only when sun, camera, or atmosphere move. One bilinear fetch
// replaces the per-pixel heightfield march (renderMountains, now in
// sky-common.inc.wgsl).

fn sampleMountainPano(dir: vec3f) -> vec4f {
  if (dir.y < PANO_Y_MIN || dir.y > PANO_Y_MAX) {
    return vec4f(0.0);
  }
  let u = atan2(dir.x, dir.z) / (2.0 * PI) + 0.5;
  let v = 1.0 - (dir.y - PANO_Y_MIN) / (PANO_Y_MAX - PANO_Y_MIN);
  let s = textureSampleLevel(mountainPanoTex, mountainPanoSampler, vec2f(u, v), 0.0);
  // Sharpen the bilinear hit mask so the ridgeline stays crisp (and gains the
  // antialiasing the hard per-pixel march never had); un-premultiply so edge
  // texels keep the mountain colour instead of dimming toward black.
  let a = smoothstep(0.35, 0.65, s.a);
  return vec4f(s.rgb / max(s.a, 1e-3), a);
}

// Chemtrails
//
// Each trail is one airliner on a straight track, and the plume ages along it:
// at the head two thin engine plumes that diffuse into one, toward the tail a
// band that has widened, drifted downwind, rippled and broken into clumps.
// Flights repeat on a period that divides the day exactly, so the clock's wrap
// at UTC midnight is seamless; every repeat flies a fresh track.

const SECONDS_PER_DAY: f32 = 86400.0;
const CONTRAIL_WIDTH_REF_DISTANCE: f32 = 2000.0; // chemtrailWidth is the head's angular width at this range
const CONTRAIL_FORMATION_SEC: f32 = 1.5;         // exhaust condenses a short gap behind the engines
const CONTRAIL_DRIFT_SPEED: f32 = 1.5;           // wu/s of upper-level wind carrying older segments away
const CONTRAIL_FADE_LIFETIMES: f32 = 2.5;        // a plume is gone this many lifetimes after it formed
const CONTRAIL_CULL_RADIUS: f32 = 4.0;           // in plume widths, past the widest fluffed edge

fn contrailHash(seed: f32, salt: f32) -> f32 {
  return fract(sin(seed * 12.9898 + salt * 78.233) * 43758.5453);
}

// Static noise (unlike noise3, which scrolls with time), so detail stays fixed to the plume.
fn contrailNoise(p: vec3f) -> f32 {
  return textureSampleLevel(noiseTex, noiseSampler, p / NOISE_WRAP_SCALE, 0.0).r;
}

fn contrail(rayDir: vec3f, trailIndex: i32, trailColor: vec3f, pixelRad: f32) -> vec4f {
  let fi = f32(trailIndex);
  let flightsPerDay = floor(mix(50.0, 90.0, contrailHash(fi, 1.0)));
  let periodSec = SECONDS_PER_DAY / flightsPerDay;
  let clockSec = sky.chemtrailClockSec + contrailHash(fi, 2.0) * periodSec;
  let flight = floor(clockSec / periodSec);
  let sinceTakeoffSec = clockSec - flight * periodSec;
  let seed = fi * 131.0 + flight % flightsPerDay;

  let headingRad = contrailHash(seed, 3.0) * 2.0 * PI;
  let track = vec3f(sin(headingRad), 0.0, cos(headingRad));
  let side = vec3f(-track.z, 0.0, track.x);
  let passAzimuthRad = contrailHash(seed, 4.0) * 2.0 * PI;
  let passDistance = 600.0 + contrailHash(seed, 5.0) * 2200.0;
  let midpoint = vec3f(frame.cameraPosition.x + sin(passAzimuthRad) * passDistance,
                       1200.0 + contrailHash(seed, 6.0) * 800.0,
                       frame.cameraPosition.z + cos(passAzimuthRad) * passDistance);
  let halfLength = 2500.0 + contrailHash(seed, 7.0) * 2000.0;
  let crossingSec = mix(200.0, 320.0, contrailHash(seed, 8.0));
  let speed = 2.0 * halfLength / crossingSec;
  let headS = -halfLength + speed * sinceTakeoffSec;

  // Upper-air humidity decides everything about the tail: dry air keeps a short
  // thin trail, ice-supersaturated air a persistent one that spreads into
  // cirrus. Lifetime is capped so the last plume is gone before the next flight.
  let humidity = contrailHash(seed, 9.0);
  let lifetimeSec = min(mix(45.0, 420.0, pow(humidity, 0.7)) * sky.chemtrailPersistence,
                        (periodSec - crossingSec - 20.0) / CONTRAIL_FADE_LIFETIMES);
  let spreadPerSec = mix(0.02, 0.8, humidity * humidity) * sky.chemtrailPersistence;
  let crowStrength = pow(contrailHash(seed, 10.0), 2.0);
  let headWidth = sky.chemtrailWidth * CONTRAIL_WIDTH_REF_DISTANCE;

  // Wind drift grows linearly with age, and age linearly with s, so the drifted
  // trail is still a straight line — closest-approach on it stays exact.
  let wind = normalize(vec3f(frame.windDirection.x, 0.0, frame.windDirection.y) + vec3f(1e-4, 0.0, 0.0));
  let driftPerS = wind * (CONTRAIL_DRIFT_SPEED / speed);
  let lineOrigin = midpoint + driftPerS * headS;
  let lineDir = track - driftPerS;

  let toCamera = frame.cameraPosition - lineOrigin;
  let dirSq = dot(lineDir, lineDir);
  let b = dot(rayDir, lineDir);
  let sinSq = max(dirSq - b * b, 5e-4 * dirSq);
  let s = (dot(lineDir, toCamera) - dot(rayDir, toCamera) * b) / sinSq;
  let rayT = s * b - dot(rayDir, toCamera);
  if (rayT < 10.0) {
    return vec4f(0.0);
  }

  // The aircraft: a speck at the head of the plume, about a pixel across.
  var plane = 0.0;
  if (headS < halfLength) {
    let toHead = midpoint + track * headS - frame.cameraPosition;
    let along = dot(toHead, rayDir);
    let offAxisRad = length(toHead - rayDir * along) / max(along, 1.0);
    plane = select(0.0, (1.0 - smoothstep(0.5, 1.5, offAxisRad / pixelRad)) * 0.8, along > 0.0);
  }
  let planeLayer = vec4f(trailColor * 0.5 * plane, plane);

  let ageSec = (headS - s) / speed;
  let ageRatio = ageSec / lifetimeSec;
  let life = smoothstep(0.0, CONTRAIL_FORMATION_SEC, ageSec)
           * smoothstep(-halfLength, -halfLength + 300.0, s)
           * exp(-ageRatio) * (1.0 - smoothstep(1.5, CONTRAIL_FADE_LIFETIMES, ageRatio));
  if (life < 0.002) {
    return planeLayer;
  }

  // Detail is faded out by its size against the pixel footprint along the
  // trail, which grows without bound toward the vanishing point.
  let sFootprint = rayT * pixelRad * sqrt(dirSq / sinSq);
  let detailLod = 1.0 - smoothstep(0.25, 1.0, sFootprint / 40.0);

  // Crow instability (Crow, "Stability Theory for a Pair of Trailing Vortices",
  // AIAA J. 8, 1970): the wingtip vortex pair grows a sinuous wave of ~8.6
  // wingspans, then pinches off into a chain of vortex rings — the puffy,
  // beaded look of an aging contrail. Real ones are far from periodic, so
  // incommensurate sines (cheaper than a noise tap, which must wait for the
  // cull) jitter the phase and amplitude.
  let crowWavelength = 30.0 * headWidth;
  let crowS = s * (2.0 * PI / crowWavelength) + contrailHash(seed, 11.0) * 2.0 * PI;
  let crowPhase = crowS + 1.6 * sin(crowS * 0.37 + seed) + 0.9 * sin(crowS * 0.61 + seed * 2.3);
  let crowLod = 1.0 - smoothstep(0.1, 0.4, sFootprint / crowWavelength);
  let crowGrowth = crowStrength * smoothstep(15.0, 90.0, ageSec) * crowLod
                 * smoothstep(-0.3, 0.8, sin(crowS * 0.23 + seed * 0.7));
  let crowAmplitude = crowGrowth * headWidth * 1.8;
  let meander = (sin(s / 900.0 + seed) + 0.5 * sin(s / 370.0 + seed * 1.7)) * min(ageSec * 0.3, 60.0);
  let centre = lineOrigin + lineDir * s
             + side * (crowAmplitude * sin(crowPhase) + meander)
             + vec3f(0.0, crowAmplitude * 0.6 * cos(crowPhase), 0.0);
  let offset = frame.cameraPosition + rayDir * rayT - centre;

  // Turbulent diffusion widens the plume as √age; a sub-pixel plume is widened
  // to a pixel with its opacity cut to match, so far segments don't crawl.
  let width = headWidth * sqrt(1.0 + ageSec * spreadPerSec);
  let profileWidth = max(width, pixelRad * rayT);
  let coverage = width / profileWidth;
  let engineOffset = headWidth * 1.2;
  let lateral = dot(offset, side);
  let leftU = (lateral - engineOffset) / profileWidth;
  let rightU = (lateral + engineOffset) / profileWidth;
  let v = offset.y / profileWidth;
  if (min(abs(leftU), abs(rightU)) > CONTRAIL_CULL_RADIUS || abs(v) > CONTRAIL_CULL_RADIUS) {
    return planeLayer;
  }

  let fluffScale = max(width * 1.5, 25.0);
  let fluff = contrailNoise(vec3f(s / fluffScale, lateral / profileWidth, v + seed * 7.3 + ageSec * 0.01));
  let fluffLod = 1.0 - smoothstep(0.25, 1.0, sFootprint / fluffScale);
  // Fresh exhaust has a crisp edge; turbulence roughens it as the plume ages.
  let roughness = 0.9 * smoothstep(5.0, 60.0, ageSec) * fluffLod;
  let edgeScaleSq = pow(1.0 + (fluff - 0.5) * roughness, 2.0);
  let profile = min(exp(-(leftU * leftU + v * v) * edgeScaleSq) + exp(-(rightU * rightU + v * v) * edgeScaleSq), 1.0);

  let clumpScale = width * 4.0 + 120.0;
  let clumpNoise = contrailNoise(vec3f(s / clumpScale, seed * 3.1, ageSec * 0.004));
  let clumpLod = 1.0 - smoothstep(0.25, 1.0, sFootprint / clumpScale);
  let clumps = mix(0.45, smoothstep(0.3, 0.7, clumpNoise), clumpLod);
  let breakup = smoothstep(0.35, 1.1, ageRatio) * mix(0.4, 1.0, contrailHash(seed, 12.0));
  let pinch = mix(1.0, 0.3 + 0.7 * pow(0.5 + 0.5 * cos(crowPhase), 2.0), crowGrowth * detailLod);

  let thinning = sqrt(headWidth / width);
  let alpha = min(sky.chemtrailOpacity * profile * coverage * thinning * life * mix(1.0, clumps, breakup) * pinch, 0.95);
  let trailLayer = vec4f(trailColor * alpha, alpha);
  return planeLayer + trailLayer * (1.0 - planeLayer.a);
}

// Premultiplied colour + coverage; composite with `sky * (1 - a) + rgb`.
fn renderChemtrails(dir: vec3f) -> vec4f {
  let sunEl = frame.sunDirection.y;
  // At altitude the trails keep catching the sun a while after it has set below.
  let dayFade = smoothstep(-0.06, 0.02, sunEl);
  if (sky.chemtrailCount == 0u || dayFade < 0.001) {
    return vec4f(0.0);
  }

  // Sunlight reaching the trails has crossed a long air path near the horizon:
  // they glow amber at golden hour, well before the ground light turns.
  let sunColor = mix(vec3f(1.0, 0.6, 0.34), vec3f(1.02, 1.00, 0.97), smoothstep(0.02, 0.3, sunEl));
  let litScale = 1.0 - exp(-12.0 * max(sunEl + 0.06, 0.0));
  // Ice crystals scatter strongly forward (asymmetry g ≈ 0.7–0.8 for cirrus;
  // Baran, "A review of the light scattering properties of cirrus", JQSRT 110,
  // 2009). Capped so trails beside the sun stay below the bloom threshold.
  let cosTheta = dot(dir, normalize(frame.sunDirection));
  let phase = mix(henyeyGreenstein(cosTheta, -0.2), henyeyGreenstein(cosTheta, 0.7), 0.75) * 4.0 * PI;
  let skyFill = sky.zenithColor * 0.3 + sky.horizonColor * 0.2;
  let ambient = mix(vec3f(dot(skyFill, vec3f(0.2126, 0.7152, 0.0722))), skyFill, 0.5);
  let trailColor = sunColor * litScale * (0.6 + 0.35 * min(phase, 3.0)) + ambient;

  let pixelRad = 2.0 / (frame.projectionMatrix[1][1] * frame.resolution.y);
  var result = vec4f(0.0);
  for (var i: i32 = 0; i < i32(sky.chemtrailCount); i++) {
    let layer = contrail(dir, i, trailColor, pixelRad);
    result += layer * (1.0 - result.a);
  }
  return result * dayFade;
}

@fragment
fn fragmentMain(input: SkyVertexOutput) -> @location(0) vec4f {
  let dir = normalize(input.rayDir);

  // Mountains come from the baked panorama — one sample instead of a 64-step
  // march. Interior pixels (a ≈ 1) still return early so they skip the stars,
  // chemtrails, and the far more expensive cloud march; only the thin
  // antialiased silhouette band pays for the full sky and blends at the end.
  var mountains = sampleMountainPano(dir);
  if (mountains.a > 0.0) {
    mountains = vec4f(burstLitMountains(dir, mountains.rgb), mountains.a);
  }
  if (mountains.a >= 0.999) {
    return vec4f(clamp(mountains.rgb, vec3f(0.0), vec3f(HDR_CEIL)), 1.0);
  }

  var color = atmosphere(dir);

  // Dawn/dusk band. Keyed to the sun's true elevation: golden hour lives within
  // ~6° of the horizon and is gone by ~13° (sin 0.22). A winter noon sun at
  // northern latitudes only climbs to ~16°, so a band peaking any higher turns
  // the whole winter day into a mauve dusk (orange mixed into blue).
  let sunEl = frame.sunDirection.y;
  let dawnBandW = smoothstep(-0.20, 0.02, sunEl) * (1.0 - smoothstep(0.08, 0.22, sunEl));
  let dawnBand = smoothstep(-0.08, 0.22, dir.y) * (1.0 - smoothstep(0.22, 0.55, dir.y));
  let dawnColor = mix(vec3f(1.0, 0.40, 0.10), vec3f(1.0, 0.65, 0.30), sky.sunIntensity);
  color = mix(color, dawnColor, dawnBand * 0.65 * dawnBandW * 0.5);

  // Stars + moon
  if (frame.sunDirection.y < 0.05) {
    let nightBlend = smoothstep(0.05, -0.20, frame.sunDirection.y);
    let moonDir = normalize(vec3f(-frame.sunDirection.x, -frame.sunDirection.y + 0.10, frame.sunDirection.z));
    let moonDisc = smoothstep(0.9991, 0.9995, dot(normalize(dir), normalize(moonDir)));
    color += vec3f(stars(dir)) * 0.85 * nightBlend * (1.0 - moonDisc);
    if (dir.y > -0.05) {
      let moon = moonRender(dir, moonDir);
      color += moon.rgb * moon.a * nightBlend;
    }
  }

  // Sun disc + warm glow. The scene buffer is HDR (rgba16float), so the disc is
  // driven far above 1.0 — near the top of the AgX tonemap's EV range (~16×) — so
  // it survives tonemapping as a blinding white body and blooms hard, reading as
  // the brightest source in frame. Warm (never pink) core. Composited before the
  // clouds below so overcast can occlude it.
  let sunDirN = normalize(frame.sunDirection);
  let sunUpGate = smoothstep(-0.02, 0.10, sunDirN.y);
  if (sunUpGate > 0.0 && dir.y > -0.05) {
    let sd = max(dot(dir, sunDirN), 0.0);
    // Real-sun angular size (~0.5°): a tight, bright disc that blooms round.
    // A broad aureole here would only feed a soft blob, so it is intentionally
    // omitted — the glare comes from bloom + god rays, not a fat glow term.
    // A defined solar body: a round disc with a crisp limb (clips the ceiling so
    // it stays a solid white body through the bloom) rather than only a soft
    // radial falloff, which reads as a gradient smudge. Slightly larger than the
    // true 0.5° so the body survives at web resolution; glare still comes from
    // bloom + god rays, not a fat glow term.
    let disc = smoothstep(0.99982, 0.99991, sd); // ~1.0° disc with a sharp limb
    let core = pow(sd, 3000.0);                   // intense pinpoint core
    let glow = pow(sd, 800.0);                    // tight warm halo
    let coreCol = vec3f(1.0, 0.99, 0.95);
    let warmCol = vec3f(1.0, 0.86, 0.60);
    let sunCol = coreCol * (disc * 14.0 + core * 7.0) + warmCol * glow * 1.0;
    color += sunCol * sunUpGate;
  }

  let chemtrails = renderChemtrails(dir);
  color = color * (1.0 - chemtrails.a) + chemtrails.rgb;

  // Volumetric clouds
  let clouds = renderClouds(frame.cameraPosition, dir, frame.sunDirection, frame.sunDirection.y, input.texCoord);
  color = color * (1.0 - clouds.a) + clouds.rgb;

  if (burst.count > 0u) {
    color += burstHaze(frame.cameraPosition, dir, frame.far);
  }

  // Mountain silhouette band (0 < a < 1): mountains occlude sky and clouds,
  // matching the interior pixels' early return.
  color = mix(color, mountains.rgb, mountains.a);

  return vec4f(clamp(color, vec3f(0.0), vec3f(HDR_CEIL)), 1.0);
}
