// Adaptive Quality
// ################
//
// FPS-based quality scaler. Uses exponential moving average FPS tracking with
// a P-controller to drive cloud step count, SSAO, god-ray, and fog quality.

import S from "./settings"

const TARGET_FPS = S.isMobile ? 30 : 59
const FPS_TAU = 1.5
const FPS_ALPHA = 1 - Math.exp(-1 / (TARGET_FPS * FPS_TAU))
const KP = 0.9
const DEAD_BAND = 0.15
const RATE_DOWN = 0.15
const RATE_UP = 0.03
const RATE_PROBE = 0.05
const WARMUP = 2.5

// Q value at which phase 1 ends and phase 2 (to the max) begins.
const PHASE_SPLIT = 0.6

// Quality params scaled through two-phase lerp (integers unless float: true).
// Priority order: cloud → shadow → fog/god rays (lowest).
// mountainSteps is deliberately absent: it only feeds the rare panorama bake,
// so it saves no per-frame time, and every change re-bakes a visibly different
// ridge and tree silhouette — under a fluctuating FPS the horizon shimmers.
const QUALITY_PARAMS = S.lowSpec
  ? [
      { key: "godRaySteps", min: 16, target: 32, targetAt: PHASE_SPLIT, max: 48 },
      { key: "cloudSteps", min: 6, target: 10, targetAt: 0.35, max: 20 },
      { key: "cloudShadowSteps", min: 2, target: 3, targetAt: PHASE_SPLIT, max: 3 },
      { key: "shadowGrassDensity", min: 0.5, target: 1, targetAt: PHASE_SPLIT, max: 1, float: true },
    ]
  : [
      { key: "godRaySteps", min: 32, target: 48, targetAt: PHASE_SPLIT, max: 64 },
      { key: "cloudSteps", min: 6, target: 12, targetAt: 0.35, max: 32 },
      { key: "cloudShadowSteps", min: 2, target: 3, targetAt: PHASE_SPLIT, max: 3 },
      { key: "shadowGrassDensity", min: 0.5, target: 1, targetAt: PHASE_SPLIT, max: 1, float: true },
    ]

// Fog: analytical mode below FOG_VOL_MIN steps; hysteresis band prevents flickering.
const FOG_VOL_MIN = 12
const FOG_TARGET = 24
const FOG_TARGET_AT = PHASE_SPLIT
const FOG_VOL_MAX = 32
const FOG_HYSTERESIS = 6

// Render scale — the last rung, engaging only after the step counts above have
// bottomed out. Rung r is entered when q falls below downAt and left only once
// q recovers past upAt (hysteresis), each after a dwell: applying a new scale
// rebuilds every render target (a resize-class hitch), so changes must be rare.
const SCALE_LADDER = [1.0, 0.85, 0.7]
const SCALE_RUNGS = [
  { downAt: 0.25, upAt: 0.31 },
  { downAt: 0.12, upAt: 0.18 },
]
const SCALE_DOWN_DWELL_S = 1.0
const SCALE_UP_DWELL_S = 4.0

export class AdaptiveQuality {
  #q = S.isMobile ? 0.25 : 0.5
  #fps = TARGET_FPS
  #elapsed = 0
  #prevNow = null
  #fogEnabled = true
  #enabled = true
  #locked = false
  #scaleIdx = 0
  #scaleDwellS = 0
  // Reused output object — apply() rewrites every key each frame.
  #out = {}

  // Pin quality to a fixed value (placeholder captures pin 1). apply() keeps
  // running so the scaled params match a live session at that quality exactly.
  lockQuality(value) {
    this.#q = value
    this.#locked = true
  }

