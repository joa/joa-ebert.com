// Burst Lights
// ############
//
// Large, distant, short-lived light sources (firework shells) as the whole scene
// sees them. Event modules fill the slots every frame; the renderer uploads them
// once, and every pass that shades something reads the same buffer through
// burst-lights.inc.wgsl: surfaces, clouds, mountains, haze, fog and smoke.
//
// A slot keeps its index for as long as its light lives, so a module may cache
// per-light data (such as a shadow map layer) under it.

export const MAX_BURST_LIGHTS = 8

// Light colours are the irradiance at this distance, which keeps them in the
// same range as the scene's sun and ambient intensities.
const REFERENCE_DISTANCE_SQ_WU = 100 * 100
const HEADER_FLOATS = 4
const LIGHT_FLOATS = 8

export class BurstLights {
  #uniforms
  #wasLit = false

  constructor(uniforms) {
    this.#uniforms = uniforms
  }

  get buffer() {
    return this.#uniforms.buffer
  }

  // haze: scattering of the air per world unit, relative to the default.
  set haze(value) {
    this.#uniforms.f[1] = value
  }

  setLight(slot, [x, y, z], radiusWu, r, g, b) {
    const { f } = this.#uniforms
    const o = HEADER_FLOATS + slot * LIGHT_FLOATS
    f[o] = x
    f[o + 1] = y
    f[o + 2] = z
    f[o + 3] = radiusWu
    f[o + 4] = r
    f[o + 5] = g
    f[o + 6] = b
  }

  clear() {
    this.#uniforms.f.fill(0)
  }

  // Adds the light arriving at a point to `out` (rgb), for the passes that take
  // their lighting from the CPU.
  addIrradianceAt([x, y, z], scale, out) {
    const { f } = this.#uniforms
    for (let slot = 0; slot < MAX_BURST_LIGHTS; slot++) {
      const o = HEADER_FLOATS + slot * LIGHT_FLOATS
      const distanceSq = (f[o] - x) ** 2 + (f[o + 1] - y) ** 2 + (f[o + 2] - z) ** 2 + f[o + 3] ** 2
      const falloff = (scale * REFERENCE_DISTANCE_SQ_WU) / Math.max(distanceSq, 1)
      for (let channel = 0; channel < 3; channel++) out[channel] += f[o + 4 + channel] * falloff
    }
    return out
  }

  write() {
    const { f, dv } = this.#uniforms
    let isLit = false
    for (let slot = 0; slot < MAX_BURST_LIGHTS; slot++) {
      const o = HEADER_FLOATS + slot * LIGHT_FLOATS
      isLit ||= f[o + 4] + f[o + 5] + f[o + 6] > 0
    }
    if (!isLit && !this.#wasLit) return
    dv.setUint32(0, isLit ? MAX_BURST_LIGHTS : 0, true)
    this.#uniforms.write()
    this.#wasLit = isLit
  }
}
