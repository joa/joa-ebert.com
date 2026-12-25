// Firework Shells
// ###############
//
// The catalogue of effects. A shell is a list of layers, each one draw of up to
// a few hundred stars that share their physics; firework.wgsl evaluates every
// star's flight in closed form, so a layer is only a handful of constants.
//
// World units are metres: the shells climb, open and fall at the speeds of real
// 75–200 mm shells, which is what sells their size at this distance.

import { lerp } from "../../../shared/math-utils.js"

export const GRAVITY_WU_PER_SEC2 = 9.8

export const PATTERN_SPHERE = 0
export const PATTERN_RING = 1
export const PATTERN_CONE = 2
export const PATTERN_COMET = 3

// Emission colours of the metal salts in real stars, linear RGB.
export const STRONTIUM_RED = [1, 0.07, 0.045]
export const CALCIUM_ORANGE = [1, 0.27, 0.04]
export const SODIUM_YELLOW = [1, 0.62, 0.12]
export const BARIUM_GREEN = [0.14, 1, 0.2]
export const COPPER_BLUE = [0.1, 0.27, 1]
export const COPPER_AQUA = [0.12, 0.85, 0.95]
export const POTASSIUM_VIOLET = [0.52, 0.14, 1]
export const MAGNESIUM_WHITE = [0.9, 0.95, 1]
// Incandescent sparks: charcoal burns cooler than titanium.
export const CHARCOAL_GOLD = [1, 0.46, 0.1]
export const BROCADE_GOLD = [1, 0.62, 0.2]
export const TITANIUM_SILVER = [1, 0.88, 0.72]

// Star colour, the colour it changes to, and the pistil at its heart.
const PALETTES = [
  [STRONTIUM_RED, MAGNESIUM_WHITE, COPPER_AQUA],
  [COPPER_BLUE, SODIUM_YELLOW, STRONTIUM_RED],
  [BARIUM_GREEN, POTASSIUM_VIOLET, SODIUM_YELLOW],
  [POTASSIUM_VIOLET, BARIUM_GREEN, MAGNESIUM_WHITE],
  [CALCIUM_ORANGE, COPPER_BLUE, COPPER_AQUA],
  [COPPER_AQUA, STRONTIUM_RED, SODIUM_YELLOW],
  [BROCADE_GOLD, STRONTIUM_RED, COPPER_BLUE],
  [STRONTIUM_RED, BARIUM_GREEN, SODIUM_YELLOW],
]

export const pick = list => list[Math.floor(Math.random() * list.length)]
export const randomIn = (min, max) => lerp(min, max, Math.random())
export const pickPalette = () => pick(PALETTES)

function randomUnitVector() {
  const y = randomIn(-1, 1)
  const angleRad = Math.random() * 2 * Math.PI
  const r = Math.sqrt(1 - y * y)
  return [r * Math.cos(angleRad), y, r * Math.sin(angleRad)]
}

const LAYER_DEFAULTS = {
  pattern: PATTERN_SPHERE,
  starCount: 1,
  speed: 0, // wu/s at the break
  speedJitter: 0.05,
  dragPerSec: 2,
  burnSec: 2,
  burnJitter: 0.1,
  tailSec: 0.3,
  tailWidthWu: 0.25,
  tailGain: 1,
  tailColor: CHARCOAL_GOLD,
  color: MAGNESIUM_WHITE,
  endColor: null,
  colorChangeAt: 2, // share of the burn; past 1 never changes
  headSizeWu: 0.3,
  headGain: 1,
  glitter: 0,
  strobe: 0,
  crackle: 0,
  splitAt: 0, // share of the burn after which each star breaks in four
  axis: [0, 1, 0],
  coneRad: 0,
}

const layer = props => ({ ...LAYER_DEFAULTS, seed: Math.random() * 1000, ...props })

// Under linear drag a star launched at v travels v / k in total.
const speedForRadius = (radiusWu, dragPerSec) => radiusWu * dragPerSec

// `light` is what the burst casts on the scene: `gain` for its burning stars,
// `flash` for the bursting charge.
const shell = (layers, light) => ({ layers, light: { gain: 1, flash: 1, crackle: 0, ...light } })

