// Intro Animation
// ###############
//
// "First Light": one unbroken winter dawn, played once on the first visit.
//
//   1  Frost       blue hour, macro in the grass; the name is bokeh until a rack
//                  focus and a slow boom lift it into view
//   2  The Name    long-lens frontal truck over the ground fog
//   3  First Light the sun rises along the row of letters and crests the "M"
//   4  The Bike    quiet detail
//   5  Now         wide master; the day runs to the visitor's hour and weather
//                  and the camera settles into the resting view
//
// Long lenses, shallow focus, slow motivated moves and dissolves instead of
// cuts are what keep it reading as photographed rather than game footage.
// Times are given as sun elevations, solved to clock hours for the visitor's
// date and timezone, so the light is the same in any season.

import S from "./settings.js"
import { solarElevationAzimuth, dateForLocalHour } from "./solar.js"

const DEG_TO_RAD = Math.PI / 180
const DESKTOP_FOV_DEG = 90
const HOURS_PER_SCAN_STEP = 0.25
const BISECTION_STEPS = 24

// Middle of "JOA-EBERT", middle of the whole text, and the bike.
const NAME_CENTER = [-7.65, 1.3, 7.51]
const TEXT_CENTER = [-11.07, 2.4, 6.4]
const BIKE = [-5.9, 1.35, 8.3]

function sunAt(hour) {
  return solarElevationAzimuth(dateForLocalHour(hour))
}

// Clock hour at which the rising sun reaches `elevationDeg`. Bisection between
// the last scan sample below the target and the first one above it, on the
// morning branch; clamps to solar noon when the sun never gets that high.
function risingHourAt(elevationDeg) {
  let noonHour = 12
  let noonElevationDeg = -90
  for (let hour = 0; hour <= 24; hour += HOURS_PER_SCAN_STEP) {
    const { elevationDeg: e } = sunAt(hour)
    if (e > noonElevationDeg) [noonHour, noonElevationDeg] = [hour, e]
  }
  if (noonElevationDeg <= elevationDeg) return noonHour

  let below = noonHour
  while (below > noonHour - 24 && sunAt(below).elevationDeg > elevationDeg) below -= HOURS_PER_SCAN_STEP
  let above = noonHour
  for (let i = 0; i < BISECTION_STEPS; i++) {
    const mid = (below + above) / 2
    if (sunAt(mid).elevationDeg < elevationDeg) below = mid
    else above = mid
  }
  return (above + 24) % 24
}

function currentHour() {
  const now = new Date()
  return now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600
}

// A morning that crosses midnight on the visitor's clock (the sun is the
// location's) must still run forward: 23.4 → 0.3 becomes 23.4 → 24.3.
function forwardHours(fromHour, toHour) {
  return { from: fromHour, to: toHour < fromHour ? toHour + 24 : toHour }
}

// The last shot runs the clock forward to now (through sunset when the visit is
// in the evening), but steps back when now is only a little before the dawn.
function hourToward(fromHour, toHour) {
  const aheadHours = (((toHour - fromHour) % 24) + 24) % 24
  return aheadHours > 21 ? fromHour + aheadHours - 24 : fromHour + aheadHours
}

// A portrait phone sees ~95° across at its 111° vertical lens, against ~75° for
// the desktop header at 30°: scaling the zoom keeps the horizontal framing.
const MOBILE_ZOOM_SCALE = 0.4

// Lens zoom that turns the desktop field of view into `fovDeg` (vertical).
function lens(fovDeg) {
  const zoom = Math.tan((DESKTOP_FOV_DEG / 2) * DEG_TO_RAD) / Math.tan((fovDeg / 2) * DEG_TO_RAD)
  return S.isMobile ? Math.max(1, zoom * MOBILE_ZOOM_SCALE) : zoom
}
const exposure = (from, to = from) => ({ from, to, relative: true })
const focus = keys => (S.isMobile ? { depthOfField: 0 } : keys)

// cloudCoverage is the clear share of the sky: 1 is cloudless.
const CLEAR_SKY = { cloudCoverage: 1, rain: 0, snow: 0, wetness: 0 }
// Adaptive quality pauses while the intro plays, so the intro carries its own
// budget, measured to hold 60 fps on an M1 Pro at 3024×1066 (the Retina header).
// A render scale of 0.75 still leaves 1.5 px per CSS px and hides under the
// long-lens depth of field; it is held for the whole intro because every change
// rebuilds the render targets. On phones the march counts would otherwise run
// at their desktop defaults.
const BUDGET = S.isMobile
  ? { godRaySteps: 32, fogSteps: 8 }
  : { renderScale: 0.75, grassDenseDensity: 0.6, cloudSteps: 10, cloudShadowSteps: 2, fogSteps: 8 }
// The last shot opens on the live sky over the whole field: the widest view
// with real clouds, so it marches them more coarsely.
const WIDE_SKY_BUDGET = S.isMobile ? {} : { cloudSteps: 6, cloudShadowSteps: 1, shadowGrassDensity: 0.5 }

