// Uniform Catalog
// ###############
//
// Every uniform buffer in the renderer: its WGSL struct, its byte layout and
// the size the renderer allocates for it. Documentation and source of truth —
// `UNIFORM_BYTES` at the bottom is what `renderer.js` allocates from, so a size
// can only change here, next to the layout it belongs to.
//
// WGSL alignment rules that drive every offset below: vec3f aligns to 16 but
// occupies 12, so a following f32 packs into the same 16-byte slot; vec2f
// aligns to 8; a struct's size rounds up to its largest member alignment.
//
// - Group 0: FrameUniforms (shared by every pass, written once per frame)
// - Group 1: per-pass resources (textures, samplers, pass-specific uniforms)
// - Group 3: per-object uniforms (text and bike model matrices)
//
// Where a buffer is larger than its struct the surplus is padding the renderer
// never writes; the note says so.

// GROUP 0: Per-frame uniforms
// ###########################
//
// struct FrameUniforms {
//   projectionMatrix:         mat4x4f,  // offset   0
//   viewMatrix:               mat4x4f,  // offset  64
//   invProjectionMatrix:      mat4x4f,  // offset 128
//   invViewMatrix:            mat4x4f,  // offset 192
//   viewProjectionMatrix:     mat4x4f,  // offset 256
//   invViewProjectionMatrix:  mat4x4f,  // offset 320
//   prevViewProjectionMatrix: mat4x4f,  // offset 384
//   lightSpaceMatrix:         mat4x4f,  // offset 448
//   cameraPosition:           vec3f,    // offset 512
//   time:                     f32,      // offset 524  (packs into the vec3f slot)
//   sunDirection:             vec3f,    // offset 528
//   windTime:                 f32,      // offset 540
//   moonDirection:            vec3f,    // offset 544
//   windStrength:             f32,      // offset 556
//   windDirection:            vec2f,    // offset 560
//   resolution:               vec2f,    // offset 568
//   sunAboveHorizon:          f32,      // offset 576
//   near:                     f32,      // offset 580
//   far:                      f32,      // offset 584
//   deltaTime:                f32,      // offset 588
//   cursorWorldPos:           vec3f,    // offset 592
//   cursorRadius:             f32,      // offset 604
//   snowCover:                f32,      // offset 608: lying snow, 0 bare → 1 blanketed
// }
//
// Struct 612 bytes (rounds to 624), buffer 640. Shaders that do not read
// snowCover may declare the struct without it. Written by writeFrameUniforms() in gpu-updates.js,
// which repeats these offsets as float indices — keep the two in sync.
//
// Source of each value in the render loop:
//
//   projectionMatrix … lightSpaceMatrix  ← the matching ctx.* matrix
//   cameraPosition                       ← ctx.cameraPosition (camera.position)
//   time                                 ← ctx.nowSec
//   sunDirection                         ← ctx.sunDirection
//   windTime / windStrength / windDirection ← windSystem.uniforms
//   moonDirection                        ← timeInfo.moonPosition
//   resolution                           ← [ctx.width, ctx.height]
//   sunAboveHorizon                      ← max(0, timeInfo.sunPosition.y)
//   near / far                           ← NEAR (0.01) / FAR (1000)
//   deltaTime                            ← ctx.deltaTime (milliseconds)
//   cursorWorldPos / cursorRadius        ← ctx.cursorWorldPos / ctx.cursorActive
//   snowCover                            ← timeInfo.snowCover (season-gated)

// GROUP 1: Per-pass uniforms
// ##########################

// Shadow pass (grass alpha cutout)
// struct ShadowUniforms {
//   alphaThreshold: f32,
//   droop:          f32,   // same as the grass pass
//   moss:           f32,   // same as the grass pass
// }
// Struct 12 bytes, buffer 32. Textures: windNoise + sampler, letter shade + sampler.