function pistil(radiusWu, color) {
  const dragPerSec = 2.2
  return layer({ starCount: 46, speed: speedForRadius(radiusWu * 0.42, dragPerSec), dragPerSec, burnSec: 1.7, color, tailSec: 0.12, tailColor: color, tailGain: 0.5 }) // prettier-ignore
}

export const SHELLS = {
  // Bare stars, no tail to speak of: a clean ball that changes colour at once.
  peony(radiusWu, [color, endColor, pistilColor] = pickPalette()) {
    const dragPerSec = 2.3
    const burnSec = randomIn(2, 2.5)
    return shell(
      [
        layer({ starCount: 210, speed: speedForRadius(radiusWu, dragPerSec), dragPerSec, burnSec, color, endColor, colorChangeAt: 0.5, tailSec: 0.2, tailColor: color, tailGain: 0.7 }), // prettier-ignore
        pistil(radiusWu, pistilColor),
      ],
      { color, endColor, colorChangeAt: 0.5, burnSec }
    )
  },

  // Every star draws a line of sparks from the centre: the classic flower.
  chrysanthemum(radiusWu, [color, endColor] = pickPalette()) {
    const dragPerSec = 1.8
    const burnSec = randomIn(2.4, 3)
    return shell(
      [layer({ starCount: 170, speed: speedForRadius(radiusWu * 1.05, dragPerSec), dragPerSec, burnSec, color, endColor, colorChangeAt: 0.62, tailSec: 0.95, tailWidthWu: 0.3, tailGain: 1.1, tailColor: CHARCOAL_GOLD, glitter: 0.5 })], // prettier-ignore
      { color, endColor, colorChangeAt: 0.62, burnSec }
    )
  },

  // Brocade crown: hangs in the sky for seconds and rains gold to the ground.
  kamuro(radiusWu) {
    const dragPerSec = 1.25
    const burnSec = randomIn(4.2, 5)
    return shell(
      [layer({ starCount: 230, speed: speedForRadius(radiusWu * 1.05, dragPerSec), dragPerSec, speedJitter: 0.08, burnSec, burnJitter: 0.16, color: BROCADE_GOLD, headGain: 0.35, tailSec: 1.7, tailWidthWu: 0.42, tailGain: 1.5, tailColor: BROCADE_GOLD, glitter: 0.85 })], // prettier-ignore
      { color: BROCADE_GOLD, burnSec, gain: 1.1 }
    )
  },

  // Charcoal willow: dimmer, redder, longer still.
  willow(radiusWu) {
    const dragPerSec = 1.0
    const burnSec = randomIn(4.8, 5.6)
    return shell(
      [layer({ starCount: 120, speed: speedForRadius(radiusWu * 0.95, dragPerSec), dragPerSec, speedJitter: 0.14, burnSec, burnJitter: 0.2, color: CHARCOAL_GOLD, headGain: 0.25, tailSec: 2.3, tailWidthWu: 0.45, tailGain: 1.2, tailColor: CHARCOAL_GOLD, glitter: 0.7 })], // prettier-ignore
      { color: CHARCOAL_GOLD, burnSec, gain: 0.7, flash: 0.6 }
    )
  },

  // A dozen thick comets arching over like fronds.
  palm(radiusWu, [color] = pickPalette()) {
    const dragPerSec = 1.3
    const burnSec = 2.8
    return shell(
      [
        layer({ starCount: 15, speed: speedForRadius(radiusWu * 1.15, dragPerSec), dragPerSec, speedJitter: 0.12, burnSec, color: BROCADE_GOLD, headSizeWu: 0.75, headGain: 1.3, tailSec: 1.35, tailWidthWu: 1.0, tailGain: 2.6, tailColor: BROCADE_GOLD, glitter: 0.75 }), // prettier-ignore
        pistil(radiusWu * 0.9, color),
      ],
      { color: BROCADE_GOLD, burnSec, gain: 0.8 }
    )
  },

  // Stars that each break into a cross.
  crossette(radiusWu, [color] = pickPalette()) {
    const dragPerSec = 1.7
    const burnSec = 2.3
    return shell(
      [layer({ starCount: 88, speed: speedForRadius(radiusWu * 0.85, dragPerSec), dragPerSec, burnSec, burnJitter: 0.03, color, headSizeWu: 0.5, headGain: 1.2, tailSec: 0.55, tailWidthWu: 0.35, tailGain: 1.6, tailColor: TITANIUM_SILVER, glitter: 0.4, splitAt: 0.38 })], // prettier-ignore
      { color, burnSec, gain: 0.8 }
    )
  },

  // Gold crown whose stars die in a cloud of white crackle.
  crackle(radiusWu, [color] = pickPalette()) {
    const dragPerSec = 1.7
    const burnSec = 2.1
    return shell(
      [layer({ starCount: 190, speed: speedForRadius(radiusWu, dragPerSec), dragPerSec, burnSec, burnJitter: 0.18, color, tailSec: 0.7, tailGain: 1.1, tailColor: CHARCOAL_GOLD, glitter: 0.6, crackle: 1 })], // prettier-ignore
      { color, burnSec: burnSec + 0.7, crackle: 1 }
    )
  },

  // White stars that blink at random while they sink.
  strobe(radiusWu) {
    const dragPerSec = 2.4
    const burnSec = randomIn(4, 5)
    return shell(
      [layer({ starCount: 150, speed: speedForRadius(radiusWu * 0.9, dragPerSec), dragPerSec, speedJitter: 0.25, burnSec, burnJitter: 0.2, color: MAGNESIUM_WHITE, headSizeWu: 0.5, tailSec: 0.25, tailGain: 0.25, tailColor: CHARCOAL_GOLD, strobe: 1 })], // prettier-ignore
      { color: MAGNESIUM_WHITE, burnSec, gain: 0.45, crackle: 0.5 }
    )
  },

  // A tilted ring around a ball.
  saturn(radiusWu, [color, , ringColor] = pickPalette()) {
    const dragPerSec = 2.2
    const burnSec = 2.3
    return shell(
      [
        layer({ starCount: 120, speed: speedForRadius(radiusWu * 0.62, dragPerSec), dragPerSec, burnSec, color, tailSec: 0.2, tailColor: color, tailGain: 0.6 }), // prettier-ignore
        layer({ pattern: PATTERN_RING, starCount: 72, axis: randomUnitVector(), speed: speedForRadius(radiusWu * 1.15, dragPerSec), speedJitter: 0.015, dragPerSec, burnSec, color: ringColor, headSizeWu: 0.5, tailSec: 0.3, tailColor: ringColor }), // prettier-ignore
      ],
      { color, burnSec }
    )
  },
}

