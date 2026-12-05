// Advent Calendar
// ###############
//
// The four Advent Sundays are the four Sundays before Christmas, so the fourth
// is the last Sunday on or before 24 December and the others follow weekly
// backwards from it (the first can fall in late November).

const MS_PER_DAY = 86400000
const ADVENT_SUNDAYS = 4

const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate())

export function adventSundays(year) {
  const christmasEve = new Date(year, 11, 24)
  const fourthDay = 24 - christmasEve.getDay()
  return [...Array(ADVENT_SUNDAYS).keys()].map(i => new Date(year, 11, fourthDay - 7 * (ADVENT_SUNDAYS - 1 - i)))
}

// Per candle, in lighting order: whether it is lit and how many days it has
// already burned (each Advent Sunday lights one more; earlier ones burn down).
export function adventCandles(date) {
  const today = startOfDay(date)
  return adventSundays(today.getFullYear()).map(sunday => {
    const daysLit = Math.round((today - sunday) / MS_PER_DAY)
    return { lit: daysLit >= 0, daysBurned: Math.max(0, daysLit) }
  })
}
