import { smoothstep2 } from "./math-utils.js"

const DAYS_PER_YEAR = 365.25
// Ground temperature lags the solstice by about a month, so the deepest winter
// sits near Jan 20, not Dec 21.
const COLDEST_DAY = 20
const LEAF_TURN_PEAK_DAY = 293 // ~Oct 20, peak autumn colour in central Europe
const LEAF_TURN_WIDTH_DAYS = 24

export function dayOfYear(date) {
  const startOfYear = new Date(date.getFullYear(), 0, 1)
  return (date - startOfYear) / 86400000
}

// Vegetation state for a day of the year. Every curve is continuous, so
// scrubbing the season never pops:
//   dormancy   0 midsummer → 1 midwinter (grass palette, grading, snow line)
//   leafCover  broadleaf canopy: out by mid-May, fallen by late November
//   leafTurn   autumn colouring of the canopy that is still up
//   bloom      share of flowers in bloom
//   insects    flying-insect activity (bees, flies, fireflies)
export function seasonState(seasonDay) {
  const yearPhaseRad = (2 * Math.PI * (seasonDay - COLDEST_DAY)) / DAYS_PER_YEAR
  const dormancy = Math.min(1, Math.max(0, 0.5 + 0.6 * Math.cos(yearPhaseRad)))
  const leafCover = smoothstep2(100, 135, seasonDay) * (1 - smoothstep2(295, 328, seasonDay))
  const leafTurn = Math.exp(-(((seasonDay - LEAF_TURN_PEAK_DAY) / LEAF_TURN_WIDTH_DAYS) ** 2))
  const bloom = smoothstep2(85, 125, seasonDay) * (1 - smoothstep2(270, 310, seasonDay))
  const insects = 1 - smoothstep2(0.35, 0.7, dormancy)
  return { dormancy, leafCover, leafTurn, bloom, insects }
}
