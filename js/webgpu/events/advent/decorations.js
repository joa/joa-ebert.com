// Advent Decorations
// ##################
//
// Builds the whole installation once, on the CPU, in world space:
//
//   • a Nordmann-fir garland swagged across the front of the lettering, hung
//     from the letter tops and finished with crimson velvet bows,
//   • warm-white bulbs woven into it, and clusters of glass baubles,
//   • the four Advent candles standing on the letter caps in fir collars with
//     micro lights, each burned down by however many days it has been lit.
//     On the caps they stay inside the text's span — the one region every
//     framing (wide header, phone portrait) keeps on screen — and near the
//     centre, where the header's wide lens leans verticals least.
//
// Lengths are world units (the lettering is ~2.1 wu tall and ~23 wu long).

import { Prng } from "../../../shared/prng.js"
import { MeshBuilder, vec, perpendicular, rotationMinimizingFrames, resampleByArcLength } from "./mesh-builder.js"

const { add, sub, scale, dot, cross, normalize, madd } = vec

// Text mesh space: x runs along the lettering, ±y is the extrusion, −z is up.
const TEXT_HALF_DEPTH = 0.08
const TEXT_PROFILE_BIN = 0.01
const FULL_CAP_TOP = -0.49
const ANCHOR_COUNT = 7

const GARLAND_RADIUS_WU = 0.21
const GARLAND_SAG_WU = 0.72
const NEEDLE_SPACING_WU = 0.0085
const NEEDLES_PER_WHORL = 11
const BULB_SPACING_WU = 0.24
const BULB_RADIUS_WU = 0.045
const MAX_GARLAND_LIGHTS = 22
const MAX_COLLAR_LIGHTS = 4

const CANDLE_RADIUS_WU = 0.25
const CANDLE_HEIGHT_WU = 1.15
const CANDLE_BURN_PER_DAY_WU = 0.016
const CANDLE_PLACEMENT = [0.2, 0.4, 0.6, 0.8] // fractions of the text length
const CANDLE_CLEARANCE_FROM_BOW = 0.15 // text-space x
const FLAME_LIFT_WU = 0.15
const COLLAR_RADIUS_WU = 0.32
const COLLAR_FOLIAGE_WU = 0.14
const COLLAR_BULB_COUNT = 7
const COLLAR_BULB_RADIUS_WU = 0.03
const DISH_RADIUS_WU = 0.35

// Linear albedos. Gold and red glass are pushed toward their specular colour,
// which the lighting pass reads as a lacquered, metallic finish.
const FIR_CORE = [0.006, 0.018, 0.01]
const FIR_DARK = [0.012, 0.042, 0.022]
const FIR_TIP = [0.04, 0.11, 0.045]
const FIR_SILVER = [0.07, 0.1, 0.085]
const VELVET = [0.32, 0.01, 0.018]
const GOLD = [0.52, 0.31, 0.08]
const CHAMPAGNE = [0.58, 0.44, 0.26]
const GARNET = [0.36, 0.012, 0.025]
const CRIMSON_WAX = [0.4, 0.022, 0.03]
const BRASS = [0.62, 0.44, 0.17]
const WICK_BURNT = [0.02, 0.016, 0.014]
const WICK_FRESH = [0.7, 0.68, 0.62]
const BULB_WARM = [1.0, 0.6, 0.27]
const FLAME_WARM = [1.0, 0.52, 0.2]

const BAUBLE_FINISHES = [
  { rgb: GOLD, smoothness: 0.93 },
  { rgb: GARNET, smoothness: 0.9 },
  { rgb: CHAMPAGNE, smoothness: 0.86 },
]

const indices = count => [...Array(count).keys()]
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

// Text orientation in world space plus a lookup of the cap top along x.
class TextFrame {
  #toWorld
  #topZ
  #frontSign
  alongX
  front
  up