  tick(nowMs) {
    if (!this.#enabled || this.#locked) return
    if (this.#prevNow === null) {
      this.#prevNow = nowMs
      return
    }

    const rawDt = (nowMs - this.#prevNow) * 0.001
    this.#prevNow = nowMs

    if (rawDt > 0.5) {
      this.#fps = TARGET_FPS
      return
    }

    const dt = Math.min(rawDt, 0.1)
    this.#elapsed += dt
    this.#fps += (Math.min(1 / rawDt, 250) - this.#fps) * FPS_ALPHA

    if (this.#elapsed < WARMUP) return

    const err = (this.#fps - TARGET_FPS) / TARGET_FPS
    if (err > 0.0) {
      this.#q = Math.min(1, this.#q + RATE_UP * dt)
    } else if (err > -DEAD_BAND) {
      this.#q = Math.min(1, this.#q + RATE_PROBE * dt)
    } else {
      this.#q = Math.max(0, this.#q + Math.max(-RATE_DOWN * dt, KP * err * dt))
    }

    this.#updateRenderScale(dt)
  }

  #updateRenderScale(dt) {
    let want = 0
    for (let r = 0; r < SCALE_RUNGS.length; r++) {
      const held = this.#scaleIdx > r
      if (this.#q < (held ? SCALE_RUNGS[r].upAt : SCALE_RUNGS[r].downAt)) want = r + 1
    }
    if (want === this.#scaleIdx) {
      this.#scaleDwellS = 0
      return
    }
    this.#scaleDwellS += dt
    const dwellS = want > this.#scaleIdx ? SCALE_DOWN_DWELL_S : SCALE_UP_DWELL_S
    if (this.#scaleDwellS >= dwellS) {
      this.#scaleIdx = want
      this.#scaleDwellS = 0
    }
  }

  // Two-phase interpolation:
  //   q in [0, targetAt]     → lerp(min, target)
  //   q in [targetAt, SPLIT] → hold at target
  //   q in [SPLIT, 1]        → lerp(target, max)
  #scaleParam(q, min, target, targetAt, max) {
    if (q <= targetAt) return min + (target - min) * (q / targetAt)
    if (q <= PHASE_SPLIT) return target
    return target + (max - target) * ((q - PHASE_SPLIT) / (1 - PHASE_SPLIT))
  }

  apply(timeInfo) {
    if (!this.#enabled) return timeInfo

    const q = this.#q
    const out = Object.assign(this.#out, timeInfo)

    for (const { key, min, target, targetAt, max, float } of QUALITY_PARAMS) {
      if ((timeInfo[key] ?? 0) === 0) {
        out[key] = 0
        continue
      }
      const scaled = this.#scaleParam(q, min, target, targetAt, max)
      out[key] = Math.max(min, float ? scaled : Math.round(scaled))
    }

    const fogRaw = q < 0.5 ? 0 : Math.round(this.#scaleParam(q, 0, FOG_TARGET, FOG_TARGET_AT, FOG_VOL_MAX))
    if (fogRaw < FOG_VOL_MIN) this.#fogEnabled = false
    else if (fogRaw >= FOG_VOL_MIN + FOG_HYSTERESIS) this.#fogEnabled = true

    const fogDisabled = (timeInfo.fogSteps ?? 0) === 0
    out.fogSteps = fogDisabled ? 0 : this.#fogEnabled ? Math.max(FOG_VOL_MIN, fogRaw) : FOG_VOL_MIN
    out.fogQuality = fogDisabled || !this.#fogEnabled ? 0 : timeInfo.fogQuality
    // min() composes the two authorities: the control can force a lower scale,
    // the ladder can drop it further under load; neither can raise past the other.
    out.renderScale = Math.min(timeInfo.renderScale ?? 1, SCALE_LADDER[this.#scaleIdx])
    // Near-field grass density: control × adaptive. Under load this halves the
    // dense layer back to its pre-doubling budget, recovering by mid-quality.
    out.grassDenseDensity = (timeInfo.grassDenseDensity ?? 1) * this.#scaleParam(q, 0.5, 1, PHASE_SPLIT, 1)
    out.depthOfField = timeInfo.depthOfField * q
    out.cloudTop = Math.max(
      Math.min(timeInfo.cloudBase + 32, timeInfo.cloudTop),
      timeInfo.cloudBase + q * Math.max(0, timeInfo.cloudTop - timeInfo.cloudBase)
    )

    return out
  }

  get enabled() {
    return this.#enabled
  }

  set enabled(value) {
    this.#enabled = value
  }

  get quality() {
    return this.#q
  }

  get fps() {
    return this.#fps
  }
}
