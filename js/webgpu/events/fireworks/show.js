// Fireworks Show
// ##############
//
// Decides what is fired, where and when. The event's programme sets the mood:
//
//   palettes                 star colours, see shells.js
//   intensityAt(date, hour)  how busy the sky is, 0–1
//   finaleHour(date)         clock hour of that day's finale (24 = midnight), or
//                            null: a held breath, then a barrage on the stroke
//
// Pure scheduling: the show holds the live layers, bursts and nothing of the GPU.

import { lerp } from "../../../shared/math-utils.js"
import { MAGNESIUM_WHITE, SHELLS, comet, mine, pick, randomIn } from "./shells.js"

export const MAX_LAYERS = 96

const SLOWEST_CUE_SEC = 7
const FASTEST_CUE_SEC = 1.1

// Silence before the finale, and the lead that puts the first breaks on the stroke.
const HUSH_SEC = 12
const LIFT_SEC = 2.3
const BARRAGE_SEC = 45

// Firing sites, seen from the resting camera. The hills behind the meadow for
// the big shells, the villages below the mountains for everyone else's.
const SITE_DISTANCE_WU = [92, 128]
const SITE_AZIMUTH_RAD = 0.72
const VILLAGE_DISTANCE_WU = [210, 290]
const VILLAGE_AZIMUTH_RAD = 0.95
const GROUND_Y = -2

const HERO_KINDS = ["kamuro", "chrysanthemum", "peony", "willow", "palm", "crackle", "strobe", "saturn", "crossette"]
const VOLLEY_KINDS = ["peony", "chrysanthemum", "crossette", "crackle", "saturn"]
const VILLAGE_KINDS = ["peony", "chrysanthemum", "crackle", "palm", "peony"]

const settledSec = ({ burnSec, burnJitter, tailSec, crackle }) => burnSec * (1 + burnJitter) + tailSec + crackle

export class FireworksShow {
  // Every layer and burst carries `ageSec`, negative while its fuse still burns.
  layers = []
  bursts = []
  #programme
  #viewer
  #viewAzimuthRad
  #nextCueSec = 0.5
  #barrageSec = 0
  #hasFiredFinale = false

  // The show is centred behind `focus` as seen from `viewer`.
  constructor(programme, viewer, focus) {
    this.#programme = programme
    this.#viewer = viewer
    this.#viewAzimuthRad = Math.atan2(focus[0] - viewer[0], focus[2] - viewer[2])
  }

  update(dtSec, date, hour, rate) {
    this.#advance(dtSec)

    const finaleHour = this.#programme.finaleHour(date)
    const secondsLeft = finaleHour === null ? Infinity : (finaleHour - hour) * 3600
    const isHush = secondsLeft > 0 && secondsLeft <= HUSH_SEC
    if (!isHush) this.#hasFiredFinale = false
    else if (secondsLeft <= LIFT_SEC && !this.#hasFiredFinale && rate > 0) {
      this.#hasFiredFinale = true
      this.#barrageSec = BARRAGE_SEC
      this.#fireFinale()
    }
    if (isHush && this.#barrageSec <= 0) return

    this.#barrageSec = Math.max(0, this.#barrageSec - dtSec)
    const isBarrage = this.#barrageSec > 0
    const intensity = isBarrage ? 1 : this.#programme.intensityAt(date, hour)
    if (intensity <= 0 || rate <= 0) return

    this.#nextCueSec -= dtSec * rate
    if (this.#nextCueSec > 0) return
    const meanSec = isBarrage ? 0.7 : lerp(SLOWEST_CUE_SEC, FASTEST_CUE_SEC, Math.sqrt(intensity))
    this.#nextCueSec = meanSec * randomIn(0.5, 1.5)
    this.#fireCue(intensity)
  }

  #advance(dtSec) {
    for (const list of [this.layers, this.bursts]) {
      let kept = 0
      for (const item of list) {
        item.ageSec += dtSec
        if (item.ageSec < item.lifeSec) list[kept++] = item
      }
      list.length = kept
    }
  }

  // Cues
  // ####

  #fireCue(intensity) {
    const roll = Math.random()
    if (roll < 0.34) this.#village(1 + Math.floor(Math.random() * 3 * intensity))
    else if (roll < 0.34 + 0.12 * intensity) this.#fan()
    else if (roll < 0.34 + 0.3 * intensity) this.#volley()
    else if (roll < 0.34 + 0.4 * intensity) this.#pair()
    else this.#hero()
  }