// Grass pass
// struct GrassUniforms {
//   grassHeightFactor: f32,
//   grassWidthFactor:  f32,
//   alphaThreshold:    f32,
//   dewAmount:         f32,  // 0 = none, 1 = full dew (morning tint at blade tips)
//   dormancy:          f32,  // offset 16: 0 midsummer → 1 midwinter, see season.js
//   droop:             f32,  // rest-pose bend, 0 = straight blades
//   photoDetail:       f32,  // strength of the photographed blade texture
//   moss:              f32,  // moss cover; blades thin out over it
// }                          // size 32
// Textures: windNoise + sampler, blades.webp + sampler, letter shade + sampler.

// Flower pass (cards and plant meshes)
// struct FlowerUniforms {
//   sway:           f32,
//   alphaThreshold: f32,
//   heightFactor:   f32,   // follows grassHeightFactor so flowers scale with grass
//   bloom:          f32,   // share of flowers in bloom, see season.js
//   seedHeads:      f32,   // share of grass seed heads shown
//   dormancy:       f32,   // dries the seed heads to straw
//   nettles:        f32,   // share of nettle stems shown
// }                        // size 28 → 32
// Textures: windNoise + sampler, plants / dandelion / nettle.webp + sampler.

// Ground pass
// struct GroundUniforms {
//   moss: f32,   // same as the grass pass
// }              // size 4 → 16
// Textures: heightmap + sampler, moss.webp + sampler, letter shade + sampler.

// Bird pass (shared by the G-buffer and shadow bird pipelines)
// struct BirdUniforms {
//   birdColor:     vec3f,
//   wingAmplitude: f32,
//   wingBeat:      f32,
//   birdScale:     f32,
//   pad:           vec2f,
// }

// Deferred lighting pass
// struct DeferredLightingUniforms {
//   skyColor:            vec3f,
//   ambientIntensity:    f32,
//   colorTemperature:    f32,
//   shadowEnabled:       f32,   // 0 when the sun is below the horizon
//   mountainVisibility:  f32,
//   moonFactor:          f32,
//   sparkleEnabled:      f32,
//   sparkleIntensity:    f32,
//   sparkleDensity:      f32,
//   sparkleSharpness:    f32,
//   sparkleSpeed:        f32,
//   cloudLightOcclusion: f32,
//   debugMode:           f32,   // ?dbg=N URL param, 0 = normal
//   emissiveIntensity:   f32,   // bike head/tail lamp glow multiplier
//   wetness:             f32,   // offset 64: 0 dry → 1 soaked (lags rain, see Renderer#updateWetness)
//   snowShadeBlue:       f32,   // offset 68: blue of skylit snow in shade (snowShadowTint × clear sky)
//   bladeShading:        f32,   // offset 72: grass diffuse normal, 0 = straight up → 1 = blade normal
// }                             // size 76 → 80
// Textures: gAlbedo, gNormal, gDepth, shadowMap, cloudShadow + comparison sampler.

// Firefly lights pass (fullscreen additive)
// struct FireflyLightUniforms {
//   fireflyCount:  u32,
//   fireflyFactor: f32,
//   lightRadius:   f32,
//   pad:           f32,
//   fireflyData:   array<vec4f, 32>,  // offset 16: xyz position, w brightness
// }
// Textures: gAlbedo, gNormal, gDepth + non-filtering samplers.

// Bike lights pass (head/tail lamps cast onto the scene, fullscreen additive)
// struct BikeLightUniforms {
//   count:     u32,
//   intensity: f32,              // master cast strength (day/night fade)
//   pad0:      f32,
//   pad1:      f32,
//   pos:       array<vec4f, 2>,  // offset  16: xyz world position, w reach
//   color:     array<vec4f, 2>,  // offset  48: rgb colour, w per-lamp intensity
//   dir:       array<vec4f, 2>,  // offset  80: xyz beam axis, w cos(half-angle), > 1 = omni
// }
// Textures: gAlbedo, gNormal, gDepth + non-filtering samplers.

