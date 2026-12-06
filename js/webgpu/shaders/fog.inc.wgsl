// Ground Fog
// ##########
//
// Height-slab ground fog shared by the half-res march pass (fog.wgsl) and the
// final composite (postprocess.wgsl), which upsamples the march or, at low
// quality, evaluates the analytic optical depth inline. The including shader
// declares `frame`, `fog: FogUniforms`, `noiseTex` and `noiseSampler`.

struct FogUniforms {
  fogColor: vec3f,
  fogDensity: f32,
  fogHeightFalloff: f32,
  fogIntensity: f32,
  fogQuality: f32,
  fogSteps: u32,
  fogWindDir: vec2f,
  fogWindStrength: f32,
  fireflyCount: u32,
  fireflyFactor: f32,
  fireflyLightRadius: f32,
  fogTargetSize: vec2f, // px, the half-res march target (fog.wgsl)
  fireflyData: array<vec4f, 32>,
  bikePos: vec4f,   // xyz = headlight world pos, w = reach (0 = off)
  bikeColor: vec4f, // rgb = beam colour, w = fog scatter intensity
  bikeDir: vec4f,   // xyz = world beam axis (normalised), w = cos(cone half-angle)
}

fn fogHash(co: vec2f) -> f32 {
  return fract(sin(dot(co, vec2f(12.9898, 78.2333))) * 43758.5453);
}

fn fogNoise3(p: vec3f) -> f32 {
  return textureSampleLevel(noiseTex, noiseSampler, p / 32.0, 0.0).r;
}

fn fogFbm3(p_in: vec3f) -> f32 {
  var v: f32 = 0.0;
  var a: f32 = 0.5;
  var p = p_in;
  for (var i: i32 = 0; i < 2; i++) {
    v += a * fogNoise3(p);
    p = p * 2.1 + vec3f(1.7, 9.2, 3.4);
    a *= 0.5;
  }
  return v;
}

// The ground fog fills a height slab; fogDensityAt() is zero outside it.
const FOG_FLOOR_Y: f32 = -0.3;

fn fogCeilingY() -> f32 {
  return 1.0 + fog.fogHeightFalloff * 1.33;
}

fn fogDensityAt(pos: vec3f) -> f32 {
  let y = pos.y;
  let ceilH = fogCeilingY();
  let topFade = ceilH * 0.75;
  let heightFactor = smoothstep(FOG_FLOOR_Y, 0.4, y) * (1.0 - smoothstep(topFade, ceilH, y));
  if (heightFactor < 0.005) {
    return 0.0;
  }
  let windDrift = vec3f(fog.fogWindDir.x, 0.0, fog.fogWindDir.y)
                * fog.fogWindStrength * frame.time * 0.8;
  let np = pos * 0.35 + windDrift;
  var n = fogFbm3(np);
  n = smoothstep(0.15, 0.85, n);
  return fog.fogDensity * fog.fogIntensity * heightFactor * n * 0.35;
}

fn fogOpticalDepth(camPos: vec3f, fragPos: vec3f) -> f32 {
  let D = fog.fogDensity * fog.fogIntensity;
  let ceilH = 1.0 + fog.fogHeightFalloff * 1.33;
  let k = 1.0 / ceilH;
  let dist = length(fragPos - camPos);
  let camY = max(camPos.y, 0.0);
  let fragY = max(fragPos.y, 0.0);
  let dy = abs(fragY - camY);
  var optical: f32;
  if (k < 0.001) {
    optical = D * dist;
  } else {
    let camDens = exp(-k * camY);
    let fragDens = exp(-k * fragY);
    optical = D * abs(camDens - fragDens) * dist / (k * max(dy, 0.001));
  }
  return optical * 0.08;
}

// [tEnter, tExit] of the ray inside the fog slab, clamped to [0, maxT]; empty
// (tExit <= tEnter) when the ray misses it.
fn fogSlabInterval(origin: vec3f, dir: vec3f, maxT: f32) -> vec2f {
  let floorY = FOG_FLOOR_Y;
  let ceilY = fogCeilingY();
  if (abs(dir.y) < 1e-5) {
    let inside = origin.y > floorY && origin.y < ceilY;
    return select(vec2f(0.0, 0.0), vec2f(0.0, maxT), inside);
  }
  let tFloor = (floorY - origin.y) / dir.y;
  let tCeil = (ceilY - origin.y) / dir.y;
  return vec2f(max(min(tFloor, tCeil), 0.0), min(max(tFloor, tCeil), maxT));
}

