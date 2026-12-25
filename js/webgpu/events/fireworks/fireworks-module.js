// Fireworks
// #########
//
// Event module: fireworks over the valley, after dark. The calendar events extend
// it or hold one, and hand it their programme (see show.js). show.js decides what
// is fired, shells.js what it looks like; this module turns the live shells into
// draws and into light:
//
//   stars and tails   instanced ribbons and sprites, flown on the GPU
//   smoke             ray-marched puffs, lit by every burst around them
//   burst lights      a flash and a coloured glow per shell, written to
//                     ctx.burstLights for the sky, clouds, fog and snow, and cast
//                     on the meadow and the letters by a deferred pass
//   shadows           one small shadow map per light. A burst does not move and
//                     neither do the letters, so each is rendered once, when its
//                     shell breaks, and kept for as long as it burns.

import SHADERS from "wgsl-shaders-bundle.js"
import { EventModule } from "../event-module.js"
import {
  SCENE_FORMAT,
  DEPTH_TEST_ONLY,
  DEPTH_IGNORE,
  ADDITIVE_BLEND,
  PREMULTIPLIED_BLEND,
} from "../../gpu-pipelines.js"
import { MAX_BURST_LIGHTS } from "../../burst-lights.js"
import { UNIFORM_BYTES } from "../../uniform-catalog.js"
import { lookAtMatrix, multiplyMM, perspectiveMatrixWebGPU, smoothstep2 } from "../../../shared/math-utils.js"
import S from "../../../shared/settings.js"
import { FireworksShow, MAX_LAYERS } from "./show.js"

const MS_TO_SEC = 0.001
const MAX_STEP_SEC = 0.1
const SPARK_FRINGING = 0.3

// Instances of a layer start at its index times this; the shader divides it out.
const LAYER_STRIDE_STARS = 1024
const LAYER_FLOATS = 36
const STAR_SHARE = S.lowSpec ? 0.55 : 1
const TAIL_SEGMENTS = S.lowSpec ? 8 : 16
const TAIL_VERTICES = 2 * (TAIL_SEGMENTS + 1)
const STAR_UNIFORM_BYTES = 48

const MAX_PUFFS = S.lowSpec ? 6 : 16
const PUFF_FLOATS = 8
const SMOKE_STEPS = S.lowSpec ? 4 : 8
const SMOKE_LIFE_SEC = 16

// Fades the show in between the sun's elevation sines of −3° and −6°.
const DUSK_SUN_Y = -0.05
const DARK_SUN_Y = -0.1

// Irradiance at 100 wu from a shell of the reference radius.
const LIGHT_REFERENCE_RADIUS_WU = 40
const FLASH_IRRADIANCE = 3.2
const FLASH_DECAY_SEC = 0.085
const GLOW_IRRADIANCE = 1.6
const FLASH_COLOR = [1, 0.93, 0.82]
// Hard full-field flashes are softened for visitors who asked for less motion.
const REDUCED_MOTION_FLASH = 0.2

// Shadow maps cover the lettering and the bike, the only tall casters.
const SHADOW_MAP_SIZE = S.lowSpec ? 512 : 1024
const LETTERING_CENTER = [-11, 2, 6.4]
const CASTER_HALF_WIDTH_WU = 14
const CASTER_HALF_HEIGHT_WU = 8
const FRAME_LIGHT_MATRIX_OFFSET_BYTES = 448
const FRAME_SLOT_BYTES = 768 // UNIFORM_BYTES.frame, rounded up to the 256-byte offset alignment

const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b

// The matrix through which a point light at `pos` sees the lettering.
function shadowMatrix(pos) {
  const distance = Math.hypot(...pos.map((v, axis) => v - LETTERING_CENTER[axis]))
  const fovRad = 2 * Math.atan(CASTER_HALF_HEIGHT_WU / distance)
  const near = Math.max(1, distance - 2 * CASTER_HALF_WIDTH_WU)
  const projection = perspectiveMatrixWebGPU(fovRad, CASTER_HALF_WIDTH_WU / CASTER_HALF_HEIGHT_WU, near, distance + 40)
  return new Float32Array(multiplyMM(projection, lookAtMatrix(pos, LETTERING_CENTER, [0, 1, 0])))
}

