import S from "./settings.js"
import { lerp, smoothstep } from "./math-utils.js"
import { solarElevationAzimuth, solarDirection, dateForLocalHour, LOCATION_CLOCK_OFFSET_HOURS } from "./solar.js"
import { Prng } from "./prng.js"
import { dayOfYear } from "./season.js"
import { SnowForecast, dateSeed, snowSeasonGate } from "./snow-weather.js"

const seed = dateSeed(S.date)
const rng = new Prng(seed)

const PERIOD_NIGHT = "night"
const PERIOD_DAWN = "dawn"
const PERIOD_GOLDEN = "golden"
const PERIOD_DAY = "day"

const RAINY_DAY = rng.next() > 0.65
const CLOUDY_DAY = rng.next() <= 0.5

const pickCloudParameters = () => {
  if (!RAINY_DAY && CLOUDY_DAY) {
    const cloudTop = 130.0 + (rng.next() - 0.5) * 10.0
    return {
      cloudBase: cloudTop - (30.0 + rng.next() * 50.0),
      cloudTop,
      cloudCoverage: 0.39 + (rng.next() - 0.5) * 0.1,
      cloudSigmaE: 0.09 + (rng.next() - 0.5) * 0.005,
    }
  }

  return {
    cloudBase: 65.0 - rng.next() * 15.0,
    cloudTop: 89.0 + rng.next() * 11.0,
    cloudCoverage: 0.55 + (rng.next() - 0.5) * 0.1,
    cloudSigmaE: 0.01 + rng.next() * 0.05,
  }
}

const fogQuality = S.lowSpec ? 0.0 : 1.0
const SNOW = new SnowForecast(S.date)
// The rain draw always happens so the daily stream stays aligned; on a snow day
// the precipitation falls as snow instead.
const rainDraw = RAINY_DAY ? 0.3 + rng.next() * 0.7 : 0.0
const rain = SNOW.isSnowDay ? 0.0 : rainDraw
const { cloudBase, cloudTop, cloudCoverage, cloudSigmaE } = pickCloudParameters()
const cloudSteps = S.lowSpec ? 12 : 16
// Weather-cell organisation: how far coverage swings between a cell and the lane
// beside it, and how wide a cell is. See weatherField() in sky.wgsl.
const cloudClumping = 0.3
const cloudClumpScale = 320.0
// Coverage raise at the cloud base so undersides follow the noise instead of a plane.
const cloudBaseLift = 0.12
const cloudShadowSteps = S.lowSpec ? 2 : 3
// Fixed, never adaptive (see adaptive-quality.js); the range is barely visible.
const mountainSteps = S.lowSpec ? 16 : 32
const overcast = 0.01
const forestCoverage = 0.6
const depthOfField = 1.2
const dofFocusNear = 1.0
const dofFocusFar = 980
const dofBlurNear = 0.5
const dofBlurFar = 1055
const rainbowIntensity = 0.43
const grassHeightFactor = 0.6
const grassWidthFactor = 0.3
const grassDroop = 0.9
const grassBladeShading = 0.55
const grassPhotoDetail = 0.7
const seedHeads = 0.7
const nettles = 1.0
const moss = 0.9
const flowerSway = 0.6
const flowerAlpha = 0.77
const respiratoryRate = 12
const seasonDay = dayOfYear(S.date)
const heartRate = 50

const HOUR_00 = {
  hour: 0,
  overcast: 0.2,
  zenithColor: { r: 0.06, g: 0.06, b: 0.24 },
  horizonColor: { r: 0.05, g: 0.05, b: 0.14 },
  ambientIntensity: 0.16,
  fogDensity: 0.17,
  fogHeightFalloff: 0.5,
  fogIntensity: 0.8,
  fogQuality,
  colorTemperature: -0.6,
  bloomIntensity: 0.04,
  bloomThreshold: 1.15,
  godRayIntensity: 0.0,
  godRayDecay: 0.8,
  ssaoIntensity: 0.27,
  chromaticAberration: 0.008,
  cgExposure: 0.9,
  cgContrast: 1.28,
  cgSaturation: 0.98,
  cgLift: [0.02, 0.04, 0.1],
  windStrength: 0.12,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage: cloudCoverage * Math.max(1.0, Math.min(1.25 - rain, 1.25)),
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 0.0,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity: 0,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
}

const HOUR_04 = {
  hour: 4,
  overcast: 0.1,
  zenithColor: { r: 0.0, g: 0.08, b: 0.24 },
  horizonColor: { r: 0.14, g: 0.19, b: 0.28 },
  ambientIntensity: 0.48,
  fogDensity: 0.17,
  fogHeightFalloff: 0.6,
  fogIntensity: 0.8,
  fogQuality,
  colorTemperature: -0.5,
  bloomIntensity: 0.05,
  bloomThreshold: 1.15,
  godRayIntensity: 0.0,
  godRayDecay: 0.8,
  ssaoIntensity: 0.23,
  chromaticAberration: 0.008,
  cgExposure: 1.0,
  cgContrast: 1.25,
  cgSaturation: 0.93,
  cgLift: [0.02, 0.04, 0.09],
  windStrength: 0.13,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage: cloudCoverage * Math.max(1.0, Math.min(1.125 - rain, 1.125)),
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 0.1,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity: 0,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
}