  constructor(textLocalToWorld, textPositions, textIndices, viewerPos) {
    this.#toWorld = (x, y, z) => textLocalToWorld(x, y, z)
    this.#topZ = TextFrame.#capProfile(textPositions, textIndices)
    const nearSide = sign => Math.hypot(...sub(this.#toWorld(2.9, sign * TEXT_HALF_DEPTH, -0.25), viewerPos))
    this.#frontSign = nearSide(1) < nearSide(-1) ? 1 : -1
    const origin = this.#toWorld(0, 0, 0)
    this.alongX = normalize(sub(this.#toWorld(1, 0, 0), origin))
    this.front = normalize(sub(this.#toWorld(0, this.#frontSign, 0), origin))
    this.up = normalize(sub(this.#toWorld(0, 0, -1), origin))
  }

  get length() {
    return this.#topZ.length * TEXT_PROFILE_BIN
  }

  // World point on the front face at text-space (x, z).
  frontPoint(x, z) {
    return this.#toWorld(x, this.#frontSign * TEXT_HALF_DEPTH, z)
  }

  topZAt(x) {
    const bin = Math.max(0, Math.min(this.#topZ.length - 1, Math.floor(x / TEXT_PROFILE_BIN)))
    return this.#topZ[bin]
  }

  // World point on the cap top, midway through the extrusion.
  capPoint(x) {
    return this.#toWorld(x, 0, this.topZAt(x))
  }

  // Nearest x to `targetX` with a full-height cap at least ±halfWidth wide
  // around it that `accept(x)` also allows, so nothing perches on a corner.
  snapToCap(targetX, halfWidth = 0.03, accept = () => true) {
    const isCap = x => accept(x) && [-halfWidth, 0, halfWidth].every(offset => this.topZAt(x + offset) < FULL_CAP_TOP)
    for (let d = 0; d < 0.6; d += TEXT_PROFILE_BIN) {
      if (isCap(targetX - d)) return targetX - d
      if (isCap(targetX + d)) return targetX + d
    }
    return targetX
  }

  // Highest point of the lettering per x bin. Flat cap tops carry vertices only
  // at their corners, so each triangle's edges are intersected with every bin
  // centre they span rather than reading vertices alone.
  static #capProfile(positions, indices) {
    let maxX = 0
    for (let i = 0; i < positions.length; i += 3) maxX = Math.max(maxX, positions[i])
    const topZ = new Float32Array(Math.ceil(maxX / TEXT_PROFILE_BIN) + 1).fill(0)
    const x = v => positions[v * 3]
    const z = v => positions[v * 3 + 2]
    const edgeZAt = (a, b, xc) => {
      const dx = x(b) - x(a)
      if ((xc < x(a) && xc < x(b)) || (xc > x(a) && xc > x(b))) return 0
      return Math.abs(dx) < 1e-9 ? Math.min(z(a), z(b)) : z(a) + ((xc - x(a)) / dx) * (z(b) - z(a))
    }
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]]
      const first = Math.ceil(Math.min(x(a), x(b), x(c)) / TEXT_PROFILE_BIN - 0.5)
      const last = Math.floor(Math.max(x(a), x(b), x(c)) / TEXT_PROFILE_BIN - 0.5)
      for (let bin = Math.max(0, first); bin <= Math.min(topZ.length - 1, last); bin++) {
        const xc = (bin + 0.5) * TEXT_PROFILE_BIN
        topZ[bin] = Math.min(topZ[bin], edgeZAt(a, b, xc), edgeZAt(b, c, xc), edgeZAt(c, a, xc))
      }
    }
    return topZ
  }
}

// Runs in a worker (js/worker/advent-decorations.js).
export function buildAdventDecorations({ textModelMatrix, textPositions, textIndices, viewerPos, candles, lowSpec }) {
  const rng = new Prng(1224)
  const mesh = new MeshBuilder()
  const m = textModelMatrix
  const textLocalToWorld = (x, y, z) => [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ]
  const text = new TextFrame(textLocalToWorld, textPositions, textIndices, viewerPos)
  const bulbs = []
  const detail = lowSpec ? 0.55 : 1

  const garlandPath = buildGarlandPath(text)
  addFoliage(mesh, rng, garlandPath.points, false, GARLAND_RADIUS_WU, text.front, detail)
  addBulbs(bulbs, rng, garlandPath.points, text.front)
  garlandPath.anchors.forEach((anchor, i) => {
    const isEnd = i === 0 || i === garlandPath.anchors.length - 1
    addBow(mesh, rng, madd(anchor, text.front, GARLAND_RADIUS_WU * 0.9), text, isEnd ? 0.8 : 1)
    if (!isEnd) addBaubleCluster(mesh, rng, anchor, text)
  })
  garlandPath.swagLows.forEach((low, i) => {
    const finish = BAUBLE_FINISHES[(i + 1) % BAUBLE_FINISHES.length]
    addBauble(mesh, madd(low, text.front, 0.05), 0.11, 0.08 + rng.next() * 0.05, finish, text.alongX)
  })

  const collarBulbs = []
  const flames = addAdventCandles(mesh, rng, text, garlandPath.anchorXs, candles, collarBulbs, detail)
  return {
    ...mesh.build(),
    garland: { bulbs, lights: clusterBulbLights(bulbs, text.front, MAX_GARLAND_LIGHTS) },
    candles: {
      bulbs: collarBulbs,
      lights: clusterBulbLights(collarBulbs, [0, 1, 0], MAX_COLLAR_LIGHTS),
      flames,
    },
  }
}

// Garland
// #######

// Swags between anchors on the letter caps, each a catenary
// y = a·cosh(x/a) shaped to the requested sag, with short tails dropping off
// both ends of the lettering.
function buildGarlandPath(text) {
  const margin = 0.06
  const anchorXs = indices(ANCHOR_COUNT).map(i =>
    text.snapToCap(margin + ((text.length - 2 * margin) * i) / (ANCHOR_COUNT - 1))
  )
  const liftWu = GARLAND_RADIUS_WU * 0.55
  const standoffWu = GARLAND_RADIUS_WU * 0.85
  const anchors = anchorXs.map(x =>
    madd(madd(text.frontPoint(x, text.topZAt(x)), text.up, liftWu), text.front, standoffWu * 0.6)
  )

  const CATENARY_K = 1.3
  const catenary = t => (Math.cosh(CATENARY_K * (2 * t - 1)) - Math.cosh(CATENARY_K)) / (Math.cosh(CATENARY_K) - 1)
  const points = []
  const swagLows = []
  const tail = (anchor, outward) => {
    const steps = 14
    return indices(steps).map(i => {
      const t = i / (steps - 1)
      const dropWu = GARLAND_SAG_WU * 1.25 * t
      return madd(madd(madd(anchor, text.up, -dropWu), outward, 0.22 * Math.sin(t * Math.PI * 0.5)), text.front, standoffWu * 0.4 * t) // prettier-ignore
    })
  }

  points.push(...tail(anchors[0], scale(text.alongX, -1)).reverse())
  for (let s = 0; s < anchors.length - 1; s++) {
    const a = anchors[s]
    const b = anchors[s + 1]
    const steps = 48
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      const along = add(scale(a, 1 - t), scale(b, t))
      const hangWu = catenary(t) * GARLAND_SAG_WU // ≤ 0, deepest mid-span
      // The garland leans out from the face where it hangs lowest, as a heavy
      // swag does.
      const p = madd(madd(along, text.up, hangWu), text.front, standoffWu * 0.4 * -catenary(t))
      points.push(p)
      if (i === steps / 2) swagLows.push(p)
    }
  }
  points.push(...tail(anchors[anchors.length - 1], text.alongX).slice(1))
  return { points: resampleByArcLength(points, NEEDLE_SPACING_WU), anchors, anchorXs, swagLows }
}

// Needles in whorls around a spine. Each whorl leans its needles forward along
// the spine (as on a cut fir bough) and skips the side pressed against the
// letters, which no camera sees.
function addFoliage(mesh, rng, spine, closed, radiusWu, hiddenSide, detail) {
  const frames = rotationMinimizingFrames(spine, closed)
  const coreRadius = i => radiusWu * (0.3 + 0.06 * Math.sin(i * 0.37) + 0.04 * Math.sin(i * 0.11 + 1.7))
  mesh.tube(frames, 7, i => coreRadius(i), FIR_CORE, 0.05, closed)

  const whorlEvery = detail < 1 ? 2 : 1
  frames.forEach((frame, i) => {
    if (i % whorlEvery) return
    const tone = rng.next()
    for (let k = 0; k < NEEDLES_PER_WHORL; k++) {
      const angleRad = rng.next() * Math.PI * 2
      const outward = add(scale(frame.n, Math.cos(angleRad)), scale(frame.b, Math.sin(angleRad)))
      if (dot(outward, hiddenSide) < -0.6) continue
      const reach = rng.range(0.55, 1)
      const dir = normalize(add(add(outward, scale(frame.t, rng.range(0.35, 0.8))), scale(perpendicular(outward), rng.range(-0.25, 0.25)))) // prettier-ignore
      const base = madd(frame.p, outward, coreRadius(i) * rng.range(0.2, 0.9))
      const lengthWu = radiusWu * reach * rng.range(0.7, 0.95)
      // Nordmann needles show silver stomatal bands underneath.
      const silver = Math.max(0, -outward[1]) * 0.6
      const root = lerp3(lerp3(FIR_DARK, FIR_TIP, tone * 0.35), FIR_SILVER, silver)
      const tip = lerp3(lerp3(FIR_TIP, FIR_DARK, tone * 0.5), FIR_SILVER, silver)
      mesh.needle(base, dir, lengthWu, 0.016, outward, root, tip, 0.32)
    }
  })
}

// Bulbs sit on the visible face of the garland, half buried in the needles.
function addBulbs(bulbs, rng, spine, front) {
  const frames = rotationMinimizingFrames(resampleByArcLength(spine, BULB_SPACING_WU))
  frames.forEach((frame, i) => {
    if (i === 0 || i === frames.length - 1) return
    const angleRad = rng.range(-1.2, 1.2)
    const facing = normalize(sub(front, scale(frame.t, dot(front, frame.t))))
    const sideways = cross(frame.t, facing)
    const outward = add(scale(facing, Math.cos(angleRad)), scale(sideways, Math.sin(angleRad)))
    // A real 2700 K string has a little bulb-to-bulb spread in colour temperature.
    const warmth = rng.range(-0.06, 0.06)
    bulbs.push({
      pos: madd(frame.p, outward, GARLAND_RADIUS_WU * rng.range(0.6, 0.85)),
      radius: BULB_RADIUS_WU,
      color: [BULB_WARM[0], BULB_WARM[1] + warmth, BULB_WARM[2] + warmth * 1.5],
      seed: rng.next(),
    })
  })
}

// Consecutive bulbs merged into a handful of cast lights: a few dozen point
// lights light the letters as convincingly as a hundred-odd, at a fraction of
// the per-pixel cost.
function clusterBulbLights(bulbs, front, maxLights) {
  const perLight = Math.ceil(bulbs.length / maxLights)
  const lights = []
  for (let i = 0; i < bulbs.length; i += perLight) {
    const group = bulbs.slice(i, i + perLight)
    const centroid = scale(
      group.reduce((sum, b) => add(sum, b.pos), [0, 0, 0]),
      1 / group.length
    )
    lights.push({ pos: madd(centroid, front, 0.12), color: BULB_WARM, weight: group.length })
  }
  return lights
}

// Ornaments
// #########

function addBauble(mesh, hookPos, dropWu, radiusWu, finish, ribbonAcross) {
  const center = madd(hookPos, [0, -1, 0], dropWu + radiusWu)
  const capTop = madd(center, [0, 1, 0], radiusWu * 1.02)
  if (dropWu > 0.02) {
    const ribbonPoints = [hookPos, madd(capTop, [0, 1, 0], 0.03)]
    mesh.ribbon(
      ribbonPoints,
      [
        [1, 0, 0],
        [1, 0, 0],
      ],
      0.022,
      GOLD,
      0.7
    )
  }
  mesh.sphere(center, radiusWu, finish.rgb, finish.smoothness, 12, 20)
  mesh.lathe(madd(capTop, [0, 1, 0], -0.03), [0, 1, 0], [[0, 0], [radiusWu * 0.3, 0], [radiusWu * 0.3, 0.045], [0.01, 0.05], [0, 0.05]], 10, GOLD, 0.8) // prettier-ignore
}

function addBaubleCluster(mesh, rng, anchor, text) {
  const hook = madd(anchor, text.front, GARLAND_RADIUS_WU * 1.05)
  const drops = [0.28, 0.5, 0.36]
  const radii = [0.13, 0.16, 0.11]
  drops.forEach((drop, i) => {
    const offset = (i - 1) * 0.17
    const finish = BAUBLE_FINISHES[(i + Math.floor(rng.next() * 3)) % BAUBLE_FINISHES.length]
    const hookPos = madd(madd(hook, text.alongX, offset), text.front, 0.02 * i)
    addBauble(mesh, madd(hookPos, text.up, -0.1), drop, radii[i], finish, text.alongX)
  })
}

// A velvet bow facing out of the letter face: two loops, two tails with a
// little flutter, and a knot.
function addBow(mesh, rng, center, text, sizeScale) {
  const sizeWu = 0.34 * sizeScale
  const widthWu = 0.1 * sizeScale
  const { alongX: right, up, front } = text
  const local = (x, y, z) => add(add(add(center, scale(right, x)), scale(up, y)), scale(front, z))
  const steps = 28

  for (const side of [-1, 1]) {
    const loop = []
    for (let i = 0; i <= steps; i++) {
      const angleRad = (i / steps) * Math.PI * 2
      const x = side * sizeWu * 0.5 * (1 - Math.cos(angleRad))
      loop.push(local(x, sizeWu * 0.4 * Math.sin(angleRad) * side + Math.abs(x) * 0.25, 0.05 * Math.sin((i / steps) * Math.PI))) // prettier-ignore
    }
    mesh.ribbon(loop, ribbonWidths(loop, front), widthWu, VELVET, 0.18)

    const tail = []
    const flutter = rng.range(0.6, 1.2)
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      tail.push(local(side * sizeWu * (0.22 * t + 0.16 * t * t), -sizeWu * 1.35 * t, 0.04 * Math.sin(t * Math.PI * flutter))) // prettier-ignore
    }
    mesh.ribbon(tail, ribbonWidths(tail, front), widthWu * 0.9, VELVET, 0.18)
  }
  mesh.sphere(local(0, 0, 0.03), widthWu * 0.62, VELVET, 0.18, 8, 12, [1.1, 0.9, 0.7])
}

// Width direction lying in the bow's face plane, perpendicular to the centre
// line, tipped slightly toward the viewer so the loops read as volume.
function ribbonWidths(points, front) {
  return points.map((p, i) => {
    const tangent = normalize(sub(points[Math.min(points.length - 1, i + 1)], points[Math.max(0, i - 1)]))
    return normalize(madd(cross(front, tangent), front, 0.3))
  })
}

// Advent candles
// ##############

// Lit left to right in reading order. Each stands on a brass dish ringed by a
// fir collar with a few micro lights, centred in the letter's extrusion.
function addAdventCandles(mesh, rng, text, anchorXs, candles, bulbs, detail) {
  const up = [0, 1, 0]
  const clearOfBows = x => anchorXs.every(anchorX => Math.abs(x - anchorX) > CANDLE_CLEARANCE_FROM_BOW)
  const flames = []
  candles.forEach(({ lit, daysBurned }, i) => {
    const x = text.snapToCap(text.length * CANDLE_PLACEMENT[i], 0.05, clearOfBows)
    const foot = text.capPoint(x)
    mesh.lathe(foot, up, [[0, 0], [DISH_RADIUS_WU, 0], [DISH_RADIUS_WU, 0.035], [DISH_RADIUS_WU - 0.02, 0.04], [0, 0.03]], 32, BRASS, 0.85) // prettier-ignore
    const candleFoot = madd(foot, up, 0.03)
    const heightWu = CANDLE_HEIGHT_WU - daysBurned * CANDLE_BURN_PER_DAY_WU
    addCandle(mesh, rng, candleFoot, heightWu, lit, daysBurned)
    if (lit) flames.push({ pos: madd(candleFoot, up, heightWu + FLAME_LIFT_WU), color: FLAME_WARM, seed: rng.next() })

    const collarCenter = madd(foot, up, COLLAR_FOLIAGE_WU * 0.55)
    const steps = Math.round((Math.PI * 2 * COLLAR_RADIUS_WU) / NEEDLE_SPACING_WU)
    const ring = indices(steps).map(k => {
      const angleRad = (k / steps) * Math.PI * 2
      return add(collarCenter, [Math.cos(angleRad) * COLLAR_RADIUS_WU, 0, Math.sin(angleRad) * COLLAR_RADIUS_WU])
    })
    addFoliage(mesh, rng, ring, true, COLLAR_FOLIAGE_WU, [0, -1, 0], detail)

    const baubleAngleRad = rng.next() * Math.PI * 2
    indices(3).forEach(k => {
      const angleRad = baubleAngleRad + (k * Math.PI * 2) / 3
      const radial = [Math.cos(angleRad), 0, Math.sin(angleRad)]
      const finish = BAUBLE_FINISHES[(i + k) % BAUBLE_FINISHES.length]
      mesh.sphere(madd(madd(collarCenter, radial, COLLAR_RADIUS_WU + 0.05), up, 0.06), 0.065, finish.rgb, finish.smoothness, 10, 14) // prettier-ignore
    })
    indices(COLLAR_BULB_COUNT).forEach(k => {
      const angleRad = ((k + rng.range(-0.3, 0.3)) / COLLAR_BULB_COUNT) * Math.PI * 2
      const tubeRad = rng.range(-0.2, 1.0) * Math.PI * 0.5 // 0 = outer side, π/2 = top
      const radial = [Math.cos(angleRad), 0, Math.sin(angleRad)]
      const offset = madd(scale(radial, Math.cos(tubeRad)), up, Math.sin(tubeRad))
      bulbs.push({
        pos: madd(madd(collarCenter, radial, COLLAR_RADIUS_WU), offset, COLLAR_FOLIAGE_WU * rng.range(0.6, 0.85)),
        radius: COLLAR_BULB_RADIUS_WU,
        color: BULB_WARM,
        seed: rng.next(),
      })
    })
  })
  return flames
}

// A lit candle has burned a shallow pool into its top, with a raised rim and a
// drip or two down its side; an unlit one is still flat with a white wick.
function addCandle(mesh, rng, foot, heightWu, lit, daysBurned) {
  const up = [0, 1, 0]
  const r = CANDLE_RADIUS_WU
  const profile = lit
    ? [[0, 0], [r, 0], [r, heightWu - 0.015], [r * 0.96, heightWu], [r * 0.8, heightWu - 0.01], [r * 0.3, heightWu - 0.035], [0, heightWu - 0.04]] // prettier-ignore
    : [
        [0, 0],
        [r, 0],
        [r, heightWu - 0.01],
        [r * 0.97, heightWu],
        [0, heightWu],
      ]
  mesh.lathe(foot, up, profile, 28, CRIMSON_WAX, 0.42)

  const wickBase = heightWu - (lit ? 0.04 : 0)
  mesh.lathe(madd(foot, up, wickBase), up, [[0.009, 0], [0.009, 0.07], [0, 0.075]], 6, lit ? WICK_BURNT : WICK_FRESH, 0.1) // prettier-ignore

  const dripCount = lit ? Math.min(3, 1 + Math.floor(daysBurned / 5)) : 0
  for (let d = 0; d < dripCount; d++) {
    const angleRad = rng.next() * Math.PI * 2
    const lengthWu = rng.range(0.08, 0.22)
    const radial = [Math.cos(angleRad), 0, Math.sin(angleRad)]
    const center = madd(madd(foot, up, heightWu - lengthWu * 0.5), radial, r * 0.97)
    mesh.sphere(center, 0.028, CRIMSON_WAX, 0.5, 6, 8, [1, lengthWu / 0.056, 1])
  }
}
