// Camera Animator
// ###############
//
// Plays a list of cinematic shots. A shot dollies the camera from `from` to `to`
// (optionally bent through a quadratic Bézier `via`), aims it at a world point
// `target` or along a slerp-like `lookDir`, and drives time-system parameters
// alongside. Shots join with a fade from black or a dissolve: the renderer
// freezes the outgoing shot's last presented frame and the animator mixes it out
// over the incoming shot, which also hides everything a hard cut would expose
// (grass refill, panorama rebake, SSAO history).
//
// Parameter specs (`params`, `target`, `height`):
//   value                       held constant
//   { from, to }                interpolated over the shot
//   { ..., t0, t1, ease }       interpolated inside the window [t0, t1] of the shot
//   { ..., log: true }          geometric interpolation, for focus distances that
//                               span decades (1.6 → 10000 would otherwise snap)
//   { ..., to: "live" }         ends on the live (keyframe) value
//   { ..., relative: true }     multiplies the live value
//   null                        hands the key back to the live value
// `timeOfDay` takes hours; `to` may exceed 24 to run forward through midnight.

import { lerp } from "./math-utils.js"

export const EASE = {
  linear: t => t,
  inSine: t => 1 - Math.cos((t * Math.PI) / 2),
  outSine: t => Math.sin((t * Math.PI) / 2),
  inOutSine: t => 0.5 - 0.5 * Math.cos(Math.PI * t),
  inOutCubic: t => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
}

// After stop() (the visitor grabs the camera) the intro's look eases back to
// the live parameters instead of popping.
const RELEASE_SEC = 0.6
// Every change of these rebuilds GPU resources, so stop() hands them back in
// one step rather than easing them frame by frame.
const STEPPED_KEYS = new Set(["renderScale"])
// A cut that moves the camera further than this rebuilds the grass tiles.
const GRASS_REGEN_JUMP_WU = 1

const clamp01 = x => Math.min(1, Math.max(0, x))

function lerpValue(a, b, t) {
  if (typeof a === "number") return lerp(a, b, t)
  if (Array.isArray(a)) return a.map((value, i) => lerp(value, b[i], t))
  return { r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t) }
}

function quadraticBezier(p0, p1, p2, t) {
  const mt = 1 - t
  return p0.map((v, i) => mt * mt * v + 2 * mt * t * p1[i] + t * t * p2[i])
}

const isSpec = spec => spec !== null && typeof spec === "object" && "from" in spec

function specValue(spec, rawT, defaultEase) {
  if (!isSpec(spec)) return spec
  const { from, to, t0 = 0, t1 = 1, ease = defaultEase, log = false } = spec
  const t = EASE[ease](clamp01((rawT - t0) / (t1 - t0)))
  return log ? from * (to / from) ** t : lerpValue(from, to, t)
}

export class CameraAnimator {
  #camera
  #onGrassRegen
  #timeSystem
  #shots = []
  #index = 0
  #elapsedSec = 0
  #active = false
  // The finished shot's last frame was presented; the next shot starts next frame.
  #advancePending = false
  #holdRequested = false
  #holdMix = 0
  #fade = 1
  // Resolved params of the current shot ("live" / relative turned into numbers).
  #params = {}
  // Last value set per key, so stop() can release each one smoothly.
  #lastValues = new Map()
  #release = null

  constructor(camera, onGrassRegen, timeSystem) {
    this.#camera = camera
    this.#onGrassRegen = onGrassRegen
    this.#timeSystem = timeSystem
  }

  get isActive() {
    return this.#active || this.#release !== null
  }

  // 0 = black, 1 = full image.
  get fade() {
    return this.#fade
  }

  // Weight of the frozen frame of the previous shot.
  get holdMix() {
    return this.#holdMix
  }

  // Close-ups cannot hide the sim systems racing with a time-lapse sun.
  get simTimeScaleCap() {
    return this.#active ? (this.#shots[this.#index].simTimeScaleCap ?? Infinity) : Infinity
  }

  // True once for the frame the renderer must copy into the hold texture.
  consumeHoldRequest() {
    const requested = this.#holdRequested
    this.#holdRequested = false
    return requested
  }

  play(shots) {
    if (!shots?.length) return
    this.#shots = shots
    this.#active = true
    this.#advancePending = false
    this.#release = null
    this.#lastValues.clear()
    this.#startShot(0)
    this.#onGrassRegen()
  }