const HOUR_05_30 = {
  hour: 5.5,
  overcast: 0.02,
  turbidity: 2.02,
  dewAmount: 0.72,
  zenithColor: { r: 0.12, g: 0.1, b: 0.28 },
  horizonColor: { r: 0.38, g: 0.22, b: 0.22 },
  ambientIntensity: 0.68,
  fogDensity: 0.17,
  fogHeightFalloff: 0.9,
  fogIntensity: 0.6,
  fogQuality,
  colorTemperature: 0.1,
  bloomIntensity: 0.1,
  bloomThreshold: 1.1,
  godRayIntensity: 3.2,
  godRayDecay: 0.99,
  ssaoIntensity: 0.2,
  chromaticAberration: 0.006,
  cgExposure: 1.0,
  cgContrast: 1.15,
  cgSaturation: 0.9,
  cgLift: [0.03, 0.02, 0.02],
  windStrength: 0.16,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage,
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 0.2,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
}

const HOUR_06_30 = {
  hour: 6.5,
  overcast: 0.22,
  turbidity: 2.44,
  dewAmount: 0.55,
  zenithColor: { r: 0.18, g: 0.22, b: 0.48 },
  horizonColor: { r: 0.78, g: 0.46, b: 0.24 },
  ambientIntensity: 0.78,
  fogDensity: 0.05,
  fogHeightFalloff: 2.5,
  fogIntensity: 0.5,
  fogQuality,
  colorTemperature: 0.55,
  bloomIntensity: 0.1,
  bloomThreshold: 0.91,
  godRayIntensity: 3.9,
  godRayDecay: 0.99,
  ssaoIntensity: 0.1,
  chromaticAberration: 0.004,
  cgExposure: 1.0,
  cgContrast: 1.12,
  cgSaturation: 0.98,
  cgLift: [0.04, 0.03, 0.01],
  windStrength: 0.18,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage,
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 0.42,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
}

const HOUR_08 = {
  hour: 8,
  overcast,
  turbidity: 2.33,
  dewAmount: 0.4,
  zenithColor: { r: 0.24, g: 0.42, b: 0.78 },
  horizonColor: { r: 0.76, g: 0.72, b: 0.62 },
  ambientIntensity: 0.82,
  fogDensity: 0.0282,
  fogHeightFalloff: 3.05,
  fogIntensity: 1.0,
  fogQuality,
  colorTemperature: 0.3,
  bloomIntensity: 0.17,
  bloomThreshold: 0.96,
  godRayIntensity: 1.45,
  godRayDecay: 0.72,
  ssaoIntensity: 0.2,
  chromaticAberration: 0.0035,
  cgExposure: 1.0,
  cgContrast: 1.08,
  cgSaturation: 1.12,
  cgLift: [0.01, 0.01, 0.01],
  windStrength: 0.12,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage,
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 0.7,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
  bikeLightCast: 0.5,
}

const HOUR_10 = {
  hour: 10,
  overcast: 0.2,
  turbidity: 2.4,
  zenithColor: { r: 0.18, g: 0.4, b: 0.86 },
  horizonColor: { r: 0.68, g: 0.82, b: 0.98 },
  ambientIntensity: 0.88,
  fogDensity: 0.014,
  fogHeightFalloff: 0.2,
  fogIntensity: 1.0,
  fogQuality,
  colorTemperature: 0.06,
  bloomIntensity: 0.1,
  bloomThreshold: 0.99,
  godRayIntensity: 1.1,
  godRayDecay: 0.75,
  ssaoIntensity: 0.2,
  chromaticAberration: 0.003,
  cgExposure: 1.1,
  cgContrast: 1.06,
  cgSaturation: 1.15,
  cgLift: [0.0, 0.01, 0.01],
  windStrength: 0.2,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage,
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 1.0,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
  bikeLightCast: 0.2,
}

const HOUR_12 = {
  hour: 12,
  overcast: 0.14,
  turbidity: 2.72,
  zenithColor: { r: 0.16, g: 0.42, b: 0.9 },
  horizonColor: { r: 0.66, g: 0.8, b: 0.98 },
  ambientIntensity: 1.0,
  fogDensity: 0.012,
  fogHeightFalloff: 0.15,
  fogIntensity: 1.0,
  fogQuality,
  colorTemperature: 0.0,
  bloomIntensity: 0.18,
  bloomThreshold: 0.92,
  godRayIntensity: 1.08,
  godRayDecay: 0.75,
  ssaoIntensity: 0.1,
  chromaticAberration: 0.003,
  cgExposure: 1.2,
  cgContrast: 1.09,
  cgSaturation: 1.4,
  cgLift: [0.0, 0.0, 0.01],
  windStrength: 0.2,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage: cloudCoverage * 0.9,
  cloudSigmaE: cloudSigmaE * 0.75,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 1.2,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity: 0,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
  bikeLightCast: 0.2,
}

const HOUR_16 = {
  hour: 16,
  overcast: 0.32,
  turbidity: 2.39,
  zenithColor: { r: 0.2, g: 0.44, b: 0.86 },
  horizonColor: { r: 0.66, g: 0.8, b: 0.97 },
  ambientIntensity: 0.9,
  fogDensity: 0.014,
  fogHeightFalloff: 0.2,
  fogIntensity: 1.0,
  fogQuality,
  colorTemperature: 0.28,
  bloomIntensity: 0.2,
  bloomThreshold: 0.92,
  godRayIntensity: 1.18,
  godRayDecay: 0.74,
  ssaoIntensity: 0.2,
  chromaticAberration: 0.003,
  cgExposure: 1.1,
  cgContrast: 1.09,
  cgSaturation: 1.28,
  cgLift: [0.0, 0.0, 0.01],
  windStrength: 0.22,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage,
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 0.8,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
  bikeLightCast: 0.75,
}

