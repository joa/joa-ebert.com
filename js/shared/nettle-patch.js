// Nettle Patch
// ############
//
// Stinging nettles spread by rhizome, so they stand in clumps, and here they
// favour the rich, damp ground in the shade of the letters. Placed once: the
// letters do not move.

import { FLOWER_NETTLE, InstanceList, hash } from "./flower-field.js"
import { smoothstep2 } from "./math-utils.js"
import S from "./settings.js"
import { SHADE_CENTRE, SHADE_SIZE_WU } from "./letter-shade.js"

export const NETTLE_VARIANTS = 4
export const NETTLE_CAPACITY = 400 // stems per variant
const CLUMP_SPACING_WU = 0.7
const CLUMP_RADIUS_WU = 0.38
const STEMS_PER_CLUMP = S.isMobile ? 5 : 9
const CLUMP_CHANCE = 0.75
// Stem height at grassHeightFactor 1; the sward around them is 0.23–0.6.
const [MIN_SCALE, SCALE_RANGE] = [0.8, 0.8]

// `isKeptClear(x, z)` holds the nettles off the bike.
export function scatterNettles(letterShade, sampleGround, isKeptClear) {
  const variants = Array.from({ length: NETTLE_VARIANTS }, () => new InstanceList(NETTLE_CAPACITY))
  const half = Math.floor(SHADE_SIZE_WU / 2 / CLUMP_SPACING_WU)
  for (let row = -half; row < half; row++) {
    for (let col = -half; col < half; col++) {
      const x = (col + hash(col, row)) * CLUMP_SPACING_WU + SHADE_CENTRE[0]
      const z = (row + hash(col + 31.7, row + 5.3)) * CLUMP_SPACING_WU + SHADE_CENTRE[1]
      const vigour = smoothstep2(0.25, 0.8, letterShade.shadeAt(x, z))
      if (hash(col + 7.1, row + 71.3) > vigour * CLUMP_CHANCE) continue
      for (let stem = 0; stem < STEMS_PER_CLUMP; stem++) {
        const random = salt => hash(col * 3.7 + stem * 1.9 + salt, row * 5.1 + stem * 7.3 + salt)
        const angleRad = random(0.1) * Math.PI * 2
        const radiusWu = Math.sqrt(random(1.3)) * CLUMP_RADIUS_WU
        const [stemX, stemZ] = [x + Math.cos(angleRad) * radiusWu, z + Math.sin(angleRad) * radiusWu]
        if (letterShade.isInsideLetter(stemX, stemZ) || isKeptClear(stemX, stemZ)) continue
        // Clumps are tallest in the middle, where the oldest shoots are.
        const scale = (MIN_SCALE + random(2.7) * SCALE_RANGE) * (1 - 0.35 * (radiusWu / CLUMP_RADIUS_WU))
        const list = variants[Math.floor(random(4.9) * NETTLE_VARIANTS)]
        if (list.count === NETTLE_CAPACITY) continue
        list.push(
          stemX,
          sampleGround(stemX, stemZ),
          stemZ,
          random(6.1) * Math.PI * 2,
          scale,
          FLOWER_NETTLE,
          random(8.3)
        )
      }
    }
  }
  return variants
}
