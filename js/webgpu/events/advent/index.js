// Advent
// ######
//
// Calendar event module: active 1–26 December. A fir garland with warm bulbs,
// baubles and velvet bows swagged across the lettering, and the four Advent
// candles on the letter caps; their lighting (and burn-down) follows this
// year's Advent Sundays.
// whose candles are lit (and burned down) to match this year's Advent Sundays.
//
// Draws: one static mesh into the G-buffer and shadow map, the bulbs and
// flames as forward HDR sprites, and their light on the scene as a scissored
// fullscreen deferred pass.

import SHADERS from "wgsl-shaders-bundle.js"
import { EventModule } from "../event-module.js"
import { MRT_TARGETS, SCENE_FORMAT, DEPTH_WRITE, DEPTH_WRITE_SHADOW, ADDITIVE_BLEND, DEPTH_TEST_ONLY } from "../../gpu-pipelines.js" // prettier-ignore
import { reportError } from "../../webgpu-errors.js"
import S from "../../../shared/settings.js"
import { adventCandles } from "./advent-calendar.js"
import { VERTEX_STRIDE_BYTES } from "./mesh-builder.js"

const MAX_LIGHTS = 32
const LIGHT_UNIFORM_BYTES = 16 + MAX_LIGHTS * 32
const SPRITE_FLOATS = 12 // posRadius, colorSeed, state
const FLAME_HALF_WIDTH_WU = 0.055
const KIND_BULB = 0
const KIND_FLAME = 1

// Radiant intensity per bulb and per flame, before the master controls.
const BULB_LIGHT_INTENSITY = 0.55
const FLAME_LIGHT_INTENSITY = 4.5
const FLAME_REACH_SCALE = 1.6

// 1D value noise with a quintic fade — smooth flicker without the periodicity
// a sum of sines shows over a few seconds.
const hash = n => {
  const s = Math.sin(n * 127.1) * 43758.5453
  return s - Math.floor(s)
}
const valueNoise = x => {
  const i = Math.floor(x)
  const f = x - i
  const fade = f * f * f * (f * (f * 6 - 15) + 10)
  return hash(i) * (1 - fade) + hash(i + 1) * fade
}

function buildInWorker(request) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../../../worker/advent-decorations.js", import.meta.url), { type: "module" })
    const settle = (settler, value) => {
      worker.terminate()
      settler(value)
    }
    worker.onmessage = ({ data }) =>
      data.error ? settle(reject, new Error(data.error)) : settle(resolve, data.decorations)
    worker.onerror = event => settle(reject, new Error(event.message))
    worker.postMessage(request)
  })
}

function boundsOf(points) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const p of points) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], p[axis])
      max[axis] = Math.max(max[axis], p[axis])
    }
  }
  return { min, max }
}

