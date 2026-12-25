// German Unity Day
// ################
//
// Calendar event module: active October 1–7 (Tag der Deutschen Einheit, Oct 3).
// German flag (5:3) with red / gold / white fireworks — black sparks would be
// invisible against the night sky.

import { FlagDayModule } from "../flag-day/flag-day-module.js"
import { holidayProgramme } from "../flag-day/holiday-programme.js"
import { BROCADE_GOLD, MAGNESIUM_WHITE, SODIUM_YELLOW, STRONTIUM_RED } from "../fireworks/shells.js"

export default class GermanUnityDayModule extends FlagDayModule {
  constructor() {
    super({
      flagShader: "flag-de.wgsl",
      aspectRatio: 5 / 3,
      programme: holidayProgramme({
        month: 10,
        day: 3,
        finaleHour: 21,
        palettes: [
          [STRONTIUM_RED, SODIUM_YELLOW, SODIUM_YELLOW],
          [SODIUM_YELLOW, STRONTIUM_RED, STRONTIUM_RED],
          [BROCADE_GOLD, STRONTIUM_RED, MAGNESIUM_WHITE],
          [STRONTIUM_RED, MAGNESIUM_WHITE, SODIUM_YELLOW],
        ],
      }),
    })
  }
}