// Sky pass
// struct SkyUniforms {
//   zenithColor:      vec3f,   // offset   0
//   sunIntensity:     f32,     // offset  12
//   horizonColor:     vec3f,   // offset  16
//   cloudBase:        f32,     // offset  28
//   cloudTop:         f32,     // offset  32
//   cloudCoverage:    f32,     // offset  36
//   cloudSigmaE:      f32,     // offset  40
//   cloudSteps:       u32,     // offset  44
//   cloudShadowSteps: u32,     // offset  48
//   moonPhase:        f32,     // offset  52
//   chemtrailCount:   u32,     // offset  56
//   chemtrailOpacity: f32,     // offset  60
//   chemtrailWidth:   f32,     // offset  64
//   turbidity:        f32,     // offset  68
//   overcast:         f32,     // offset  72
//   forestCoverage:   f32,     // offset  76: share of the mountain flanks under trees
//   pYz … pEy:        21 × f32,// offset  80: Preetham coefficients, see atmo.js
//   mountainSteps:    u32,     // offset 164
//   cloudClumping:    f32,     // offset 168: coverage swing between weather cells
//   cloudClumpScale:  f32,     // offset 172: weather cell size in world units
//   cloudBaseLift:    f32,     // offset 176: coverage raise at the cloud base (ragged undersides)
//   leafCover:        f32,     // offset 180: broadleaf canopy, see season.js
//   leafTurn:         f32,     // offset 184: autumn colouring of the canopy
//   dormancy:         f32,     // offset 188: lowers the mountain snow line in winter
//   chemtrailClockSec:    f32, // offset 192: UTC second of the day, so every visitor sees the same flights
//   chemtrailPersistence: f32, // offset 196: upper-air humidity, scales trail lifetime and spreading
//   snowCover:            f32, // offset 200: lying snow (snow line, snowy meadow, dusted crowns)
// }
// Struct 204 bytes, rounded to 208 (vec3f sets 16-byte alignment). Buffer 208.
// Textures: mountainHeightmap + 3D noise + samplers.

// Rain pass
// struct RainUniforms {
//   rainIntensity: f32,
//   pad:           vec3f,
// }
// Struct 16 bytes, buffer 32. Drop positions come from the instance stream.

// Particle pass
// struct ParticleUniforms {
//   ambientIntensity: f32,
//   pad:              vec3f,
// }
// Struct 16 bytes, buffer 32.

// Dust pass (procedural motes, no vertex buffer)
// struct DustUniforms {
//   skyColor:     vec3f,
//   intensity:    f32,
//   sunOcclusion: f32,   // cloud × mountain cover of the sun
// }
// Struct 20 bytes, rounded to 32 (vec3f sets 16-byte alignment). Buffer 32.

// Snow pass (procedural flakes, no vertex buffer; see snow.wgsl)
// struct SnowLight {
//   pos:   vec4f,   // xyz world, w reach (wu)
//   color: vec4f,   // rgb radiant colour × intensity
//   dir:   vec4f,   // xyz beam axis, w cos(half-angle); > 1 = omni
// }                 // 48 bytes
// struct SnowUniforms {
//   skyLight:       vec3f,   // offset   0
//   density:        f32,     // offset  12: share of each shell alive
//   keyLight:       vec3f,   // offset  16: sun/moon colour × visibility
//   flakeSize:      f32,     // offset  28
//   keyLightDir:    vec3f,   // offset  32
//   backlight:      f32,     // offset  44
//   drift:          vec3f,   // offset  48: wrapped ∫ velocity dt
//   flutter:        f32,     // offset  60
//   velocity:       vec3f,   // offset  64: wu/s, for the motion streak
//   shutterSec:     f32,     // offset  76
//   bokeh:          f32,     // offset  80
//   opacity:        f32,     // offset  84
//   softDepthWu:    f32,     // offset  88: 0 = no depth read
//   flakesPerShell: u32,     // offset  92
//   lightCount:     u32,     // offset  96
//   smallFlakeCeil: f32,     // offset 100: just under the bloom threshold
//   pad:            vec2f,   // offset 104
//   lights:         array<SnowLight, 2>, // offset 112
// }
// Struct and buffer 208 bytes. Textures: gDepth (soft depth fade).

