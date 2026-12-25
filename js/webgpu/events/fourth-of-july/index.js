// Fourth of July
// ##############
//
// Calendar event module: active July 1–7.
// US flag (19:10) with red / white / blue / gold fireworks.

import { FlagDayModule } from "../flag-day/flag-day-module.js"
import { holidayProgramme } from "../flag-day/holiday-programme.js"
import { BROCADE_GOLD, COPPER_BLUE, MAGNESIUM_WHITE, STRONTIUM_RED } from "../fireworks/shells.js"

export default class FourthOfJulyModule extends FlagDayModule {
  constructor() {
    super({
      flagShader: "flag-us.wgsl",
      aspectRatio: 19 / 10,
      programme: holidayProgramme({
        month: 7,
        day: 4,
        finaleHour: 23, // the sky is not dark before half past ten
        palettes: [
          [STRONTIUM_RED, MAGNESIUM_WHITE, COPPER_BLUE],
          [COPPER_BLUE, MAGNESIUM_WHITE, STRONTIUM_RED],
          [MAGNESIUM_WHITE, STRONTIUM_RED, COPPER_BLUE],
          [STRONTIUM_RED, COPPER_BLUE, MAGNESIUM_WHITE],
          [BROCADE_GOLD, COPPER_BLUE, STRONTIUM_RED],
        ],
      }),
    })
  }
}