// Pixel rectangle covering a world-space box grown by `padWu`, or null when it
// is off screen. A corner behind the eye falls back to the full viewport.
function screenRect(ctx, { min, max }, padWu) {
  const vp = ctx.viewProjectionMatrix
  if (!vp) return null
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (let corner = 0; corner < 8; corner++) {
    const x = corner & 1 ? max[0] + padWu : min[0] - padWu
    const y = corner & 2 ? max[1] + padWu : min[1] - padWu
    const z = corner & 4 ? max[2] + padWu : min[2] - padWu
    const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15]
    if (w <= 1e-3) return { x: 0, y: 0, width: ctx.width, height: ctx.height }
    const ndcX = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / w
    const ndcY = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / w
    x0 = Math.min(x0, ndcX)
    x1 = Math.max(x1, ndcX)
    y0 = Math.min(y0, ndcY)
    y1 = Math.max(y1, ndcY)
  }
  const clampPx = (v, size) => Math.max(0, Math.min(size, Math.floor(v)))
  const left = clampPx(((x0 + 1) / 2) * ctx.width, ctx.width)
  const right = clampPx(((x1 + 1) / 2) * ctx.width + 1, ctx.width)
  const top = clampPx(((1 - y1) / 2) * ctx.height, ctx.height)
  const bottom = clampPx(((1 - y0) / 2) * ctx.height + 1, ctx.height)
  if (right <= left || bottom <= top) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export default class AdventModule extends EventModule {
  #meshVertexBuffer = null
  #meshIndexBuffer = null
  #meshIndexCount = 0
  #spriteBuffer = null
  #spriteData = null
  #bulbCount = 0
  #flames = []
  #garlandLights = []
  #collarLights = []
  #garlandBounds = null
  #candleBounds = null
  #glowUniformBuffer = null
  #glowData = new Float32Array(4)
  #lightUniformBuffer = null
  #lightData = new ArrayBuffer(LIGHT_UNIFORM_BYTES)
  #lightF32 = new Float32Array(this.#lightData)
  #lightU32 = new Uint32Array(this.#lightData)

  #meshPipeline = null
  #shadowPipeline = null
  #glowPipeline = null
  #lightsPipeline = null
  #lightsLayout = null
  #glowBindGroup = null
  #lightsBindGroup = null
  #lightsBindGroupTargets = null
  #device = null
  #scissors = [null, null]

  get #ready() {
    return Boolean(this.#meshVertexBuffer && this.#meshPipeline)
  }

  async init(gpu, renderAPI) {
    const device = gpu.device
    this.#device = device
    const { frameBindGroupLayout, textModelMatrix, viewerPos } = renderAPI

    // The geometry streams in from a worker while the pipelines compile; the
    // scene starts without waiting for it and the decorations appear once built.
    buildInWorker({
      modelUrl: S.model,
      textModelMatrix,
      viewerPos,
      candles: adventCandles(new Date()),
      lowSpec: S.lowSpec,
    })
      .then(decorations => this.#upload(gpu, decorations))
      .catch(error => reportError("advent-decorations", error))

    const U = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    this.#glowUniformBuffer = gpu.createBuffer(16, U)
    this.#lightUniformBuffer = gpu.createBuffer(LIGHT_UNIFORM_BYTES, U)

    const F = GPUShaderStage.FRAGMENT
    const VF = GPUShaderStage.VERTEX | F
    const glowLayout = device.createBindGroupLayout({
      label: "advent glow",
      entries: [{ binding: 0, visibility: VF, buffer: { type: "uniform" } }],
    })
    const gTexture = (binding, sampleType = "float") => ({ binding, visibility: F, texture: { sampleType } })
    this.#lightsLayout = device.createBindGroupLayout({
      label: "advent lights",
      entries: [
        { binding: 0, visibility: VF, buffer: { type: "uniform" } },
        gTexture(1),
        gTexture(2),
        gTexture(3, "unfilterable-float"),
      ],
    })
    this.#glowBindGroup = device.createBindGroup({
      label: "advent glow",
      layout: glowLayout,
      entries: [{ binding: 0, resource: { buffer: this.#glowUniformBuffer } }],
    })

    const layout = (...groups) => device.createPipelineLayout({ bindGroupLayouts: groups })
    const module = name => device.createShaderModule({ label: name, code: SHADERS[name] })
    const meshModule = module("advent-mesh.wgsl")
    const glowModule = module("advent-glow.wgsl")
    const lightsModule = module("advent-lights.wgsl")
    const MESH_BUFFERS = [
      {
        arrayStride: VERTEX_STRIDE_BYTES,
        attributes: [
          { shaderLocation: 0, offset: 0, format: "float32x3" },
          { shaderLocation: 1, offset: 12, format: "snorm8x4" },
          { shaderLocation: 2, offset: 16, format: "unorm8x4" },
        ],
      },
    ]
    const SHADOW_BUFFERS = [
      { arrayStride: VERTEX_STRIDE_BYTES, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
    ]
    const SPRITE_BUFFERS = [
      {
        arrayStride: SPRITE_FLOATS * 4,
        stepMode: "instance",
        attributes: [0, 1, 2].map(i => ({ shaderLocation: i, offset: i * 16, format: "float32x4" })),
      },
    ]
    const additiveScene = [{ format: SCENE_FORMAT, blend: ADDITIVE_BLEND }]
    const doubleSided = { topology: "triangle-list", cullMode: "none" }

    // Compiled in parallel off the GPU process's main thread (see createAllPipelines).
    ;[this.#meshPipeline, this.#shadowPipeline, this.#glowPipeline, this.#lightsPipeline] = await Promise.all([
      device.createRenderPipelineAsync({
        label: "advent-mesh",
        layout: layout(frameBindGroupLayout),
        vertex: { module: meshModule, entryPoint: "vertexMain", buffers: MESH_BUFFERS },
        fragment: { module: meshModule, entryPoint: "fragmentMain", targets: MRT_TARGETS },
        depthStencil: DEPTH_WRITE,
        primitive: doubleSided,
      }),
      device.createRenderPipelineAsync({
        label: "advent-shadow",
        layout: layout(frameBindGroupLayout),
        vertex: { module: meshModule, entryPoint: "shadowVertexMain", buffers: SHADOW_BUFFERS },
        fragment: { module: meshModule, entryPoint: "shadowFragmentMain", targets: [] },
        depthStencil: DEPTH_WRITE_SHADOW,
        primitive: doubleSided,
      }),
      device.createRenderPipelineAsync({
        label: "advent-glow",
        layout: layout(frameBindGroupLayout, glowLayout),
        vertex: { module: glowModule, entryPoint: "vertexMain", buffers: SPRITE_BUFFERS },
        fragment: { module: glowModule, entryPoint: "fragmentMain", targets: additiveScene },
        depthStencil: DEPTH_TEST_ONLY,
        primitive: { topology: "triangle-strip" },
      }),
      device.createRenderPipelineAsync({
        label: "advent-lights",
        layout: layout(frameBindGroupLayout, this.#lightsLayout),
        vertex: { module: lightsModule, entryPoint: "vertexMain" },
        fragment: { module: lightsModule, entryPoint: "fragmentMain", targets: additiveScene },
        depthStencil: { format: "depth24plus", depthWriteEnabled: false, depthCompare: "always" },
      }),
    ])
  }

  #upload(gpu, decorations) {
    const { garland, candles } = decorations
    const bulbs = [...garland.bulbs, ...candles.bulbs]
    this.#flames = candles.flames
    this.#garlandLights = garland.lights
    this.#collarLights = candles.lights
    this.#garlandBounds = boundsOf(garland.bulbs.map(bulb => bulb.pos))
    this.#candleBounds = boundsOf([...candles.bulbs, ...candles.flames].map(source => source.pos))
    this.#bulbCount = bulbs.length
    this.#spriteData = this.#packSprites(bulbs, candles.flames)
    this.#spriteBuffer = gpu.createBuffer(this.#spriteData, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST)
    this.#meshIndexBuffer = gpu.createBuffer(decorations.indices, GPUBufferUsage.INDEX)
    this.#meshIndexCount = decorations.indexCount
    this.#meshVertexBuffer = gpu.createBuffer(new Uint8Array(decorations.vertices), GPUBufferUsage.VERTEX)
  }

  #packSprites(bulbs, flames) {
    const data = new Float32Array((bulbs.length + flames.length) * SPRITE_FLOATS)
    const write = (i, pos, radiusWu, color, seed, kind) => {
      data.set([...pos, radiusWu, ...color, seed, kind, 1, 0, 0], i * SPRITE_FLOATS)
    }
    bulbs.forEach((b, i) => write(i, b.pos, b.radius, b.color, b.seed, KIND_BULB))
    flames.forEach((f, i) => write(bulbs.length + i, f.pos, FLAME_HALF_WIDTH_WU, f.color, f.seed, KIND_FLAME))
    return data
  }

  update(deltaTimeS, ctx, timeInfo) {
    if (!this.#ready) return
    const timeS = ctx.now / 1000
    const flickers = this.#flames.map(({ seed }) => {
      const t = timeS + seed * 100
      // Mostly steady with a slow breathe; the faster octave is kept shallow.
      return 0.93 + 0.1 * valueNoise(t * 1.1) + 0.04 * valueNoise(t * 4.3 + 17)
    })
    this.#flames.forEach(({ seed }, i) => {
      const t = timeS + seed * 100
      const o = (this.#bulbCount + i) * SPRITE_FLOATS
      this.#spriteData[o + 9] = flickers[i]
      this.#spriteData[o + 10] = (valueNoise(t * 0.7 + 5) - 0.5) * 0.012
      this.#spriteData[o + 11] = (valueNoise(t * 0.6 + 9) - 0.5) * 0.012
    })
    if (this.#flames.length > 0) {
      const offset = this.#bulbCount * SPRITE_FLOATS
      ctx.queue.writeBuffer(this.#spriteBuffer, offset * 4, this.#spriteData, offset, this.#flames.length * SPRITE_FLOATS) // prettier-ignore
    }

    // Against daylight a lamp's halo is lost to exposure; the filament stays.
    const daylight = ctx.sunBlend ?? 0
    const glow = this.#glowData
    glow[0] = (timeInfo.adventBulbGlow ?? 1) * (1 - 0.3 * daylight)
    glow[1] = timeInfo.adventFlameGlow ?? 1
    glow[2] = (timeInfo.adventHalo ?? 1) * (1 - 0.65 * daylight)
    ctx.queue.writeBuffer(this.#glowUniformBuffer, 0, glow)
    this.#writeLights(ctx, timeInfo, flickers)
  }

  // Lights are written in two groups — the garland's, then the candles' flames
  // and collar lights — and each group is drawn under its own scissor
  // rectangle: the candles reach farther, and a rectangle fitted to each keeps
  // the light loop off pixels neither group can touch.
  #writeLights(ctx, timeInfo, flickers) {
    // A lamp adds the same light at noon as at midnight, but against daylight
    // it is lost to exposure; fade the cast so it doesn't tint sunlit stone.
    const daylight = ctx.sunBlend ?? 0
    const exposureFade = 1 - 0.8 * daylight
    const bulbGain = (timeInfo.adventLightCast ?? 1) * exposureFade * BULB_LIGHT_INTENSITY
    const flameGain = (timeInfo.adventCandleLight ?? 1) * exposureFade * FLAME_LIGHT_INTENSITY
    const reachWu = timeInfo.adventLightRadius ?? 2.6
    const f = this.#lightF32
    let count = 0
    const push = (pos, reachWu, color, gain) => {
      if (count >= MAX_LIGHTS || gain <= 0) return
      const p = 4 + count * 4
      const c = 4 + MAX_LIGHTS * 4 + count * 4
      f[p] = pos[0]
      f[p + 1] = pos[1]
      f[p + 2] = pos[2]
      f[p + 3] = reachWu
      f[c] = color[0] * gain
      f[c + 1] = color[1] * gain
      f[c + 2] = color[2] * gain
      count++
    }
    for (const light of this.#garlandLights) push(light.pos, reachWu, light.color, bulbGain * light.weight)
    const garlandEnd = count
    this.#flames.forEach((flame, i) =>
      push(flame.pos, reachWu * FLAME_REACH_SCALE, flame.color, flameGain * flickers[i])
    )
    for (const light of this.#collarLights) push(light.pos, reachWu, light.color, bulbGain * light.weight)
    this.#lightU32.set([0, garlandEnd, garlandEnd, count])
    ctx.queue.writeBuffer(this.#lightUniformBuffer, 0, this.#lightData, 0, 16 + MAX_LIGHTS * 32)

    this.#scissors[0] = garlandEnd > 0 ? screenRect(ctx, this.#garlandBounds, reachWu) : null
    this.#scissors[1] = count > garlandEnd ? screenRect(ctx, this.#candleBounds, reachWu * FLAME_REACH_SCALE) : null
  }

  renderShadow(pass) {
    if (!this.#ready) return
    pass.setPipeline(this.#shadowPipeline)
    pass.setVertexBuffer(0, this.#meshVertexBuffer)
    pass.setIndexBuffer(this.#meshIndexBuffer, "uint32")
    pass.drawIndexed(this.#meshIndexCount)
  }

  renderGBuffer(pass) {
    if (!this.#ready) return
    pass.setPipeline(this.#meshPipeline)
    pass.setVertexBuffer(0, this.#meshVertexBuffer)
    pass.setIndexBuffer(this.#meshIndexBuffer, "uint32")
    pass.drawIndexed(this.#meshIndexCount)
  }

  renderDeferredLights(pass, ctx, renderTargets) {
    if (!this.#ready || !renderTargets || !this.#scissors.some(Boolean)) return
    if (this.#lightsBindGroupTargets !== renderTargets) {
      // Screen-size targets are recreated on resize; rebind to the new ones.
      this.#lightsBindGroup = this.#device.createBindGroup({
        label: "advent lights",
        layout: this.#lightsLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#lightUniformBuffer } },
          { binding: 1, resource: renderTargets.gAlbedo.view },
          { binding: 2, resource: renderTargets.gNormal.view },
          { binding: 3, resource: renderTargets.gDepth.view },
        ],
      })
      this.#lightsBindGroupTargets = renderTargets
    }
    pass.setPipeline(this.#lightsPipeline)
    pass.setBindGroup(1, this.#lightsBindGroup)
    this.#scissors.forEach((rect, group) => {
      if (!rect) return
      pass.setScissorRect(rect.x, rect.y, rect.width, rect.height)
      pass.draw(3, 1, 0, group) // firstInstance selects the light group
    })
    pass.setScissorRect(0, 0, ctx.width, ctx.height)
  }

  renderForward(pass) {
    if (!this.#ready) return
    pass.setPipeline(this.#glowPipeline)
    pass.setBindGroup(1, this.#glowBindGroup)
    pass.setVertexBuffer(0, this.#spriteBuffer)
    pass.draw(4, this.#bulbCount + this.#flames.length)
  }

  dispose() {
    this.#meshVertexBuffer?.destroy()
    this.#meshIndexBuffer?.destroy()
    this.#spriteBuffer?.destroy()
    this.#glowUniformBuffer?.destroy()
    this.#lightUniformBuffer?.destroy()
  }
}
