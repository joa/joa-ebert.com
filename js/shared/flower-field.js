// Flower Field
// ############
//
// CPU-side scatter of meadow plants (clover, dandelion blooms & seed puffs, grass
// seed heads) across a square ring of tiles that follows the camera. Placement is a pure
// function of world-tile coordinates, so re-anchoring when the camera crosses a
// tile boundary leaves every still-visible flower exactly where it was — only
// the tiles entering/leaving the far edge of the ring change, and those are far
// enough away that the swap is invisible. Instances go to an interleaved card
// buffer (flower.wgsl), except that blooms within NEAR_TILES of the camera go to
// one buffer per dandelion mesh variant (plant-mesh.wgsl).

import { smoothstep } from "./math-utils.js"
import S from "./settings.js"

export const FLOWER_TILE = 4.0 // wu covered by one scatter tile
export const FLOWER_GRID = S.isMobile ? 9 : 13 // scatter tiles across the ring
export const FLOWERS_PER_TILE = S.isMobile ? 4 : 7
export const SEED_HEADS_PER_TILE = S.isMobile ? 10 : 24
export const FLOWER_CAPACITY = FLOWER_GRID * FLOWER_GRID * (FLOWERS_PER_TILE + SEED_HEADS_PER_TILE)

export const DANDELION_VARIANTS = 2
const NEAR_TILES = 2 // tiles around the camera's own whose blooms are meshes
export const DANDELION_CAPACITY = (2 * NEAR_TILES + 1) ** 2 * FLOWERS_PER_TILE

// Instance stride: position (vec3f) + data (vec4f: rotationRad, scale, kind, seed)
export const FLOWER_STRIDE = 7

export const FLOWER_CLOVER = 0
export const FLOWER_BLOOM = 1
export const FLOWER_PUFF = 2
export const FLOWER_SEED_HEAD = 3
export const FLOWER_NETTLE = 4 // see nettle-patch.js

// [smallest, range] plant height at grassHeightFactor 1. Blooms and seed heads have
// to clear the blades (0.23–0.6, see BLADE_HEIGHT) to be seen at all.
const SCALE_BY_KIND = {
  [FLOWER_CLOVER]: [0.13, 0.07],
  [FLOWER_BLOOM]: [0.46, 0.2],
  [FLOWER_PUFF]: [0.32, 0.16],
  [FLOWER_SEED_HEAD]: [0.5, 0.3],
}

export function hash(x, z) {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453
  return n - Math.floor(n)
}

// Smooth 2D value noise: seed heads grow in drifts, not evenly.
function patchNoise(x, z) {
  const ix = Math.floor(x)
  const iz = Math.floor(z)
  const ux = smoothstep(x - ix)
  const uz = smoothstep(z - iz)
  const near = hash(ix, iz) * (1 - ux) + hash(ix + 1, iz) * ux
  const far = hash(ix, iz + 1) * (1 - ux) + hash(ix + 1, iz + 1) * ux
  return near * (1 - uz) + far * uz
}

// Growable-by-count view of a fixed instance buffer.
export class InstanceList {
  count = 0

  constructor(capacity) {
    this.data = new Float32Array(capacity * FLOWER_STRIDE)
  }

  push(...instance) {
    this.data.set(instance, this.count++ * FLOWER_STRIDE)
  }
}

export class FlowerField {
  #cards = new InstanceList(FLOWER_CAPACITY)
  #dandelions = Array.from({ length: DANDELION_VARIANTS }, () => new InstanceList(DANDELION_CAPACITY))
  #sampleGround
  #anchorTX = 0x7fffffff
  #anchorTZ = 0x7fffffff
  #half = (FLOWER_GRID / 2) | 0

  constructor(sampleGround) {
    this.#sampleGround = sampleGround
  }

  get cards() {
    return this.#cards
  }

  get dandelions() {
    return this.#dandelions
  }

  // Recompute placement when the camera crosses into a new anchor tile. Returns
  // true when the instance buffer changed and needs re-uploading.
  update(camX, camZ) {
    const anchorTX = Math.floor(camX / FLOWER_TILE) - this.#half
    const anchorTZ = Math.floor(camZ / FLOWER_TILE) - this.#half
    if (anchorTX === this.#anchorTX && anchorTZ === this.#anchorTZ) return false
    this.#anchorTX = anchorTX
    this.#anchorTZ = anchorTZ

    this.#cards.count = 0
    for (const variant of this.#dandelions) variant.count = 0
    for (let dz = 0; dz < FLOWER_GRID; dz++) {
      for (let dx = 0; dx < FLOWER_GRID; dx++) {
        const tx = anchorTX + dx
        const tz = anchorTZ + dz
        for (let f = 0; f < FLOWERS_PER_TILE; f++) {
          const x = (tx + hash(tx * 12.9 + f * 3.3, tz * 78.2 + f * 7.7)) * FLOWER_TILE
          const z = (tz + hash(tx * 39.4 + f * 5.1, tz * 27.1 + f * 9.3)) * FLOWER_TILE
          const r = hash(tx * 4.7 + f * 1.9, tz * 8.3 + f * 2.6)
          const kind = r < 0.55 ? FLOWER_CLOVER : r < 0.8 ? FLOWER_BLOOM : FLOWER_PUFF
          const sizeH = hash(tx * 2.1 + f * 6.4, tz * 5.9 + f * 3.1)
          const [minScale, scaleRange] = SCALE_BY_KIND[kind]
          const scale = minScale + sizeH * scaleRange
          const rotationRad = hash(tx * 1.3 + f * 4.4, tz * 9.7 + f * 8.1) * Math.PI * 2
          const seed = hash(tx * 6.6 + f * 2.2, tz * 3.8 + f * 5.5)
          const isNear = Math.max(Math.abs(dx - this.#half), Math.abs(dz - this.#half)) <= NEAR_TILES
          const list =
            kind === FLOWER_BLOOM && isNear ? this.#dandelions[Math.floor(seed * DANDELION_VARIANTS)] : this.#cards
          list.push(x, this.#sampleGround(x, z), z, rotationRad, scale, kind, seed)
        }
        this.#scatterSeedHeads(tx, tz)
      }
    }
    return true
  }

  #scatterSeedHeads(tx, tz) {
    for (let i = 0; i < SEED_HEADS_PER_TILE; i++) {
      const x = (tx + hash(tx * 23.1 + i * 7.9, tz * 51.7 + i * 2.3)) * FLOWER_TILE
      const z = (tz + hash(tx * 61.3 + i * 3.7, tz * 17.9 + i * 6.1)) * FLOWER_TILE
      if (hash(tx * 9.1 + i * 5.7, tz * 14.3 + i * 1.7) > smoothstep(patchNoise(x * 0.3, z * 0.3))) continue
      const [minScale, scaleRange] = SCALE_BY_KIND[FLOWER_SEED_HEAD]
      const scale = minScale + hash(tx * 3.3 + i * 8.9, tz * 7.1 + i * 4.3) * scaleRange
      const seed = hash(tx * 19.7 + i * 1.3, tz * 5.3 + i * 9.1)
      this.#cards.push(x, this.#sampleGround(x, z), z, 0, scale, FLOWER_SEED_HEAD, seed)
    }
  }
}