// Fired from the ground: a spray of comets, out as fast as they came.
export function mine(heightWu, coneRad, axis, [color] = pickPalette()) {
  const dragPerSec = 1.3
  const burnSec = 1.9
  // Peak height under drag is close to 0.72 v / k at these speeds.
  const speed = (heightWu * dragPerSec) / 0.72
  return shell(
    [layer({ pattern: PATTERN_CONE, starCount: 56, axis, coneRad, speed, speedJitter: 0.35, dragPerSec, burnSec, burnJitter: 0.25, color, tailSec: 0.7, tailWidthWu: 0.35, tailGain: 1.3, tailColor: BROCADE_GOLD, glitter: 0.5 })], // prettier-ignore
    { color, burnSec, gain: 0.5, flash: 0.5 }
  )
}

// Velocity that carries a body from `from` to `to` in `flightSec` against
// gravity and linear drag (the inverse of ballistic() in firework.wgsl).
function launchVelocity(from, to, flightSec, dragPerSec) {
  const reach = (1 - Math.exp(-dragPerSec * flightSec)) / dragPerSec
  return from.map((start, axis) => {
    const terminal = axis === 1 ? -GRAVITY_WU_PER_SEC2 / dragPerSec : 0
    return terminal + (to[axis] - start - terminal * flightSec) / reach
  })
}

// The tail of a shell on its way up, or a comet fired for its own sake.
export function comet(from, to, flightSec, { bright = false, color = BROCADE_GOLD } = {}) {
  const dragPerSec = 0.35
  return layer({
    pattern: PATTERN_COMET,
    velocity: launchVelocity(from, to, flightSec, dragPerSec),
    dragPerSec,
    burnSec: flightSec,
    burnJitter: 0,
    color,
    headSizeWu: bright ? 0.7 : 0.35,
    headGain: bright ? 1.4 : 0.6,
    tailSec: bright ? 0.95 : 0.6,
    tailWidthWu: bright ? 0.8 : 0.4,
    tailGain: bright ? 2.4 : 1.4,
    tailColor: BROCADE_GOLD,
    glitter: 0.7,
  })
}