const HOUR_18 = {
  hour: 18,
  overcast: 0.69,
  turbidity: 2.7,
  zenithColor: { r: 0.28, g: 0.42, b: 0.72 },
  horizonColor: { r: 0.82, g: 0.55, b: 0.32 },
  ambientIntensity: 0.68,
  fogDensity: 0.016,
  fogHeightFalloff: 0.5,
  fogIntensity: 0.15,
  fogQuality,
  colorTemperature: 0.65,
  bloomIntensity: 0.17,
  bloomThreshold: 0.96,
  godRayIntensity: 3.9,
  godRayDecay: 0.955,
  ssaoIntensity: 0.2,
  chromaticAberration: 0.007,
  cgExposure: 1.0,
  cgContrast: 1.1,
  cgSaturation: 1.15,
  cgLift: [0.04, 0.03, 0.01],
  windStrength: 0.25,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage,
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 0.42,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
  bikeLightCast: 1.0,
}

const HOUR_19_30 = {
  hour: 19.5,
  overcast: 0.53,
  turbidity: 2.0,
  zenithColor: { r: 0.29, g: 0.45, b: 0.82 },
  horizonColor: { r: 0.72, g: 0.66, b: 0.58 },
  ambientIntensity: 0.58,
  fogDensity: 0.0535,
  fogHeightFalloff: 0.2,
  fogIntensity: 0.2,
  fogQuality,
  colorTemperature: 0.45,
  bloomIntensity: 0.14,
  bloomThreshold: 1.1,
  godRayIntensity: 3.3,
  godRayDecay: 1.0,
  ssaoIntensity: 0.16,
  chromaticAberration: 0.007,
  cgExposure: 1.0,
  cgContrast: 1.14,
  cgSaturation: 0.8,
  cgLift: [0.03, 0.02, 0.02],
  windStrength: 0.18,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage: cloudCoverage * Math.max(1.0, Math.min(1.05 - rain, 1.05)),
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 0.2,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
}

const HOUR_21 = {
  hour: 21,
  overcast: 0.0,
  turbidity: 2.84,
  zenithColor: { r: 0.15, g: 0.29, b: 0.35 },
  horizonColor: { r: 0.04, g: 0.013, b: 0.29 },
  ambientIntensity: 0.43,
  fogDensity: 0.0941,
  fogHeightFalloff: 0.3,
  fogIntensity: 0.3,
  fogQuality,
  colorTemperature: -0.3,
  bloomIntensity: 0.01,
  bloomThreshold: 1.15,
  godRayIntensity: 0.0,
  godRayDecay: 0.8,
  ssaoIntensity: 0.1,
  chromaticAberration: 0.006,
  cgExposure: 1.0,
  cgContrast: 1.24,
  cgSaturation: 0.92,
  cgLift: [0.02, 0.04, 0.09],
  windStrength: 0.14,
  depthOfField,
  dofFocusNear,
  dofFocusFar,
  dofBlurNear,
  dofBlurFar,
  cloudBase,
  cloudTop,
  cloudCoverage: cloudCoverage * Math.max(1.0, Math.min(1.125 - rain, 1.215)),
  cloudSigmaE,
  cloudSteps,
  cloudShadowSteps,
  rain,
  lensFlareIntensity: 0.0,
  grainStrength: 0.072,
  vignetteStrength: 1.0,
  rainbowIntensity: 0,
  grassHeightFactor,
  grassWidthFactor,
  respiratoryRate,
  heartRate,
}

const KEYFRAMES = [
  HOUR_00,
  HOUR_04,
  HOUR_05_30,
  HOUR_06_30,
  HOUR_08,
  HOUR_10,
  HOUR_12,
  HOUR_16,
  HOUR_18,
  HOUR_19_30,
  HOUR_21,
  { ...HOUR_00, hour: 24 },
]

// Keyframes are keyed by clock hour and were tuned around the summer solstice,
// but the sun follows the real date: in November it sets by 16:30 and is 40°
// below the horizon at 21:00, when the summer keyframes still paint twilight.
// So twilight and night look up the keyframes by the sun instead of the clock —
// the hour on the solstice when the sun stood at the same elevation on the same
// (rising or setting) side. Below the solstice's shallowest midnight sun the
// lookup holds at that deepest summer night. Well above the horizon the clock
// hour takes over again, so winter middays keep the day keyframes.
const KEYFRAME_REFERENCE_MONTH = 5 // June (0-based)
const KEYFRAME_REFERENCE_DAY = 21
const KEYFRAME_CLOCK_ELEVATION_DEG = 8 // at and above this the clock hour drives the keyframes

// The solstice's elevation curve, split at solar noon into its rising and
// setting branches, each monotonic so a binary search inverts it.
function referenceSunBranches(year) {
  const elevationAt = minute =>
    solarElevationAzimuth(new Date(year, KEYFRAME_REFERENCE_MONTH, KEYFRAME_REFERENCE_DAY, 0, minute)).elevationDeg
  let noonMin = 0
  for (let m = 1; m < 24 * 60; m++) if (elevationAt(m) > elevationAt(noonMin)) noonMin = m
  const branch = (fromMin, toMin) => {
    const b = { hours: [], elevationsDeg: [] }
    for (let m = fromMin; m <= toMin; m++) {
      b.hours.push(m / 60)
      b.elevationsDeg.push(elevationAt(m))
    }
    return b
  }
  return { rising: branch(noonMin - 720, noonMin), setting: branch(noonMin, noonMin + 720) }
}

