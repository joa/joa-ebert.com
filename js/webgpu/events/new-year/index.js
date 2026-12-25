// New Year
// ########
//
// Calendar event module: fireworks from 30 December to 1 January. A few early
// shells on the 30th, more and more through New Year's Eve, the barrage on the
// stroke of midnight, and a last few on the evening of the 1st.

import { lerp, smoothstep2 } from "../../../shared/math-utils.js"
import { FireworksModule } from "../fireworks/fireworks-module.js"
import { FESTIVE_PALETTES } from "../fireworks/shells.js"

const isNewYearsEve = date => date.getMonth() === 11 && date.getDate() === 31
const isNewYearsDay = date => date.getMonth() === 0 && date.getDate() === 1

export const NEW_YEAR_PROGRAMME = {
  palettes: FESTIVE_PALETTES,
  intensityAt(date, hour) {
    const isMorning = hour < 12
    if (isNewYearsEve(date)) return isMorning ? 0.2 : lerp(0.35, 0.85, smoothstep2(17, 23.8, hour))
    if (isNewYearsDay(date)) {
      return isMorning ? lerp(1, 0.2, smoothstep2(0.4, 3, hour)) : lerp(0.35, 0.1, smoothstep2(18, 24, hour))
    }
    return isMorning ? 0.15 : 0.3
  },
  finaleHour: date => (isNewYearsEve(date) ? 24 : null),
}

export default class NewYearModule extends FireworksModule {
  constructor() {
    super(NEW_YEAR_PROGRAMME)
  }
}