  #hero() {
    this.#shoot(pick(HERO_KINDS), this.#site(randomIn(-1, 1) * SITE_AZIMUTH_RAD), randomIn(38, 50))
  }

  #pair() {
    const kind = pick(HERO_KINDS)
    const palette = this.#pickPalette()
    const azimuthRad = randomIn(0.3, SITE_AZIMUTH_RAD)
    for (const side of [-1, 1]) this.#shoot(kind, this.#site(side * azimuthRad, 108, 0.52), 38, { palette })
  }

  // One kind sweeping across the sky.
  #volley() {
    const kind = pick(VOLLEY_KINDS)
    const palette = this.#pickPalette()
    const count = 4 + Math.floor(Math.random() * 3)
    const direction = pick([-1, 1])
    for (let i = 0; i < count; i++) {
      const across = (i / (count - 1)) * 2 - 1
      const site = this.#site(direction * across * 0.62, 115, randomIn(0.36, 0.56))
      this.#shoot(kind, site, randomIn(21, 28), { palette, delaySec: i * 0.24 })
    }
  }

  // Crossing comets from a line of tubes, with a mine at their foot.
  #fan(delaySec = 0) {
    const count = 7
    if (this.layers.length + count + 1 > MAX_LAYERS) return
    const azimuthRad = randomIn(-0.5, 0.5)
    const { ground, right } = this.#site(azimuthRad, 100)
    const palette = this.#pickPalette()
    for (let i = 0; i < count; i++) {
      const lean = (i / (count - 1)) * 2 - 1
      const heightWu = 44 - 12 * lean * lean
      const top = [ground[0] + right[0] * lean * 34, ground[1] + heightWu, ground[2] + right[2] * lean * 34]
      this.#addLayer(ground, comet(ground, top, 1.7, { bright: true, color: palette[0] }), delaySec + i * 0.09)
    }
    this.#addShell(ground, mine(34, 0.32, [0, 1, 0], palette), 12, delaySec)
  }

  #village(count) {
    for (let i = 0; i < count; i++) {
      const site = this.#site(
        randomIn(-1, 1) * VILLAGE_AZIMUTH_RAD,
        randomIn(...VILLAGE_DISTANCE_WU),
        randomIn(0.12, 0.2)
      )
      this.#shoot(pick(VILLAGE_KINDS), site, randomIn(11, 18), { delaySec: i * randomIn(0.2, 0.9), starShare: 0.45 })
    }
  }

  // White salutes on the stroke, the gold crowns opening through their smoke,
  // then colour from edge to edge.
  #fireFinale() {
    for (let i = 0; i < 5; i++) {
      this.#shoot("strobe", this.#site((i / 2 - 1) * 0.62, 112, 0.42), 24, {
        delaySec: i * 0.06,
        palette: [MAGNESIUM_WHITE],
      })
    }
    for (const [i, across] of [0, -1, 1].entries()) {
      this.#shoot("kamuro", this.#site(across * 0.48, 104, 0.6), 54, { delaySec: 0.7 + i * 0.35 })
    }
    this.#fan(LIFT_SEC)
    this.#nextCueSec = 1.5
  }

  #pickPalette() {
    return pick(this.#programme.palettes)
  }

  // Placement
  // #########

  // A firing site at `offAxisRad` off the resting view, with the point a shell
  // breaks at when it climbs to `elevationRad` as seen by the viewer.
  #site(offAxisRad, distanceWu = randomIn(...SITE_DISTANCE_WU), elevationRad = randomIn(0.5, 0.72)) {
    const [x, y, z] = this.#viewer
    const azimuthRad = this.#viewAzimuthRad + offAxisRad
    const ground = [x + Math.sin(azimuthRad) * distanceWu, GROUND_Y, z + Math.cos(azimuthRad) * distanceWu]
    const apex = [ground[0], y + Math.tan(elevationRad) * distanceWu, ground[2]]
    return { ground, apex, right: [Math.cos(azimuthRad), 0, -Math.sin(azimuthRad)] }
  }

  #shoot(kind, { ground, apex }, radiusWu, { palette = this.#pickPalette(), delaySec = 0, starShare = 1 } = {}) {
    const drift = randomIn(-4, 4)
    const tube = [ground[0] + drift, ground[1], ground[2]]
    const effect = SHELLS[kind](radiusWu, palette)
    // A shell flies whole or not at all: never a flash without its stars.
    if (this.layers.length + effect.layers.length + 1 > MAX_LAYERS) return
    if (starShare < 1) for (const layer of effect.layers) layer.starCount = Math.ceil(layer.starCount * starShare)
    this.#addLayer(tube, comet(tube, apex, LIFT_SEC), delaySec)
    this.#addShell(apex, effect, radiusWu, delaySec + LIFT_SEC)
  }

  #addShell(origin, { layers, light }, radiusWu, delaySec) {
    for (const layer of layers) this.#addLayer(origin, layer, delaySec)
    this.bursts.push({ origin, radiusWu, light, seed: Math.random() * 100, ageSec: -delaySec, lifeSec: light.burnSec + 0.6, slot: -1, hasSmoked: false }) // prettier-ignore
  }

  #addLayer(origin, layer, delaySec) {
    this.layers.push(Object.assign(layer, { origin, ageSec: -delaySec, lifeSec: settledSec(layer) }))
  }
}