// `groundAt(x, z)` is the terrain height, needed to land exactly where the
// idle camera settles: y = idleY + ground / (2 − timeInertia) (the fixed point
// of the two easing steps in Renderer.#updateCamera). `nameIsLit` says whether
// festive lights hang on the text: their bokeh carries the opening, so without
// them the rack focus comes earlier.
export function buildIntro({ groundAt, nameIsLit }) {
  const rack = nameIsLit ? { t0: 0.5, t1: 0.95 } : { t0: 0.3, t1: 0.8 }
  const frostHour = risingHourAt(-6.5)
  const detailHour = risingHourAt(9.8)
  const sunRise = forwardHours(risingHourAt(1.4), risingHourAt(6.6))

  const frost = {
    durationSec: 9,
    transition: { type: "fade", durationSec: 2.5 },
    from: [-3.45, 0.6, -4.75],
    to: [-3.8, 1.04, -4.95],
    height: { from: 0.6, to: 1.04, t0: rack.t0 - 0.05, t1: 1, ease: "inOutCubic" },
    target: { from: NAME_CENTER, to: [NAME_CENTER[0], 1.5, NAME_CENTER[2]] },
    params: {
      ...CLEAR_SKY,
      timeOfDay: frostHour,
      lensZoom: lens(30),
      cgExposure: exposure(1.3),
      ...focus({
        depthOfField: { from: 4.5, to: 4, ...rack },
        dofBlurNear: { from: 0.2, to: 1.2, ...rack, log: true },
        dofFocusNear: { from: 0.5, to: 5, ...rack, log: true },
        dofFocusFar: { from: 1.6, to: 10000, ...rack, log: true },
        dofBlurFar: { from: 7, to: 10001, ...rack, log: true },
      }),
    },
  }

  const theName = {
    durationSec: 8,
    transition: { type: "dissolve", durationSec: 1.2 },
    from: [-2.07, 1.72, -16.44],
    to: [-5.39, 1.73, -15.93],
    target: TEXT_CENTER,
    simTimeScaleCap: 2,
    params: {
      ...CLEAR_SKY,
      // Not past −3°: above that the long-lens sky turns a muddy brown.
      timeOfDay: forwardHours(risingHourAt(-6), risingHourAt(-3.4)),
      lensZoom: lens(30),
      cgExposure: exposure(1.2, 1.25),
      ...focus({ depthOfField: 2.5, dofBlurNear: 2, dofFocusNear: 9, dofFocusFar: null, dofBlurFar: null }),
    },
  }

  const firstLight = {
    durationSec: 10,
    transition: { type: "dissolve", durationSec: 1.5 },
    ease: "outSine",
    from: [-27.6, 1.89, -4.23],
    to: [-26.3, 1.7, -3.5],
    target: [-5.36, 2.6, 8.25],
    simTimeScaleCap: 2,
    params: {
      ...CLEAR_SKY,
      timeOfDay: sunRise,
      lensZoom: lens(35),
      cgExposure: exposure(1.6, 1.4),
      cgSaturation: { from: 1.2, to: 1.14 },
      godRayIntensity: { from: 3.3, to: 3.0 },
      godRayDecay: { from: 0.99, to: 0.95 },
      lensFlareIntensity: { from: 0.25, to: 0.8 },
      ...focus({ depthOfField: 2.5, dofBlurNear: 1.5, dofFocusNear: 7 }),
    },
  }

  const theBike = {
    durationSec: 6,
    transition: { type: "dissolve", durationSec: 1 },
    from: [-3.04, 1.35, 4.81],
    to: [-3.95, 1.32, 4.7],
    target: BIKE,
    params: {
      timeOfDay: detailHour,
      lensZoom: lens(40),
      cgExposure: null,
      godRayIntensity: null,
      godRayDecay: null,
      lensFlareIntensity: null,
      ...focus({ depthOfField: 3, dofBlurNear: 1, dofFocusNear: 3, dofFocusFar: { from: 7, to: 6 }, dofBlurFar: { from: 25, to: 22 } }), // prettier-ignore
    },
  }

  const [restX, , restZ] = S.initPos
  const restY = S.idleY + groundAt(restX, restZ) / (2 - S.timeInertia)
  const now = {
    durationSec: 10,
    transition: { type: "dissolve", durationSec: 1.2 },
    from: [-2.32, 1.47, -10.37],
    to: [restX, restY, restZ],
    lookDir: { from: [-5, 1.5, 10], to: S.initLookAt },
    params: {
      timeOfDay: { from: detailHour, to: hourToward(detailHour, currentHour()), t0: 0.1, t1: 0.9, ease: "inOutSine" },
      rain: { from: 0, to: "live", t0: 0.5 },
      snow: { from: 0, to: "live", t0: 0.5 },
      wetness: { from: 0, to: "live", t0: 0.5 },
      // Mobile skips the bike shot, so every intro look is released here too.
      lensZoom: null,
      cloudCoverage: null,
      cgExposure: null,
      cgSaturation: null,
      godRayIntensity: null,
      godRayDecay: null,
      lensFlareIntensity: null,
      depthOfField: null,
      dofBlurNear: null,
      dofFocusNear: null,
      dofFocusFar: null,
      dofBlurFar: null,
      ...WIDE_SKY_BUDGET,
    },
  }

  // Mobile keeps the three wide shots: the macro and detail shots need the long
  // lens and depth of field that phones do without.
  const withBudget = shot => ({ ...shot, params: { ...BUDGET, ...shot.params } })
  if (!S.isMobile) return [frost, theName, firstLight, theBike, now].map(withBudget)
  return [{ ...theName, transition: frost.transition }, firstLight, now].map(withBudget)
}
