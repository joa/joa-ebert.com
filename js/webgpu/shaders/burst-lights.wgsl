// Burst Lights on Surfaces
// ########################
//
// Fullscreen additive pass: the firework shells light the meadow, the letters and
// the bike, with shadows from the last two. The shells stand behind the scene as
// seen from the resting camera, so most of what they do is contre-jour: light
// through the blades, rims on the letters, long shadows towards the viewer.

#include "frame.inc.wgsl"
#include "gbuffer.inc.wgsl"

struct ShadowMatrices {
  lightSpace: array<mat4x4f, MAX_BURST_LIGHTS>,
}

@group(1) @binding(0) var<uniform> burst: BurstLights;
@group(1) @binding(1) var gAlbedoTex: texture_2d<f32>;
@group(1) @binding(2) var gNormalTex: texture_2d<f32>;
@group(1) @binding(3) var gDepthTex: texture_2d<f32>;
@group(1) @binding(4) var<uniform> shadows: ShadowMatrices;
@group(1) @binding(5) var shadowMaps: texture_depth_2d_array;
@group(1) @binding(6) var shadowSampler: sampler_comparison;

#include "burst-lights.inc.wgsl"

const PI = 3.14159265;
const SHADOW_TAPS = 10;
const SHADOW_BIAS = 0.0006;
const SHADOW_MAP_WIDTH_WU = 28.0;  // what a map spans at the lettering
const CASTER_DISTANCE_WU = 5.0;    // typical, caster to receiver
const NEGLIGIBLE_IRRADIANCE = 0.002;
// Light the sky, smoke and clouds bounce back from every side.
const BOUNCE_SHARE = 0.07;
const FLAG_TRANSMITTANCE = 0.5;  // thin cloth glows when lit from behind

struct LightsVertex {
  @builtin(position) position: vec4f,
  @location(0) texCoord: vec2f,
}

@vertex
fn lightsVertex(@builtin(vertex_index) vertexIndex: u32) -> LightsVertex {
  let uv = vec2f(f32((vertexIndex << 1u) & 2u), f32(vertexIndex & 2u));
  return LightsVertex(vec4f(uv * 2.0 - 1.0, 0.0, 1.0), vec2f(uv.x, 1.0 - uv.y));
}

// Percentage-closer filtering over a Vogel disk as wide as the penumbra: a flash
// starts as a point and cuts hard shadows, which soften as the burst opens.
fn shadowOf(slot: u32, worldPos: vec3f, distance: f32, dither: f32) -> f32 {
  let clip = shadows.lightSpace[slot] * vec4f(worldPos, 1.0);
  let ndc = clip.xyz / clip.w;
  let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  if (clip.w <= 0.0 || any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
    return 1.0;
  }
  let penumbraWu = 0.03 + burst.lights[slot].radius / distance * CASTER_DISTANCE_WU;
  let radiusUv = 0.5 * penumbraWu / SHADOW_MAP_WIDTH_WU * vec2f(1.0, 1.75);
  var lit = 0.0;
  for (var i = 0; i < SHADOW_TAPS; i++) {
    let r = sqrt((f32(i) + 0.5) / f32(SHADOW_TAPS));
    let angle = f32(i) * 2.39996323 + dither * 2.0 * PI;
    lit += textureSampleCompareLevel(shadowMaps, shadowSampler, uv + vec2f(cos(angle), sin(angle)) * r * radiusUv,
                                     slot, min(ndc.z, 1.0) - SHADOW_BIAS);
  }
  return lit / f32(SHADOW_TAPS);
}

@fragment
fn lightsFragment(in: LightsVertex) -> @location(0) vec4f {
  let coord = vec2i(in.position.xy);
  let depth = textureLoad(gDepthTex, coord, 0).r;
  if (depth >= 0.9999) {
    return vec4f(0.0);
  }
  let gAlbedo = textureLoad(gAlbedoTex, coord, 0);
  let gNormal = textureLoad(gNormalTex, coord, 0);
  let matID = decodeMatID(gAlbedo.a);
  if (matID == MAT_BIKE_LAMP) {
    return vec4f(0.0);
  }
  let albedo = gAlbedo.rgb;
  let payload = gNormal.ba;
  let material = materialFor(matID, payload);
  let snow = snowShare(matID, payload);
  let isGrass = matID == MAT_GRASS;

  let world4 = frame.invViewProjectionMatrix * vec4f(in.texCoord.x * 2.0 - 1.0, 1.0 - in.texCoord.y * 2.0, depth, 1.0);
  let worldPos = world4.xyz / world4.w;
  let V = normalize(frame.cameraPosition - worldPos);
  var N = decodeNormalOct(gNormal.rg);
  if (isGrass) {
    // Blade normals alone alias into noise; see deferred-lighting.wgsl.
    N = normalize(mix(vec3f(0.0, 1.0, 0.0), select(-N, N, dot(N, V) >= 0.0), 0.5));
  }
  let wrap = select(max(material.wrapFactor * 0.4, 0.05), 0.35, isGrass);
  let bladeTip = smoothstep(0.2, 1.0, payload.x);
  let dither = fract(52.9829189 * fract(dot(in.position.xy, vec2f(0.06711056, 0.00583715))));

  var sum = vec3f(0.0);
  for (var slot = 0u; slot < burst.count; slot++) {
    let light = burst.lights[slot];
    let irradiance = burstIrradiance(light, worldPos);
    if (max(irradiance.r, max(irradiance.g, irradiance.b)) < NEGLIGIBLE_IRRADIANCE) {
      continue;
    }
    let toLight = light.pos - worldPos;
    let distance = length(toLight);
    let L = toLight / distance;
    let NdotL = dot(N, L);
    let shadow = shadowOf(slot, worldPos, distance, dither);

    var response = albedo * saturate((NdotL + wrap) / (1.0 + wrap)) * shadow;
    response += albedo * BOUNCE_SHARE * (0.6 + 0.4 * N.y);
    let forward = pow(saturate(dot(-L, V)), 3.0);
    if (isGrass) {
      // Blades pass light best when it stands behind them.
      response += vec3f(0.5, 0.62, 0.16) * (0.5 * forward * material.sssStrength * bladeTip * shadow * (1.0 - snow));
    } else if (matID == MAT_FLAG) {
      response += albedo * (FLAG_TRANSMITTANCE * saturate(-NdotL) * shadow);
    } else if (isSolidSurface(matID)) {
      let rim = pow(1.0 - saturate(dot(N, V)), 3.0);
      response += vec3f(rim * forward * 0.8 * shadow);
    }
    if (material.shininess > 1.0 && NdotL > 0.0) {
      let H = normalize(L + V);
      let lobe = (material.shininess + 8.0) / (8.0 * PI) * pow(saturate(dot(N, H)), material.shininess);
      let grazing = 0.04 + 0.96 * pow(1.0 - saturate(dot(V, H)), 5.0);
      response += vec3f(min(lobe * grazing * 4.0, 4.0) * material.specScale * NdotL * shadow);
    }
    sum += response * irradiance;
  }
  return vec4f(sum, 0.0);
}