fn marchFog(camPos: vec3f, fragPos: vec3f, isSkyFog: bool, noiseUV: vec2f) -> vec4f {
  let MAX_DIST: f32 = 80.0;
  var rayDir: vec3f;
  var totalDist: f32;
  if (isSkyFog) {
    rayDir = normalize(fragPos - camPos);
    totalDist = MAX_DIST;
  } else {
    rayDir = fragPos - camPos;
    totalDist = min(length(rayDir), MAX_DIST);
    rayDir = normalize(rayDir);
  }
  // March only the stretch of the ray inside the fog slab (ray/slab clipping,
  // as in a slab-test AABB intersection): outside it the density is zero, so
  // the integral is unchanged while every step lands where fog can be. Rays
  // that miss the slab — most of the sky — skip the march entirely.
  let slabT = fogSlabInterval(camPos, rayDir, totalDist);
  if (slabT.y <= slabT.x) {
    return vec4f(0.0, 0.0, 0.0, 1.0);
  }
  let stepSize = (slabT.y - slabT.x) / f32(fog.fogSteps);
  let tFirst = slabT.x + fogHash(noiseUV + fract(frame.time * 17.37)) * stepSize;
  let cosTheta = dot(rayDir, normalize(frame.sunDirection));
  let sunGlow = pow(max(cosTheta, 0.0), 6.0);
  let sunColor = vec3f(1.0, 0.84, 0.50);
  // Ambient fog warms toward amber when the sun is low — scattered sunlight tints the whole fog mass
  let sunLow = (1.0 - smoothstep(0.0, 0.35, frame.sunDirection.y)) * frame.sunAboveHorizon;
  let warmAmbient = mix(vec3f(0.93, 0.95, 0.97), vec3f(1.0, 0.88, 0.62), sunLow * 0.55);
  let ambientFog = mix(warmAmbient, fog.fogColor, 0.25);
  let phaseColor = mix(ambientFog, sunColor,
                       clamp(sunGlow * 0.65 * frame.sunAboveHorizon, 0.0, 1.0));
  // Prefilter fireflies to those whose light sphere the ray actually passes
  // through — one closest-approach test per firefly, instead of a distance test
  // per firefly per march step (32 × 32 in the worst case). The list holds all
  // 32 slots, so the march output is bit-identical to testing every firefly:
  // a capped list would drop whole light spheres for angular sectors of rays,
  // which reads as hard-edged wedges in the fog.
  var nearIdx: array<u32, 32>;
  var nearCount = 0u;
  if (fog.fireflyCount > 0u && fog.fireflyFactor > 0.0) {
    let r = max(fog.fireflyLightRadius, 0.001);
    for (var fi = 0u; fi < min(fog.fireflyCount, 32u); fi++) {
      if (fog.fireflyData[fi].w <= 0.001) { continue; }
      let toF = fog.fireflyData[fi].xyz - camPos;
      let tc = dot(toF, rayDir);
      if (tc < -r || tc > totalDist + r) { continue; }
      let d2 = dot(toF, toF) - tc * tc;
      if (d2 >= r * r) { continue; }
      nearIdx[nearCount] = fi;
      nearCount++;
    }
  }
  var transmittance: f32 = 1.0;
  var inScattered = vec3f(0.0);
  let fireflyColor = vec3f(0.55, 1.0, 0.25);
  for (var i: i32 = 0; i < i32(fog.fogSteps); i++) {
    let t = tFirst + f32(i) * stepSize;
    let pos = camPos + rayDir * t;
    let sigma = fogDensityAt(pos);
    if (sigma > 0.0005) {
      let stepT = exp(-sigma * stepSize);
      inScattered += transmittance * phaseColor * sigma * stepSize;
      let invRadius = 1.0 / max(fog.fireflyLightRadius, 0.001);
      for (var ni = 0u; ni < nearCount; ni++) {
        let ffPos = fog.fireflyData[nearIdx[ni]].xyz;
        let ffBright = fog.fireflyData[nearIdx[ni]].w;
        let d = length(ffPos - pos);
        if (d >= fog.fireflyLightRadius) { continue; }
        let atten = 1.0 - d * invRadius;
        inScattered += transmittance * fireflyColor
                     * (atten * atten) * ffBright
                     * fog.fireflyFactor * sigma * stepSize;
      }
      // Headlight beam: a cone of scattered halogen light carving through the fog.
      let bikeReach = fog.bikePos.w;
      if (bikeReach > 0.0) {
        let toL = fog.bikePos.xyz - pos;
        let d = length(toL);
        if (d < bikeReach) {
          let Ld = toL / max(d, 1e-4);
          let cd = dot(-Ld, fog.bikeDir.xyz);
          let coneCos = fog.bikeDir.w;
          let inner = mix(coneCos, 1.0, 0.35);
          let spot = smoothstep(coneCos, inner, cd);
          let atten = 1.0 - d / bikeReach;
          inScattered += transmittance * fog.bikeColor.rgb
                       * (atten * atten) * spot
                       * fog.bikeColor.w * sigma * stepSize;
        }
      }
      transmittance *= stepT;
      if (transmittance < 0.005) { break; }
    }
  }
  return vec4f(inScattered, transmittance);
}

// Full-res depth texel whose depth the half-res fog texel `low` was marched
// against. fog.wgsl and the upsample in postprocess.wgsl both call this, so the
// upsample re-reads exactly the depths the march used.
fn fogDepthTexel(low: vec2i, lowSize: vec2u, depthSize: vec2u) -> vec2i {
  let uv = (vec2f(low) + 0.5) / vec2f(lowSize);
  return min(vec2i(uv * vec2f(depthSize)), vec2i(depthSize) - 1);
}