// Firefly sprite pass
// struct FireflySpriteUniforms {
//   fireflyFactor: f32,
//   pad:           vec3f,
// }
// Struct 16 bytes, buffer 32.

// Insect pass (flies and bees share the pipeline, one buffer each)
// struct InsectUniforms {
//   color:     vec3f,
//   opacity:   f32,   // baseOpacity × day visibility
//   sizeScale: f32,
//   kind:      f32,   // 0 = fly, 1 = bee
//   ambient:   f32,
//   pad:       f32,   // the renderer parks the base opacity here
// }

// SSAO pass
// struct SSAOUniforms {
//   ssaoRadius:    f32,
//   ssaoBias:      f32,
//   temporalAlpha: f32,  // 1 on the first frame, then 0.1; always 1 on low spec
//   pad:           f32,
// }
// Textures: depth, gAlbedo, the previous frame's AO + samplers.
//
// SSAO blur pass has no uniforms — resolution, near and far live in group 0.

// Bloom extract
// struct BloomExtractUniforms {
//   threshold: f32,
//   pad:       vec3f,
// }
// Struct 16 bytes, buffer 32.

// Bloom down / up — one buffer per mip level, sized UNIFORM_BYTES.bloomMip
// struct BloomDownUniforms {
//   halfTexel: vec2f,   // 0.5 / source mip size
//   pad:       vec2f,
// }

// God rays pass
// struct GodRayUniforms {
//   sunScreenPos:    vec2f,
//   godRayIntensity: f32,
//   sunVisible:      f32,
//   godRaySteps:     u32,
//   shadowEnabled:   f32,   // 0 on low spec: no dynamic shadow-map sampling
//   pad:             vec2f,
// }
// Struct 32 bytes, buffer 48. Textures: scene, depth, shadowMap, cloudShadow.

// Depth of field (shared by the CoC and blur passes)
// struct DofUniforms {
//   near:          f32,
//   far:           f32,
//   depthOfField:  f32,
//   dofFocusNear:  f32,
//   dofFocusFar:   f32,
//   dofBlurNear:   f32,
//   dofBlurFar:    f32,
//   ssaoIntensity: f32,
// }

// Fog — bound by the fog march pass (binding 0) and the post-process pass (binding 13)
// struct FogUniforms {
//   fogColor:           vec3f,             // offset   0
//   fogDensity:         f32,               // offset  12
//   fogHeightFalloff:   f32,               // offset  16
//   fogIntensity:       f32,               // offset  20
//   fogQuality:         f32,               // offset  24
//   fogSteps:           u32,               // offset  28
//   fogWindDir:         vec2f,             // offset  32
//   fogWindStrength:    f32,               // offset  40
//   fireflyCount:       u32,               // offset  44
//   fireflyFactor:      f32,               // offset  48
//   fireflyLightRadius: f32,               // offset  52
//   fogTargetSize:      vec2f,             // offset  56: half-res fog march target (px)
//   fireflyData:        array<vec4f, 32>,  // offset  64: xyz position, w brightness
//   bikePos:            vec4f,             // offset 576: xyz headlight, w reach (0 = off)
//   bikeColor:          vec4f,             // offset 592: rgb beam, w scatter intensity
//   bikeDir:            vec4f,             // offset 608: xyz beam axis, w cos(half-angle)
// }
// When no fireflies are lit the renderer writes only bytes 0–64 and 576–624,
// skipping the 512-byte firefly array.

// Burst lights (fireworks) — bound by the sky, the fog march and the event's own
// passes. Filled by event modules through burst-lights.js.
// struct BurstLight {
//   pos:    vec3f,
//   radius: f32,
//   color:  vec3f,   // irradiance at 100 wu
//   pad:    f32,
// }                  // 32 bytes
// struct BurstLights {
//   count:  u32,                   // offset  0
//   haze:   f32,                   // offset  4
//   pad:    vec2f,                 // offset  8
//   lights: array<BurstLight, 8>,  // offset 16
// }
// Struct and buffer 272 bytes, written only while something burns.