const REFERENCE_SUN = referenceSunBranches(S.date.getFullYear())

// Hour on the reference day at which the sun stood at elevationDeg on the given
// branch, clamped to the branch's range. Hours may run past 0–24; callers wrap.
function referenceHour(branch, elevationDeg) {
  const { hours, elevationsDeg } = branch
  const sign = elevationsDeg[elevationsDeg.length - 1] > elevationsDeg[0] ? 1 : -1
  const key = i => sign * elevationsDeg[i]
  const target = sign * elevationDeg
  const last = hours.length - 1
  if (target <= key(0)) return hours[0]
  if (target >= key(last)) return hours[last]
  let lo = 0
  let hi = last
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (key(mid) <= target) lo = mid
    else hi = mid
  }
  return lerp(hours[lo], hours[hi], (target - key(lo)) / (key(hi) - key(lo)))
}

const wrapHour = h => ((h % 24) + 24) % 24

function keyframeHour(clockHour, elevationDeg, rising) {
  if (elevationDeg >= KEYFRAME_CLOCK_ELEVATION_DEG) return clockHour
  const solarHour = wrapHour(referenceHour(rising ? REFERENCE_SUN.rising : REFERENCE_SUN.setting, elevationDeg))
  let toClock = clockHour - solarHour
  if (toClock > 12) toClock -= 24
  if (toClock < -12) toClock += 24
  const clockWeight = smoothstep(Math.max(0, elevationDeg) / KEYFRAME_CLOCK_ELEVATION_DEG)
  return wrapHour(solarHour + toClock * clockWeight)
}

// The keyframe ambient is also capped by solar elevation: a winter midday keeps
// the clock's day keyframes while its sun is barely 15° up, and the skylight a
// meadow receives follows the sun, not the hour — the moonlit night floor below
// nautical twilight, full sky well above the horizon.
const SKYLIGHT_NIGHT_AMBIENT = 0.16
const SKYLIGHT_NIGHT_ELEVATION_DEG = -12
const SKYLIGHT_FULL_ELEVATION_DEG = 30

function skylightAmbientCeiling(elevationDeg) {
  const t = (elevationDeg - SKYLIGHT_NIGHT_ELEVATION_DEG) / (SKYLIGHT_FULL_ELEVATION_DEG - SKYLIGHT_NIGHT_ELEVATION_DEG)
  return lerp(SKYLIGHT_NIGHT_AMBIENT, 1, smoothstep(t))
}

function currentHour() {
  const d = new Date()
  return d.getHours() + d.getMinutes() / 60.0 + d.getSeconds() / 3600.0
}

export class TimeSystem {
  #overrideTime = null
  #actualTime = currentHour()
  #overrides = {}

  // How fast the scene clock is advancing relative to real time this frame.
  // 1 during normal playback (the clock follows the wall clock); larger while
  // the day is fast-forwarded (intro, scroll scrub). dt-integrating systems
  // (wind, birds, insects) multiply their dt by this so they keep pace with the
  // racing sun instead of crawling. See #updateTimeScale.
  #timeScale = 1
  // #actualTime sampled at the previous frame's scale update. The scale is a
  // frame-over-frame diff of the scene clock, NOT a within-call before/after:
  // setOverrideTime(forceActualTime) advances #actualTime mid-frame, so a
  // before/after diff inside rawTime/lerpTime would always read zero.
  #scaleAnchorHour = this.#actualTime

  // timeInfo is rebuilt into this single object every frame — every key is
  // rewritten each call, so consumers must not hold it across frames. The color
  // sub-objects are owned scratch (reassigned, never mutated through #info, so
  // override color objects are never corrupted).
  #info = {}
  #zenithColor = { r: 0, g: 0, b: 0 }
  #horizonColor = { r: 0, g: 0, b: 0 }
  #fogColor = { r: 0, g: 0, b: 0 }
  #cgLift = [0, 0, 0]
  #moonPosition = { x: 0, y: 0, z: 0 }

  setOverrideTime(timeOfDay, forceActualTime = true) {
    if (timeOfDay === null) {
      this.#overrideTime = null
      return
    }

    let t = timeOfDay
    while (t < 0) t += 24
    while (t >= 24) t -= 24
    this.#overrideTime = t

    if (forceActualTime) this.#actualTime = t
  }

  clearOverrideTime() {
    this.#overrideTime = null
  }

  setOverride(key, value) {
    this.#overrides[key] = value
  }

  clearOverride(key) {
    delete this.#overrides[key]
  }

  clearAllOverrides() {
    this.#overrides = {}
    this.#overrideTime = null
  }

