// Holiday Programme
// #################
//
// Fireworks for a national holiday and the days around it: a few shells every
// night, and on the holiday itself a show that builds up to its finale.

import { lerp, smoothstep2 } from "../../../shared/math-utils.js"

// month: 1–12; finaleHour: clock hour of the barrage, well after dusk
export function holidayProgramme({ month, day, finaleHour, palettes }) {
  const isHoliday = date => date.getMonth() + 1 === month && date.getDate() === day
  return {
    palettes,
    intensityAt(date, hour) {
      if (hour < 12) return 0.1
      if (!isHoliday(date)) return 0.25
      return hour < finaleHour
        ? lerp(0.3, 0.85, smoothstep2(finaleHour - 2, finaleHour, hour))
        : lerp(0.85, 0.15, smoothstep2(finaleHour, 24, hour))
    },
    finaleHour: date => (isHoliday(date) ? finaleHour : null),
  }
}