// Post-process pass
// struct PostProcessUniforms {
//   fogColor:            vec3f,             // offset   0
//   depthOfField:        f32,               // offset  12
//   cgLift:              vec3f,             // offset  16
//   enableFXAA:          f32,               // offset  28
//   sunScreenPos:        vec2f,             // offset  32  ((2,2) = sun behind camera)
//   dofFocusNear:        f32,               // offset  40
//   dofFocusFar:         f32,               // offset  44
//   dofBlurNear:         f32,               // offset  48
//   dofBlurFar:          f32,               // offset  52
//   bloomIntensity:      f32,               // offset  56  (0 when the pass is skipped)
//   godRayIntensity:     f32,               // offset  60  (0 when the pass is skipped)
//   ssaoIntensity:       f32,               // offset  64  (0 when the pass is skipped)
//   chromaticAberration: f32,               // offset  68
//   cgExposure:          f32,               // offset  72
//   cgContrast:          f32,               // offset  76
//   cgSaturation:        f32,               // offset  80
//   lensFlareIntensity:  f32,               // offset  84
//   grainStrength:       f32,               // offset  88
//   vignetteStrength:    f32,               // offset  92
//   rainIntensity:       f32,               // offset  96
//   rainbowIntensity:    f32,               // offset 100
//   lensDirtIntensity:   f32,               // offset 104
//   sunOcclusion:        f32,               // offset 108: cloud × mountain cover of the sun
//   bikeParams:          vec4f,             // offset 112: x count, y glow, z flare
//   bikePos:             array<vec4f, 2>,   // offset 128: xyz world position per lamp
//   bikeColor:           array<vec4f, 2>,   // offset 160: rgb radiant colour per lamp
//   fade:                f32,               // offset 192: final multiply, 0 = black (intro fades)
//   holdMix:             f32,               // offset 196: weight of the frozen dissolve frame
//   snowExtinction:      f32,               // offset 200: 1/wu, falling-snow visibility veil
//   snowCeiling:         f32,               // offset 204: wu, cloud base (sky-ray path length)
//   snowVeilColor:       vec3f,             // offset 208: light scattered by the flakes
// }
// Struct 224 bytes, buffer 256. Textures: scene, depth, bloom, godRay, ssao,
// gAlbedo, 3D noise, dofBlur, hold frame + samplers, plus the fog uniform at binding 13.

// Cloud shadow bake (its own group 0 — the bake runs before frame uniforms bind)
// struct CloudShadowBakeUniforms {
//   sunDirection:  vec3f,
//   cloudBase:     f32,
//   cloudCoverage: f32,
//   windStrength:  f32,
//   windDirection: vec2f,
//   time:          f32,
//   pad:           vec3f,
// }

// GROUP 3: Per-object uniforms
// ############################
//
// struct ObjectUniforms {
//   modelMatrix: mat4x4f,
// }
//
// Used by text and bike, in both the G-buffer and shadow passes. Grass, ground,
// sky and the sprite effects place their instances in world space directly.

// Buffer sizes
// ############
//
// Allocated by Renderer#createUniforms(); each name maps to one UniformBuffer
// (GPU buffer plus host staging). Layouts are documented above in this order.

export const UNIFORM_BYTES = {
  frame: 640,
  textObject: 64,
  bikeObject: 64,
  cloudShadow: 64,
  shadow: 32,
  grass: 32,
  flower: 32,
  ground: 16,
  bird: 32,
  deferredLighting: 80,
  fireflyLights: 528,
  bikeLights: 112,
  sky: 208,
  rain: 32,
  particle: 32,
  dust: 32,
  snow: 208,
  fireflySprite: 32,
  fly: 32,
  bee: 32,
  ssao: 16,
  bloomExtract: 32,
  godRay: 48,
  dof: 32,
  fog: 624,
  burstLights: 272,
  postprocess: 256,
}

// One per bloom mip level, so each step carries its own source half-texel.
export const BLOOM_MIP_UNIFORM_BYTES = 16