  #lerpColorInto(out, ca, cb, t) {
    out.r = lerp(ca.r, cb.r, t)
    out.g = lerp(ca.g, cb.g, t)
    out.b = lerp(ca.b, cb.b, t)
    return out
  }

  #lerpKeyframe(timeOfDay) {
    let kA = KEYFRAMES[0]
    let kB = KEYFRAMES[KEYFRAMES.length - 1]
    for (let i = 0; i < KEYFRAMES.length - 1; i++) {
      if (timeOfDay >= KEYFRAMES[i].hour && timeOfDay < KEYFRAMES[i + 1].hour) {
        kA = KEYFRAMES[i]
        kB = KEYFRAMES[i + 1]
        break
      }
    }

    const span = kB.hour - kA.hour
    const raw = span > 0 ? (timeOfDay - kA.hour) / span : 0
    const ts = smoothstep(raw)
    const L = (a, b, fallback) => lerp(a ?? fallback, b ?? fallback, ts)

    // Written into the reused #info object — no per-frame allocation.
    const p = this.#info
    p.overcast = L(kA.overcast, kB.overcast, overcast)
    p.turbidity = L(kA.turbidity, kB.turbidity, 2.5)
    p.zenithColor = this.#lerpColorInto(this.#zenithColor, kA.zenithColor, kB.zenithColor, ts)
    p.horizonColor = this.#lerpColorInto(this.#horizonColor, kA.horizonColor, kB.horizonColor, ts)
    p.fogColor = this.#lerpColorInto(this.#fogColor, kA.fogColor ?? kA.horizonColor, kB.fogColor ?? kB.horizonColor, ts)
    p.ambientIntensity = L(kA.ambientIntensity, kB.ambientIntensity)
    p.fogDensity = L(kA.fogDensity, kB.fogDensity)
    p.fogHeightFalloff = L(kA.fogHeightFalloff, kB.fogHeightFalloff)
    p.fogIntensity = L(kA.fogIntensity, kB.fogIntensity)
    p.fogQuality = L(kA.fogQuality, kB.fogQuality, fogQuality)
    p.fogSteps = L(kA.fogSteps, kB.fogSteps, 16)
    p.colorTemperature = L(kA.colorTemperature, kB.colorTemperature)
    p.bloomIntensity = L(kA.bloomIntensity, kB.bloomIntensity)
    p.bloomThreshold = L(kA.bloomThreshold, kB.bloomThreshold)
    p.godRayIntensity = L(kA.godRayIntensity, kB.godRayIntensity)
    p.godRayDecay = L(kA.godRayDecay, kB.godRayDecay)
    p.godRaySteps = L(kA.godRaySteps, kB.godRaySteps, 64)
    p.ssaoIntensity = L(kA.ssaoIntensity, kB.ssaoIntensity)
    p.chromaticAberration = L(kA.chromaticAberration, kB.chromaticAberration)
    p.cgExposure = L(kA.cgExposure, kB.cgExposure)
    p.cgContrast = L(kA.cgContrast, kB.cgContrast)
    p.cgSaturation = L(kA.cgSaturation, kB.cgSaturation)
    const cgLift = this.#cgLift
    cgLift[0] = L(kA.cgLift[0], kB.cgLift[0])
    cgLift[1] = L(kA.cgLift[1], kB.cgLift[1])
    cgLift[2] = L(kA.cgLift[2], kB.cgLift[2])
    p.cgLift = cgLift
    p.windStrength = L(kA.windStrength, kB.windStrength)
    p.depthOfField = L(kA.depthOfField, kB.depthOfField, depthOfField)
    p.lensZoom = L(kA.lensZoom, kB.lensZoom, 1)
    p.dofFocusNear = L(kA.dofFocusNear, kB.dofFocusNear, dofFocusNear)
    p.dofFocusFar = L(kA.dofFocusFar, kB.dofFocusFar, dofFocusFar)
    p.dofBlurNear = L(kA.dofBlurNear, kB.dofBlurNear, dofBlurNear)
    p.dofBlurFar = L(kA.dofBlurFar, kB.dofBlurFar, dofBlurFar)
    p.cloudBase = L(kA.cloudBase, kB.cloudBase, cloudBase)
    p.cloudTop = L(kA.cloudTop, kB.cloudTop, cloudTop)
    p.cloudCoverage = L(kA.cloudCoverage, kB.cloudCoverage, cloudCoverage)
    p.cloudSigmaE = L(kA.cloudSigmaE, kB.cloudSigmaE, cloudSigmaE)
    p.cloudSteps = L(kA.cloudSteps, kB.cloudSteps, cloudSteps)
    p.cloudShadowSteps = L(kA.cloudShadowSteps, kB.cloudShadowSteps, cloudShadowSteps)
    p.cloudClumping = L(kA.cloudClumping, kB.cloudClumping, cloudClumping)
    p.cloudClumpScale = L(kA.cloudClumpScale, kB.cloudClumpScale, cloudClumpScale)
    p.cloudBaseLift = L(kA.cloudBaseLift, kB.cloudBaseLift, cloudBaseLift)
    p.mountainSteps = L(kA.mountainSteps, kB.mountainSteps, mountainSteps)
    p.forestCoverage = L(kA.forestCoverage, kB.forestCoverage, forestCoverage)
    p.rain = L(kA.rain, kB.rain, rain)
    p.snow = L(kA.snow, kB.snow, SNOW.fall)
    p.snowCover = L(kA.snowCover, kB.snowCover, SNOW.cover)
    p.snowDensity = L(kA.snowDensity, kB.snowDensity, 1.0)
    p.snowFlakeSize = L(kA.snowFlakeSize, kB.snowFlakeSize, 1.0)
    p.snowFallSpeed = L(kA.snowFallSpeed, kB.snowFallSpeed, 1.0)
    p.snowFlutter = L(kA.snowFlutter, kB.snowFlutter, 1.0)
    p.snowWindDrift = L(kA.snowWindDrift, kB.snowWindDrift, 1.0)
    p.snowMotionBlur = L(kA.snowMotionBlur, kB.snowMotionBlur, 16)
    p.snowBokeh = L(kA.snowBokeh, kB.snowBokeh, 1.0)
    p.snowOpacity = L(kA.snowOpacity, kB.snowOpacity, 0.85)
    p.snowBacklight = L(kA.snowBacklight, kB.snowBacklight, 1.0)
    p.snowVisibility = L(kA.snowVisibility, kB.snowVisibility, 700)
    p.snowShadowTint = L(kA.snowShadowTint, kB.snowShadowTint, 0.55)
    p.seasonDay = L(kA.seasonDay, kB.seasonDay, seasonDay)
    p.wetness = L(kA.wetness, kB.wetness, 0)
    p.lensFlareIntensity = L(kA.lensFlareIntensity, kB.lensFlareIntensity, 0.26)
    p.grainStrength = L(kA.grainStrength, kB.grainStrength, 0.072)
    p.vignetteStrength = L(kA.vignetteStrength, kB.vignetteStrength, 1.0)
    p.rainbowIntensity = L(kA.rainbowIntensity, kB.rainbowIntensity, rainbowIntensity)
    p.lensDirtIntensity = L(kA.lensDirtIntensity, kB.lensDirtIntensity, 0.25)
    p.grassHeightFactor = L(kA.grassHeightFactor, kB.grassHeightFactor, grassHeightFactor)
    p.grassWidthFactor = L(kA.grassWidthFactor, kB.grassWidthFactor, grassWidthFactor)
    p.grassDroop = L(kA.grassDroop, kB.grassDroop, grassDroop)
    p.grassBladeShading = L(kA.grassBladeShading, kB.grassBladeShading, grassBladeShading)
    p.grassPhotoDetail = L(kA.grassPhotoDetail, kB.grassPhotoDetail, grassPhotoDetail)
    p.seedHeads = L(kA.seedHeads, kB.seedHeads, seedHeads)
    p.nettles = L(kA.nettles, kB.nettles, nettles)
    p.moss = L(kA.moss, kB.moss, moss)
    p.flowerSway = L(kA.flowerSway, kB.flowerSway, flowerSway)
    p.flowerAlpha = L(kA.flowerAlpha, kB.flowerAlpha, flowerAlpha)
    p.grassCulling = L(kA.grassCulling, kB.grassCulling, 1.0)
    p.shadowGrassDensity = L(kA.shadowGrassDensity, kB.shadowGrassDensity, 1.0)
    p.grassLodDistance = L(kA.grassLodDistance, kB.grassLodDistance, 18.0)
    p.grassDistantDensity = L(kA.grassDistantDensity, kB.grassDistantDensity, 0.65)
    p.grassDenseDensity = L(kA.grassDenseDensity, kB.grassDenseDensity, 0.85)
    p.grassDedup = L(kA.grassDedup, kB.grassDedup, 1.0)
    p.renderScale = L(kA.renderScale, kB.renderScale, 1.0)
    p.dewAmount = L(kA.dewAmount, kB.dewAmount, 0.0)
    p.respiratoryRate = L(kA.respiratoryRate, kB.respiratoryRate, respiratoryRate)
    p.heartRate = L(kA.heartRate, kB.heartRate, heartRate)
    p.birdSeparationRadius = L(kA.birdSeparationRadius, kB.birdSeparationRadius, 3.5)
    p.birdAlignmentRadius = L(kA.birdAlignmentRadius, kB.birdAlignmentRadius, 4.0)
    p.birdCohesionRadius = L(kA.birdCohesionRadius, kB.birdCohesionRadius, 3.0)
    p.birdSeparationWeight = L(kA.birdSeparationWeight, kB.birdSeparationWeight, 1.35)
    p.birdAlignmentWeight = L(kA.birdAlignmentWeight, kB.birdAlignmentWeight, 0.85)
    p.birdCohesionWeight = L(kA.birdCohesionWeight, kB.birdCohesionWeight, 0.55)
    p.birdSeekWeight = L(kA.birdSeekWeight, kB.birdSeekWeight, 0.85)
    p.birdMaxSpeed = L(kA.birdMaxSpeed, kB.birdMaxSpeed, 8.0)
    p.birdMaxForce = L(kA.birdMaxForce, kB.birdMaxForce, 3.0)
    p.birdWingBeat = L(kA.birdWingBeat, kB.birdWingBeat, 0.09)
    p.birdWingAmplitude = L(kA.birdWingAmplitude, kB.birdWingAmplitude, 0.41)
    p.birdAltitude = L(kA.birdAltitude, kB.birdAltitude, 38.0)
    p.birdScale = L(kA.birdScale, kB.birdScale, 0.6)
    p.fireflyIntensity = L(kA.fireflyIntensity, kB.fireflyIntensity, 1.0)
    p.fireflyLightRadius = L(kA.fireflyLightRadius, kB.fireflyLightRadius, 4.0)
    p.flyIntensity = L(kA.flyIntensity, kB.flyIntensity, 1.0)
    p.beeIntensity = L(kA.beeIntensity, kB.beeIntensity, 1.0)
    p.dustIntensity = L(kA.dustIntensity, kB.dustIntensity, 1.2)
    p.dustDensity = L(kA.dustDensity, kB.dustDensity, 1.0)
    p.chemtrailCount = L(kA.chemtrailCount, kB.chemtrailCount, 6)
    p.chemtrailOpacity = L(kA.chemtrailOpacity, kB.chemtrailOpacity, 0.45)
    p.chemtrailWidth = L(kA.chemtrailWidth, kB.chemtrailWidth, 0.005)
    p.chemtrailPersistence = L(kA.chemtrailPersistence, kB.chemtrailPersistence, 1.0)
    p.sparkleEnabled = L(kA.sparkleEnabled, kB.sparkleEnabled, 1.0)
    p.sparkleIntensity = L(kA.sparkleIntensity, kB.sparkleIntensity, 0.3)
    p.sparkleDensity = L(kA.sparkleDensity, kB.sparkleDensity, 20.0)
    p.sparkleSharpness = L(kA.sparkleSharpness, kB.sparkleSharpness, 0.4)
    p.sparkleSpeed = L(kA.sparkleSpeed, kB.sparkleSpeed, 2.12)
    p.emissiveIntensity = L(kA.emissiveIntensity, kB.emissiveIntensity, 10.0)
    p.bikeLightCast = L(kA.bikeLightCast, kB.bikeLightCast, 1.0)
    p.bikeLightCastRadius = L(kA.bikeLightCastRadius, kB.bikeLightCastRadius, 4.0)
    p.bikeLightGlow = L(kA.bikeLightGlow, kB.bikeLightGlow, 0.45)
    p.bikeLightFlare = L(kA.bikeLightFlare, kB.bikeLightFlare, 0.3)
    p.bikeLightBeam = L(kA.bikeLightBeam, kB.bikeLightBeam, 1.0)
    p.adventLightCast = L(kA.adventLightCast, kB.adventLightCast, 1.0)
    p.adventLightRadius = L(kA.adventLightRadius, kB.adventLightRadius, 2.6)
    p.adventCandleLight = L(kA.adventCandleLight, kB.adventCandleLight, 1.0)
    p.adventBulbGlow = L(kA.adventBulbGlow, kB.adventBulbGlow, 1.0)
    p.adventFlameGlow = L(kA.adventFlameGlow, kB.adventFlameGlow, 1.0)
    p.adventHalo = L(kA.adventHalo, kB.adventHalo, 1.0)
    p.fireworkRate = L(kA.fireworkRate, kB.fireworkRate, 1.0)
    p.fireworkBrightness = L(kA.fireworkBrightness, kB.fireworkBrightness, 1.0)
    p.fireworkTrails = L(kA.fireworkTrails, kB.fireworkTrails, 1.0)
    p.fireworkFlash = L(kA.fireworkFlash, kB.fireworkFlash, 1.0)
    p.fireworkLightCast = L(kA.fireworkLightCast, kB.fireworkLightCast, 1.0)
    p.fireworkHaze = L(kA.fireworkHaze, kB.fireworkHaze, 1.0)
    p.fireworkSmoke = L(kA.fireworkSmoke, kB.fireworkSmoke, 1.0)
    return p
  }

  // Sun position for the scene clock, and the keyframe hour it implies.
  #solarState() {
    const clockHour = this.#actualTime
    const solarDate = this.#overrideTime !== null ? dateForLocalHour(clockHour) : new Date()
    const { elevationDeg, azimuthDeg } = solarElevationAzimuth(solarDate)
    const minuteLater = new Date(solarDate.getTime() + 60000)
    const rising = solarElevationAzimuth(minuteLater).elevationDeg > elevationDeg
    return {
      elevationDeg,
      azimuthDeg,
      sceneHour: keyframeHour(wrapHour(clockHour + LOCATION_CLOCK_OFFSET_HOURS), elevationDeg, rising),
    }
  }

  get timeScale() {
    return this.#timeScale
  }

  // Scene-time advance since the last frame ÷ real-time advance, floored at 1.
  // Only the driven modes (override set) can exceed 1: when the wall clock is the
  // source the ratio is pinned to 1 so its 1s quantization can't cause a spike. A
  // held static override advances 0 scene-seconds, so the floor keeps systems
  // running at real speed. The anchor is refreshed every call so a fast segment
  // starting after a quiet period measures a single frame's advance, not a jump.
  // dtMs is the real frame delta.
  #updateTimeScale(dtMs) {
    let deltaHours = this.#actualTime - this.#scaleAnchorHour
    if (deltaHours > 12) deltaHours -= 24
    if (deltaHours < -12) deltaHours += 24
    this.#scaleAnchorHour = this.#actualTime

    if (this.#overrideTime === null || dtMs <= 0) {
      this.#timeScale = 1
      return
    }
    const sceneSec = Math.abs(deltaHours) * 3600
    this.#timeScale = Math.max(1, sceneSec / (dtMs * 0.001))
  }

  rawTime(dtMs = 0) {
    this.#actualTime = this.#overrideTime !== null ? this.#overrideTime : currentHour()
    this.#updateTimeScale(dtMs)
  }

  lerpTime(dtMs = 0) {
    const target = this.#overrideTime !== null ? this.#overrideTime : currentHour()

    let delta = target - this.#actualTime
    if (delta > 12) delta -= 24
    if (delta < -12) delta += 24

    let t = this.#actualTime + delta * S.timeInertia
    if (t < 0) t += 24
    if (t >= 24) t -= 24

    this.#actualTime = t
    this.#updateTimeScale(dtMs)
  }

  get timeInfo() {
    const timeOfDay = this.#actualTime
    const { elevationDeg, azimuthDeg, sceneHour } = this.#solarState()
    let period

    if (sceneHour >= 21 || sceneHour < 5.5) period = PERIOD_NIGHT
    else if (sceneHour < 8) period = PERIOD_DAWN
    else if (sceneHour < 10 || (sceneHour >= 18 && sceneHour < 20)) period = PERIOD_GOLDEN
    else period = PERIOD_DAY

    const sunPosition = solarDirection(elevationDeg, azimuthDeg)
    const mx = -sunPosition.x
    const my = -sunPosition.y + 0.1
    const mz = sunPosition.z
    const mlen = Math.sqrt(mx * mx + my * my + mz * mz)
    const moonPosition = this.#moonPosition
    moonPosition.x = mx / mlen
    moonPosition.y = my / mlen
    moonPosition.z = mz / mlen

    // #lerpKeyframe rewrites every keyframed key of #info; derived fields and
    // overrides are layered on top afterwards.
    const result = this.#lerpKeyframe(sceneHour)
    result.period = period
    result.timeOfDay = timeOfDay
    result.keyframeHour = sceneHour
    result.sunPosition = sunPosition
    result.moonPosition = moonPosition
    result.sunAboveHorizon = sunPosition.y > 0
    result.ambientIntensity = Math.min(result.ambientIntensity, skylightAmbientCeiling(elevationDeg))
    result.hasStars = period === PERIOD_NIGHT
    result.hasGodRays = period === PERIOD_GOLDEN || period === PERIOD_DAY

    this.#layerWeather(result)
    return result
  }

  // Snow reshapes the rest of the weather (deck, fog, grade), so it is applied
  // here once and every consumer — GPU uniforms, CPU light marches, the panel —
  // sees the same values. It runs before the overrides so any individual knob
  // can still be pinned, and the season gate runs after them so no override can
  // bring snow outside December–March.
  #layerWeather(p) {
    const overrides = this.#overrides
    const gate = snowSeasonGate(overrides.seasonDay ?? p.seasonDay, S.date.getFullYear())
    this.#applySnowWeather(p, (overrides.snow ?? p.snow) * gate, (overrides.snowCover ?? p.snowCover) * gate)
    for (const key in overrides) p[key] = overrides[key]
    const finalGate = snowSeasonGate(p.seasonDay, S.date.getFullYear())
    p.snow *= finalGate
    p.snowCover *= finalGate
  }

  // A snowfall hangs a low, even deck over the meadow: the sun turns into a pale
  // disc, distance dissolves into fog, and the grade goes cool and soft.
  #applySnowWeather(p, fall, cover) {
    if (fall <= 0 && cover <= 0) return
    const deck = smoothstep(fall / 0.35)
    p.overcast = Math.max(p.overcast, 0.9 * deck)
    p.turbidity += fall
    p.cloudCoverage = lerp(p.cloudCoverage, Math.min(p.cloudCoverage, 0.12), deck)
    p.chemtrailOpacity *= 1 - deck
    p.cloudSigmaE = lerp(p.cloudSigmaE, Math.max(p.cloudSigmaE, 0.1), deck)
    p.cloudBase = lerp(p.cloudBase, Math.min(p.cloudBase, 58), deck)
    p.cloudTop = Math.max(p.cloudTop, p.cloudBase + 34)
    p.fogDensity += 0.03 * fall
    p.fogHeightFalloff += 0.4 * fall
    p.fogIntensity += 0.3 * fall
    const fog = p.fogColor
    const fogLuma = 0.2126 * fog.r + 0.7152 * fog.g + 0.0722 * fog.b
    const neutral = 0.6 * fall
    fog.r = lerp(fog.r, fogLuma, neutral)
    fog.g = lerp(fog.g, fogLuma, neutral)
    fog.b = lerp(fog.b, fogLuma, neutral)
    p.godRayIntensity *= 1 - 0.85 * deck
    p.lensFlareIntensity *= 1 - 0.9 * deck
    p.colorTemperature = lerp(p.colorTemperature, Math.min(p.colorTemperature, -0.15), 0.7 * deck)
    p.cgContrast -= 0.08 * fall
    p.cgSaturation -= 0.2 * fall
    p.dustIntensity *= 1 - deck
    // A white field is far brighter than a meadow: lift the bloom threshold so it
    // does not glow wholesale, and pull exposure back a touch.
    p.bloomThreshold = lerp(p.bloomThreshold, Math.max(p.bloomThreshold, 1.45), cover)
    p.cgExposure -= 0.04 * cover
  }

  // Pure keyframe value for one parameter, without overrides. #lerpKeyframe
  // rewrites the shared timeInfo object, so the overrides must be re-layered
  // afterwards — the camera animator calls this mid-frame while consumers are
  // still holding the current frame's timeInfo.
  rawParam(k) {
    const { sceneHour } = this.#solarState()
    const p = this.#lerpKeyframe(sceneHour)
    const gate = snowSeasonGate(p.seasonDay, S.date.getFullYear())
    this.#applySnowWeather(p, p.snow * gate, p.snowCover * gate)
    const raw = k === "snow" || k === "snowCover" ? p[k] * gate : p[k]
    this.#layerWeather(this.#lerpKeyframe(sceneHour))
    return raw
  }
}
