// Letter Shade
// ############
//
// How much of a growing-season day each spot around the letters spends in their
// shadow. The letters become a height grid that is marched toward the sun for
// every hour of a May day. Nettles and moss follow the result.

import { solarDirection, solarElevationAzimuth } from "./solar.js"

// The square the map covers, centred on the lettering; mirrored in moss.inc.wgsl.
export const SHADE_CENTRE = [-11, 6.5]
export const SHADE_SIZE_WU = 32
export const SHADE_CELLS = 128
const CELL_WU = SHADE_SIZE_WU / SHADE_CELLS
const MIN_SUN_ELEVATION_DEG = 5

function growingSeasonSuns() {
  const suns = []
  for (let hourUTC = 0; hourUTC < 24; hourUTC++) {
    const { elevationDeg, azimuthDeg } = solarElevationAzimuth(new Date(Date.UTC(2026, 4, 15, hourUTC)))
    if (elevationDeg > MIN_SUN_ELEVATION_DEG) suns.push(solarDirection(elevationDeg, azimuthDeg))
  }
  return suns
}

export class LetterShade {
  // Share of the day in shadow, 0–255 per cell; doubles as the texture data.
  shade = new Uint8Array(SHADE_CELLS * SHADE_CELLS)
  #heightWu = new Float32Array(SHADE_CELLS * SHADE_CELLS)

  constructor(positions, indices, modelMatrix, groundY) {
    this.#rasterizeHeights(positions, indices, modelMatrix, groundY)
    this.#marchSuns(growingSeasonSuns())
  }

  shadeAt(x, z) {
    return this.#lookup(this.shade, x, z) / 255
  }

  isInsideLetter(x, z) {
    return this.#lookup(this.#heightWu, x, z) > 0
  }

  #lookup(grid, x, z) {
    const col = Math.floor((x - SHADE_CENTRE[0]) / CELL_WU + SHADE_CELLS / 2)
    const row = Math.floor((z - SHADE_CENTRE[1]) / CELL_WU + SHADE_CELLS / 2)
    if (col < 0 || row < 0 || col >= SHADE_CELLS || row >= SHADE_CELLS) return 0
    return grid[row * SHADE_CELLS + col]
  }

  // Tallest point of the mesh over each cell, sampled at half-cell steps across
  // every triangle.
  #rasterizeHeights(positions, indices, m, groundY) {
    const vertexCount = positions.length / 3
    const [cols, rows, heights] = Array.from({ length: 3 }, () => new Float32Array(vertexCount))
    for (let i = 0; i < vertexCount; i++) {
      const x = positions[i * 3]
      const y = positions[i * 3 + 1]
      const z = positions[i * 3 + 2]
      cols[i] = (m[0] * x + m[4] * y + m[8] * z + m[12] - SHADE_CENTRE[0]) / CELL_WU + SHADE_CELLS / 2
      rows[i] = (m[2] * x + m[6] * y + m[10] * z + m[14] - SHADE_CENTRE[1]) / CELL_WU + SHADE_CELLS / 2
      heights[i] = m[1] * x + m[5] * y + m[9] * z + m[13] - groundY
    }
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t]
      const b = indices[t + 1]
      const c = indices[t + 2]
      const reachCells = Math.max(
        Math.abs(cols[b] - cols[a]) + Math.abs(rows[b] - rows[a]),
        Math.abs(cols[c] - cols[a]) + Math.abs(rows[c] - rows[a])
      )
      const steps = Math.ceil(reachCells * 2) + 1
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps - i; j++) {
          const u = i / steps
          const v = j / steps
          const col = Math.floor(cols[a] + (cols[b] - cols[a]) * u + (cols[c] - cols[a]) * v)
          const row = Math.floor(rows[a] + (rows[b] - rows[a]) * u + (rows[c] - rows[a]) * v)
          if (col < 0 || row < 0 || col >= SHADE_CELLS || row >= SHADE_CELLS) continue
          const height = heights[a] + (heights[b] - heights[a]) * u + (heights[c] - heights[a]) * v
          const cell = row * SHADE_CELLS + col
          if (height > this.#heightWu[cell]) this.#heightWu[cell] = height
        }
      }
    }
  }

  #marchSuns(suns) {
    const tallestWu = this.#heightWu.reduce((max, height) => Math.max(max, height), 0)
    for (let row = 0; row < SHADE_CELLS; row++) {
      for (let col = 0; col < SHADE_CELLS; col++) {
        const shadedHours = suns.filter(sun => this.#isShaded(col, row, sun, tallestWu)).length
        this.shade[row * SHADE_CELLS + col] = (255 * shadedHours) / suns.length
      }
    }
  }

  #isShaded(col, row, sun, tallestWu) {
    const planar = Math.hypot(sun.x, sun.z)
    const [stepCol, stepRow] = [sun.x / planar, sun.z / planar]
    const climbWu = (sun.y / planar) * CELL_WU
    for (let step = 1; step * climbWu < tallestWu; step++) {
      const c = Math.round(col + stepCol * step)
      const r = Math.round(row + stepRow * step)
      if (c < 0 || r < 0 || c >= SHADE_CELLS || r >= SHADE_CELLS) return false
      if (this.#heightWu[r * SHADE_CELLS + c] > step * climbWu) return true
    }
    return false
  }
}
