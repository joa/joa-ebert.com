import { Prng } from "./prng.js"
import { lerp, smoothstep2 } from "./math-utils.js"

// Snow happens only from December 1 through March 31 (months 11, 0, 1, 2).
const SNOW_MONTHS = new Set([11, 0, 1, 2])
const DAY_MS = 86400000
// Its own PRNG stream, so adding snow leaves every existing day's rain and clouds untouched.
const SNOW_STREAM_SALT = 0x534e4f57
// Lying snow outlasts the snowfall: today's cover remembers this many days back.
const COVER_MEMORY_DAYS = 5

export function dateSeed(date) {
  return date.getFullYear() + (date.getMonth() + 1) * 31 + date.getDate()
}

function seasonDate(seasonDay, year) {
  return new Date(year, 0, 1 + Math.floor(seasonDay))
}

// 1 inside the snow season, 0 outside it. seasonDay follows season.js (day of year).
export function snowSeasonGate(seasonDay, year) {
  return SNOW_MONTHS.has(seasonDate(seasonDay, year).getMonth()) ? 1 : 0
}

function daysSinceDecemberFirst(date) {
  const startYear = date.getMonth() === 11 ? date.getFullYear() : date.getFullYear() - 1
  return (date - new Date(startYear, 11, 1)) / DAY_MS
}

// How wintry the climate is: ramps in over the first half of December, holds
// through February and ebbs away over March.
function snowClimate(date) {
  if (!SNOW_MONTHS.has(date.getMonth())) return 0
  const winterDay = daysSinceDecemberFirst(date)
  return smoothstep2(0, 14, winterDay) * (1 - smoothstep2(99, 121, winterDay))
}

function snowfallOn(date) {
  const climate = snowClimate(date)
  if (climate <= 0) return 0
  const rng = new Prng(dateSeed(date) ^ SNOW_STREAM_SALT)
  if (rng.next() >= lerp(0.08, 0.3, climate)) return 0
  // Skewed towards gentle falls; heavy ones are rarer.
  return (0.2 + 0.8 * rng.next() ** 1.5) * lerp(0.5, 1, climate)
}

// Lying snow: the deepest fall of the last few days, thawed a little each day
// since. Thaw is quicker at the season's edges, when the ground is warmer.
function snowCoverOn(date) {
  let cover = 0
  for (let daysAgo = 0; daysAgo <= COVER_MEMORY_DAYS; daysAgo++) {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo)
    const fall = snowfallOn(day)
    if (fall <= 0) continue
    const thawPerDay = lerp(0.35, 0.6, snowClimate(day))
    cover = Math.max(cover, Math.min(1, 0.1 + 1.3 * fall) * thawPerDay ** daysAgo)
  }
  return cover
}

// Deterministic per date, like the rest of the daily weather: every visitor on
// a given day sees the same snow.
export class SnowForecast {
  #fall
  #cover

  constructor(date) {
    this.#fall = snowfallOn(date)
    this.#cover = snowCoverOn(date)
  }

  get isSnowDay() {
    return this.#fall > 0
  }

  get fall() {
    return this.#fall
  }

  get cover() {
    return this.#cover
  }
}