export class FireworksModule extends EventModule {
  #programme
  #device = null
  #show = null
  #drawStaticCasters = null
  #reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")

  // Stars
  #layerData = new Float32Array(MAX_LAYERS * LAYER_FLOATS)
  #layerBuffer = null
  #starData = new Float32Array(STAR_UNIFORM_BYTES / 4)
  #starUniforms = null
  #starBindGroup = null
  #tailPipeline = null
  #headPipeline = null

  // Smoke
  #puffs = []
  #puffData = new Float32Array(MAX_PUFFS * PUFF_FLOATS)
  #puffBuffer = null
  #smokeBindGroup = null
  #smokePipeline = null

  // Light
  #slots = Array.from({ length: MAX_BURST_LIGHTS }, () => null) // slot → burst
  #slotLuminance = new Float32Array(MAX_BURST_LIGHTS)
  #isLit = false
  #lightsLayout = null
  #lightsPipeline = null
  #lightsBindGroup = null
  #lightsBindGroupTargets = null

  // Shadows
  #staleShadowSlots = new Set()
  #shadowTexture = null
  #shadowLayerViews = []
  #shadowMatrixBuffer = null
  #shadowFrameBuffer = null
  #shadowFrameBindGroups = []
  #shadowSampler = null
  #burstLightsBuffer = null

  constructor(programme) {
    super()
    this.#programme = programme
  }