  stop() {
    if (!this.#active) return
    this.#active = false
    this.#holdRequested = false
    const ts = this.#timeSystem
    for (const key of STEPPED_KEYS) ts.clearOverride(key)
    const keys = [...this.#lastValues.keys()].filter(
      key => typeof this.#lastValues.get(key) === "number" && !STEPPED_KEYS.has(key)
    )
    this.#release = {
      elapsedSec: 0,
      fade: this.#fade,
      holdMix: this.#holdMix,
      from: keys.map(key => this.#lastValues.get(key)),
      to: keys.map(key => ts.rawParam(key)),
      keys,
    }
  }

  update(dtSec) {
    if (this.#release) return this.#updateRelease(dtSec)
    if (!this.#active) return
    if (this.#camera.locked || this.#camera.isTouching) return this.stop()

    if (this.#advancePending) {
      this.#advancePending = false
      this.#startShot(this.#index + 1)
    }

    this.#elapsedSec += dtSec
    const shot = this.#shots[this.#index]
    const rawT = Math.min(this.#elapsedSec / shot.durationSec, 1)
    this.#apply(shot, rawT)

    if (rawT < 1) return
    if (this.#index + 1 < this.#shots.length) {
      this.#advancePending = true
      this.#holdRequested = this.#shots[this.#index + 1].transition?.type === "dissolve"
    } else {
      this.#finish()
    }
  }

  #finish() {
    this.#active = false
    this.#fade = 1
    this.#holdMix = 0
    this.#timeSystem.clearAllOverrides()
  }

  #updateRelease(dtSec) {
    const release = this.#release
    release.elapsedSec += dtSec
    const t = EASE.inOutSine(clamp01(release.elapsedSec / RELEASE_SEC))
    this.#fade = lerp(release.fade, 1, t)
    this.#holdMix = lerp(release.holdMix, 0, t)
    release.keys.forEach((key, i) => this.#timeSystem.setOverride(key, lerp(release.from[i], release.to[i], t)))
    if (t < 1) return
    this.#release = null
    this.#finish()
  }

  #startShot(index) {
    const [x0, y0, z0] = this.#camera.position
    this.#index = index
    this.#elapsedSec = 0
    const shot = this.#shots[index]
    this.#params = this.#resolveParams(shot.params ?? {})
    this.#apply(shot, 0)

    const [x1, y1, z1] = this.#camera.position
    if (Math.hypot(x1 - x0, y1 - y0, z1 - z0) > GRASS_REGEN_JUMP_WU) {
      // Tiles are built around the midpoint so the whole dolly stays covered.
      this.#apply(shot, 0.5)
      this.#onGrassRegen()
      this.#apply(shot, 0)
    }
  }

  #resolveParams(params) {
    const ts = this.#timeSystem
    // Live values are read at the shot's own starting hour.
    const startHour = specValue(params.timeOfDay ?? null, 0, "linear")
    if (typeof startHour === "number") ts.setOverrideTime(startHour % 24)
    const resolved = {}
    for (const [key, spec] of Object.entries(params)) {
      if (!isSpec(spec) || (spec.to !== "live" && !spec.relative)) {
        resolved[key] = spec
        continue
      }
      const live = ts.rawParam(key)
      const scale = spec.relative ? live : 1
      const to = spec.to === "live" ? live : spec.to * scale
      resolved[key] = { ...spec, from: spec.from * scale, to }
    }
    return resolved
  }

  #apply(shot, rawT) {
    const ease = shot.ease ?? "inOutSine"
    const t = EASE[ease](rawT)
    const cam = this.#camera

    const pos = shot.via ? quadraticBezier(shot.from, shot.via, shot.to, t) : lerpValue(shot.from, shot.to, t)
    if (shot.height !== undefined) pos[1] = specValue(shot.height, rawT, ease)
    cam.position[0] = pos[0]
    cam.position[1] = pos[1]
    cam.position[2] = pos[2]

    if (shot.target) {
      const [tx, ty, tz] = specValue(shot.target, rawT, ease)
      cam.lookAt({ x: tx - pos[0], y: ty - pos[1], z: tz - pos[2] })
    } else {
      const [dx, dy, dz] = specValue(shot.lookDir, rawT, ease)
      cam.lookAt({ x: dx, y: dy, z: dz })
    }

    this.#applyParams(rawT)
    this.#applyTransition(shot.transition, rawT * shot.durationSec)
  }

  #applyParams(rawT) {
    const ts = this.#timeSystem
    for (const [key, spec] of Object.entries(this.#params)) {
      if (spec === null) {
        if (key === "timeOfDay") ts.setOverrideTime(null)
        else ts.clearOverride(key)
        this.#lastValues.delete(key)
        continue
      }
      const value = specValue(spec, rawT, "linear")
      if (key === "timeOfDay") {
        ts.setOverrideTime(((value % 24) + 24) % 24)
        continue
      }
      ts.setOverride(key, value)
      this.#lastValues.set(key, value)
    }
  }

  #applyTransition(transition, elapsedSec) {
    const progress = transition ? EASE.inOutSine(clamp01(elapsedSec / transition.durationSec)) : 1
    this.#fade = transition?.type === "fade" ? progress : 1
    this.#holdMix = transition?.type === "dissolve" ? 1 - progress : 0
  }
}