  async init(gpu, renderAPI) {
    const device = (this.#device = gpu.device)
    this.#show = new FireworksShow(this.#programme, [...renderAPI.viewerPos], LETTERING_CENTER)
    this.#drawStaticCasters = renderAPI.drawStaticCasters
    this.#burstLightsBuffer = renderAPI.burstLightsBuffer

    const { COPY_DST, STORAGE, UNIFORM } = GPUBufferUsage
    this.#layerBuffer = gpu.createBuffer(this.#layerData.byteLength, STORAGE | COPY_DST)
    this.#puffBuffer = gpu.createBuffer(this.#puffData.byteLength, STORAGE | COPY_DST)
    this.#starUniforms = gpu.createBuffer(STAR_UNIFORM_BYTES, UNIFORM | COPY_DST)
    this.#createShadowMaps(renderAPI.frameBindGroupLayout)
    await this.#createPipelines(renderAPI)
  }

  #createShadowMaps(frameLayout) {
    const device = this.#device
    this.#shadowTexture = device.createTexture({
      label: "burst shadows",
      size: [SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, MAX_BURST_LIGHTS],
      format: "depth32float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    })
    this.#shadowSampler = device.createSampler({
      label: "burst shadow compare",
      compare: "less-equal",
      magFilter: "linear",
      minFilter: "linear",
    })
    const usage = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    this.#shadowMatrixBuffer = device.createBuffer({
      label: "burst shadow matrices",
      size: MAX_BURST_LIGHTS * 64,
      usage,
    })
    // The caster pipelines take their light matrix from the frame uniforms, so
    // each slot gets a frame block of its own with only that field filled in.
    this.#shadowFrameBuffer = device.createBuffer({ label: "burst shadow frames", size: MAX_BURST_LIGHTS * FRAME_SLOT_BYTES, usage }) // prettier-ignore
    for (let slot = 0; slot < MAX_BURST_LIGHTS; slot++) {
      this.#shadowLayerViews.push(
        this.#shadowTexture.createView({ dimension: "2d", baseArrayLayer: slot, arrayLayerCount: 1 })
      )
      const resource = { buffer: this.#shadowFrameBuffer, offset: slot * FRAME_SLOT_BYTES, size: UNIFORM_BYTES.frame }
      this.#shadowFrameBindGroups.push(
        device.createBindGroup({
          label: "burst shadow frame",
          layout: frameLayout,
          entries: [{ binding: 0, resource }],
        })
      )
    }
  }

  async #createPipelines({ frameBindGroupLayout, noiseView, noiseSampler }) {
    const device = this.#device
    const V = GPUShaderStage.VERTEX
    const F = GPUShaderStage.FRAGMENT
    const bindLayout = (label, entries) =>
      device.createBindGroupLayout({ label, entries: entries.map((entry, binding) => ({ binding, ...entry })) })
    const uniform = visibility => ({ visibility, buffer: { type: "uniform" } })
    const storage = visibility => ({ visibility, buffer: { type: "read-only-storage" } })
    const texture = (sampleType, viewDimension = "2d") => ({ visibility: F, texture: { sampleType, viewDimension } })

    const starLayout = bindLayout("firework stars", [uniform(V | F), storage(V)])
    const smokeLayout = bindLayout("firework smoke", [uniform(V | F), storage(V), uniform(F), texture("float", "3d"), { visibility: F, sampler: {} }]) // prettier-ignore
    this.#lightsLayout = bindLayout("burst lights", [
      uniform(F),
      texture("float"),
      texture("float"),
      texture("unfilterable-float"),
      uniform(F),
      texture("depth", "2d-array"),
      { visibility: F, sampler: { type: "comparison" } },
    ])

    const bindGroup = (layout, resources) =>
      device.createBindGroup({ layout, entries: resources.map((resource, binding) => ({ binding, resource })) })
    const starUniforms = { buffer: this.#starUniforms }
    this.#starBindGroup = bindGroup(starLayout, [starUniforms, { buffer: this.#layerBuffer }])
    this.#smokeBindGroup = bindGroup(smokeLayout, [starUniforms, { buffer: this.#puffBuffer }, { buffer: this.#burstLightsBuffer }, noiseView, noiseSampler]) // prettier-ignore

    const module = name => device.createShaderModule({ label: name, code: SHADERS[name] })
    const starModule = module("firework.wgsl")
    const smokeModule = module("firework-smoke.wgsl")
    const lightsModule = module("burst-lights.wgsl")
    const pipeline = (label, shader, stage, layout, blend, depthStencil, topology, constants) =>
      device.createRenderPipelineAsync({
        label,
        layout: device.createPipelineLayout({ bindGroupLayouts: [frameBindGroupLayout, layout] }),
        vertex: { module: shader, entryPoint: `${stage}Vertex` },
        fragment: {
          module: shader,
          entryPoint: `${stage}Fragment`,
          targets: [{ format: SCENE_FORMAT, blend }],
          constants,
        },
        depthStencil,
        primitive: { topology },
      })
    ;[this.#tailPipeline, this.#headPipeline, this.#smokePipeline, this.#lightsPipeline] = await Promise.all([
      pipeline("firework tails", starModule, "tail", starLayout, ADDITIVE_BLEND, DEPTH_TEST_ONLY, "triangle-strip"),
      pipeline("firework heads", starModule, "head", starLayout, ADDITIVE_BLEND, DEPTH_TEST_ONLY, "triangle-strip"),
      pipeline("firework smoke", smokeModule, "smoke", smokeLayout, PREMULTIPLIED_BLEND, DEPTH_TEST_ONLY, "triangle-strip", { SMOKE_STEPS }), // prettier-ignore
      pipeline("burst lights", lightsModule, "lights", this.#lightsLayout, ADDITIVE_BLEND, DEPTH_IGNORE, "triangle-list"), // prettier-ignore
    ])
  }

  // Per frame
  // #########

  update(simDeltaTimeMs, ctx, timeInfo, windUniforms) {
    // Real time: a day racing by in the intro must not fast-forward the shells.
    const dtSec = Math.min(ctx.deltaTime * MS_TO_SEC, MAX_STEP_SEC)
    const darkness = 1 - smoothstep2(DARK_SUN_Y, DUSK_SUN_Y, timeInfo.sunPosition.y)
    this.#show.update(dtSec, new Date(), timeInfo.timeOfDay, timeInfo.fireworkRate * darkness)

    // Colour fringing pulls sparks, unlike anything else in the scene, apart into
    // red and blue pairs.
    timeInfo.chromaticAberration *= SPARK_FRINGING

    const windSpeed = 6 * windUniforms.windStrength
    const wind = [windUniforms.windDirection[0] * windSpeed, windUniforms.windDirection[1] * windSpeed]
    this.#updateLights(ctx, timeInfo)
    this.#updateSmoke(dtSec, wind)
    if (this.#show.layers.length === 0 && this.#puffs.length === 0) return
    this.#writeStarUniforms(ctx, timeInfo, wind)
    this.#writeLayers(ctx)
    this.#writePuffs(ctx)
  }

  #writeStarUniforms(ctx, timeInfo, wind) {
    this.#starData.set([
      wind[0],
      wind[1],
      timeInfo.fireworkBrightness,
      timeInfo.fireworkTrails,
      timeInfo.fireworkSmoke,
      TAIL_SEGMENTS,
      LAYER_STRIDE_STARS,
      0,
      ...["r", "g", "b"].map(c => 0.3 * timeInfo.zenithColor[c] + 0.25 * timeInfo.horizonColor[c]),
    ])
    ctx.queue.writeBuffer(this.#starUniforms, 0, this.#starData)
  }

  // struct Layer in firework.wgsl.
  #writeLayers(ctx) {
    const f = this.#layerData
    const { layers } = this.#show
    layers.forEach((it, i) => {
      const o = i * LAYER_FLOATS
      const velocity = it.velocity ?? [0, 0, 0]
      const endColor = it.endColor ?? it.color
      f.set(it.origin, o)
      f[o + 3] = it.ageSec
      f.set(velocity, o + 4)
      f[o + 7] = it.speed
      f[o + 8] = it.dragPerSec
      f[o + 9] = it.burnSec
      f[o + 10] = it.tailSec
      f[o + 11] = it.tailWidthWu
      f.set(it.color, o + 12)
      f[o + 15] = it.colorChangeAt
      f.set(endColor, o + 16)
      f[o + 19] = it.headGain
      f.set(it.tailColor, o + 20)
      f[o + 23] = it.tailGain
      f.set(it.axis, o + 24)
      f[o + 27] = it.coneRad
      f[o + 28] = it.pattern
      f[o + 29] = this.#starCount(it)
      f[o + 30] = it.seed
      f[o + 31] = it.headSizeWu
      f[o + 32] = it.speedJitter
      f[o + 33] = it.burnJitter
      f[o + 34] = it.glitter
      // Exclusive styles share a slot: strobe in (0, 1], crackle in (1, 2], split above.
      f[o + 35] = it.splitAt > 0 ? 2 + it.splitAt : it.crackle > 0 ? 1 + it.crackle : it.strobe
    })
    if (layers.length > 0) ctx.queue.writeBuffer(this.#layerBuffer, 0, f, 0, layers.length * LAYER_FLOATS)
  }

  #starCount({ starCount, splitAt }) {
    const count = Math.ceil(starCount * STAR_SHARE)
    return splitAt > 0 ? Math.ceil(count / 4) * 4 : count // whole crosses
  }

  // Light
  // #####

  #updateLights(ctx, timeInfo) {
    const { burstLights } = ctx
    burstLights.clear()
    burstLights.haze = timeInfo.fireworkHaze
    const flashScale = timeInfo.fireworkFlash * (this.#reducedMotion.matches ? REDUCED_MOTION_FLASH : 1)
    this.#isLit = false
    for (let slot = 0; slot < MAX_BURST_LIGHTS; slot++) {
      if (this.#slots[slot]?.ageSec >= this.#slots[slot]?.lifeSec) this.#slots[slot] = null
      this.#slotLuminance[slot] = 0
    }
    for (const burst of this.#show.bursts) {
      if (burst.ageSec < 0) continue
      const color = this.#burstColor(burst, flashScale, timeInfo.fireworkLightCast)
      const slot = this.#slotFor(burst, luminance(color))
      if (slot < 0) continue
      this.#slotLuminance[slot] = luminance(color)
      // The ball of stars grows to its full size within the first second.
      const radiusWu = burst.radiusWu * (0.1 + 0.9 * (1 - Math.exp(-2 * burst.ageSec)))
      burstLights.setLight(slot, burst.origin, radiusWu, ...color)
      this.#isLit = true
    }
  }

  // The bursting charge is a white flash gone within a few frames; the stars
  // take over in their own colour, change with it and burn out.
  #burstColor({ ageSec, radiusWu, light, seed }, flashScale, castScale) {
    const size = (radiusWu / LIGHT_REFERENCE_RADIUS_WU) ** 2
    const flash = FLASH_IRRADIANCE * light.flash * flashScale * Math.exp(-ageSec / FLASH_DECAY_SEC)
    const burnt = ageSec / light.burnSec
    const envelope = (1 - Math.exp(-ageSec / 0.05)) * (1 - 0.35 * smoothstep2(0.1, 0.7, burnt)) * (1 - smoothstep2(0.75, 1.1, burnt)) // prettier-ignore
    // Hundreds of independent flames: a slight tremble, violent once they crackle.
    const crackling = light.crackle * smoothstep2(0.55, 0.75, burnt)
    const tremble = 1 + (0.06 + 0.5 * crackling) * Math.sin(ageSec * 61 + seed) * Math.sin(ageSec * 37 + 2 * seed)
    const glow = GLOW_IRRADIANCE * light.gain * envelope * tremble
    const change = light.endColor ? smoothstep2(light.colorChangeAt - 0.06, light.colorChangeAt + 0.06, burnt) : 0
    return FLASH_COLOR.map((white, channel) => {
      const start = light.color[channel]
      const star = start + ((light.endColor?.[channel] ?? start) - start) * change
      return size * castScale * (flash * white + glow * star)
    })
  }

  // A burst keeps its slot, and with it its shadow map, until it is out. When all
  // are taken a new one may only displace a light it clearly outshines.
  #slotFor(burst, brightness) {
    if (this.#slots[burst.slot] === burst) return burst.slot
    let slot = this.#slots.indexOf(null)
    if (slot < 0) {
      slot = this.#slotLuminance.reduce((dimmest, lum, i, all) => (lum < all[dimmest] ? i : dimmest), 0)
      if (this.#slotLuminance[slot] * 4 > brightness) return -1
    }
    this.#slots[slot] = burst
    burst.slot = slot
    const matrix = shadowMatrix(burst.origin)
    const { queue } = this.#device
    queue.writeBuffer(this.#shadowMatrixBuffer, slot * 64, matrix)
    queue.writeBuffer(this.#shadowFrameBuffer, slot * FRAME_SLOT_BYTES + FRAME_LIGHT_MATRIX_OFFSET_BYTES, matrix)
    this.#staleShadowSlots.add(slot)
    return slot
  }

  renderPrepasses(encoder) {
    for (const slot of this.#staleShadowSlots) {
      const pass = encoder.beginRenderPass({
        label: "burst shadow",
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.#shadowLayerViews[slot],
          depthClearValue: 1,
          depthLoadOp: "clear",
          depthStoreOp: "store",
        },
      })
      pass.setBindGroup(0, this.#shadowFrameBindGroups[slot])
      this.#drawStaticCasters(pass)
      pass.end()
    }
    this.#staleShadowSlots.clear()
  }

  // Smoke
  // #####

  #updateSmoke(dtSec, wind) {
    for (const burst of this.#show.bursts) {
      if (burst.hasSmoked || burst.ageSec < 0) continue
      burst.hasSmoked = true
      if (this.#puffs.length === MAX_PUFFS) this.#puffs.shift()
      this.#puffs.push({ pos: [...burst.origin], radiusWu: burst.radiusWu, ageSec: 0, seed: burst.seed })
    }
    for (const puff of this.#puffs) {
      puff.ageSec += dtSec
      puff.pos[0] += wind[0] * dtSec
      puff.pos[2] += wind[1] * dtSec
      puff.pos[1] -= 0.35 * dtSec
    }
    while (this.#puffs[0]?.ageSec > SMOKE_LIFE_SEC) this.#puffs.shift()
  }

  #writePuffs(ctx) {
    this.#puffs.forEach(({ pos, radiusWu, ageSec, seed }, i) => {
      const o = i * PUFF_FLOATS
      this.#puffData.set(pos, o)
      // Thrown out by the charge, then spreading as √t like any diffusing cloud.
      this.#puffData[o + 3] = radiusWu * (0.42 * (1 - Math.exp(-3 * ageSec)) + 0.16 * Math.sqrt(ageSec))
      this.#puffData[o + 4] = smoothstep2(0, 0.7, ageSec) * (1 - smoothstep2(0.25, 1, ageSec / SMOKE_LIFE_SEC))
      this.#puffData[o + 5] = seed
    })
    if (this.#puffs.length > 0) {
      ctx.queue.writeBuffer(this.#puffBuffer, 0, this.#puffData, 0, this.#puffs.length * PUFF_FLOATS)
    }
  }

  // Draws
  // #####

  renderDeferredLights(pass, ctx, renderTargets) {
    if (!this.#isLit || !renderTargets) return
    if (this.#lightsBindGroupTargets !== renderTargets) {
      const resources = [
        { buffer: this.#burstLightsBuffer },
        renderTargets.gAlbedo.view,
        renderTargets.gNormal.view,
        renderTargets.gDepth.view,
        { buffer: this.#shadowMatrixBuffer },
        this.#shadowTexture.createView({ dimension: "2d-array" }),
        this.#shadowSampler,
      ]
      this.#lightsBindGroup = this.#device.createBindGroup({
        label: "burst lights",
        layout: this.#lightsLayout,
        entries: resources.map((resource, binding) => ({ binding, resource })),
      })
      this.#lightsBindGroupTargets = renderTargets
    }
    pass.setPipeline(this.#lightsPipeline)
    pass.setBindGroup(1, this.#lightsBindGroup)
    pass.draw(3)
  }

  renderForward(pass) {
    if (this.#puffs.length > 0) {
      pass.setPipeline(this.#smokePipeline)
      pass.setBindGroup(1, this.#smokeBindGroup)
      pass.draw(4, this.#puffs.length)
    }
    const { layers } = this.#show
    if (layers.length === 0) return
    pass.setBindGroup(1, this.#starBindGroup)
    for (const [pipeline, vertexCount] of [
      [this.#tailPipeline, TAIL_VERTICES],
      [this.#headPipeline, 4],
    ]) {
      pass.setPipeline(pipeline)
      layers.forEach((layer, i) => {
        if (layer.ageSec > 0) pass.draw(vertexCount, this.#starCount(layer), 0, i * LAYER_STRIDE_STARS)
      })
    }
  }

  dispose() {
    this.#layerBuffer?.destroy()
    this.#puffBuffer?.destroy()
    this.#starUniforms?.destroy()
    this.#shadowTexture?.destroy()
    this.#shadowMatrixBuffer?.destroy()
    this.#shadowFrameBuffer?.destroy()
  }
}
