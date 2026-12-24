// Build Plant Assets
// ##################
//
// Distils four Poly Haven scans (CC0) into what the meadow needs:
//
// - blades.webp         photographed blades, straightened into BLADE_COUNT columns
//                       and stored as a tint around mid-grey (0.5 = unchanged), so
//                       the shader's seasonal palette stays in charge of the hue
// - plants.webp         alpha cards: four seed heads above two dandelion impostors
// - dandelion.webp/.glb the near-field dandelion and its texture
// - nettle.webp/.glb    the nettles by the letters
// - moss.webp           a tileable moss carpet seen from above, height in alpha
//
// Sources: https://polyhaven.com/a/ + grass_medium_01, dandelion_01, nettle_plant, moss_01
//
// Usage: node scripts/build-plant-assets.mjs [cacheDir]
// Downloads the sources into cacheDir once; outputs go to assets/plants/.

import { NodeIO } from "@gltf-transform/core"
import { KHRMeshQuantization } from "@gltf-transform/extensions"
import { prune, quantize, simplify, weld } from "@gltf-transform/functions"
import { access, mkdir, readdir, readFile, writeFile } from "fs/promises"
import { MeshoptSimplifier } from "meshoptimizer"
import { tmpdir } from "os"
import { join, resolve } from "path"
import sharp from "sharp"

const CACHE_DIR = resolve(process.argv[2] ?? join(tmpdir(), "polyhaven"))
const OUT_DIR = resolve(import.meta.dirname, "../assets/plants")

const BLADE_WIDTH_PX = 32
const BLADE_LENGTH_PX = 256
const CARD_ROW_PX = 256
const SEED_HEAD_WIDTH_PX = 128
const PLANT_TEXTURE_PX = 512
const DANDELION = {
  asset: "dandelion_01",
  variants: ["dandelion_01_a_LOD0", "dandelion_01_b_LOD0"],
  keepRatio: 0.12,
}
const NETTLE = {
  asset: "nettle_plant",
  variants: ["tall_a", "tall_b", "medium_a", "medium_b"].map(name => `nettle_plant_${name}_LOD0`),
  keepRatio: 0.16,
}

const MOSS_TILE_M = 0.22
const MOSS_TILE_PX = 512
const MOSS_SPRIG_COUNT = 3200
const MOSS_MAX_LEAN_RAD = 1.1

// Centrelines of the flat blades in the 4K scan, root to tip, in texels.
const BLADE_CENTRELINES = [
  [[2988, 900], [2998, 1400], [2984, 1800], [2994, 2400]], // prettier-ignore
  [[3108, 830], [3110, 1400], [3092, 1800], [3073, 2290]], // prettier-ignore
  [[3224, 830], [3216, 1400], [3220, 1900], [3228, 2480]], // prettier-ignore
  [[3328, 830], [3318, 1400], [3320, 1900], [3330, 2490]], // prettier-ignore
  [[3390, 900], [3416, 1500], [3422, 1900], [3440, 2520]], // prettier-ignore
  [[3462, 780], [3586, 1200], [3666, 1600], [3708, 2370]], // prettier-ignore
  [[3544, 740], [3706, 1320], [3760, 1800], [3794, 2330]], // prettier-ignore
  [[2712, 1370], [2726, 1600], [2716, 1980]], // prettier-ignore
]
const BLADE_MAX_HALF_WIDTH_PX = 26
const BLADE_SNAP_PX = 48
// Pale blade bases hold several times the blue of a green blade; carried over in
// full they would turn the shader's greens lilac.
const CHROMA_STRENGTH = 0.5

// Bounds of the seed heads in the 4K scan, and a texel on each stem.
const SEED_HEADS = [
  { left: 1950, top: 1250, width: 430, height: 1210, stem: [2290, 2230] },
  { left: 2740, top: 1170, width: 150, height: 1120, stem: [2840, 2200] },
  { left: 3780, top: 50, width: 260, height: 890, stem: [3791, 800] },
  { left: 3830, top: 910, width: 250, height: 1370, stem: [3912, 2150] },
]

// Sources
// #######

async function download(url, fileName) {
  const path = join(CACHE_DIR, fileName)
  try {
    await access(path)
  } catch {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url}: ${response.status}`)
    await mkdir(join(path, ".."), { recursive: true })
    await writeFile(path, Buffer.from(await response.arrayBuffer()))
  }
  return path
}

async function fetchScan(asset, resolution = "2k") {
  const files = await (await fetch(`https://api.polyhaven.com/files/${asset}`)).json()
  const gltf = files.gltf["1k"].gltf
  const [color, alpha, mesh] = await Promise.all([
    download(files.Diffuse[resolution].png.url, `${asset}/color_${resolution}.png`),
    download(files.Alpha[resolution].png.url, `${asset}/alpha_${resolution}.png`),
    download(gltf.url, `${asset}/${asset}.gltf`),
    ...Object.entries(gltf.include).map(([name, { url }]) => download(url, `${asset}/${name}`)),
  ])
  return { color, alpha, mesh }
}

// Colour from one file, coverage from another, as one RGBA image.
async function loadCutout(colorPath, alphaPath, sizePx) {
  const read = (path, channels) => {
    let image = sharp(path).toColourspace(channels === 1 ? "b-w" : "srgb")
    if (channels === 3) image = image.removeAlpha()
    if (sizePx) image = image.resize(sizePx, sizePx)
    return image.raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true })
  }
  const [color, alpha] = await Promise.all([read(colorPath, 3), read(alphaPath, 1)])
  const { width, height } = color.info
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data.set(color.data.subarray(i * 3, i * 3 + 3), i * 4)
    data[i * 4 + 3] = alpha.data[i * alpha.info.channels]
  }
  return { data, width, height }
}

const toSharp = ({ data, width, height }) => sharp(Buffer.from(data.buffer), { raw: { width, height, channels: 4 } })

// Blades
// ######

function centreAt(centreline, y) {
  const next = Math.max(
    1,
    centreline.findIndex(([, py]) => py >= y)
  )
  const [x0, y0] = centreline[next - 1]
  const [x1, y1] = centreline[next]
  return x0 + ((x1 - x0) * (y - y0)) / (y1 - y0)
}

// Unrolls one blade into a BLADE_WIDTH_PX × BLADE_LENGTH_PX column, tip at the top.
function straightenBlade(scan, centreline) {
  const column = new Float32Array(BLADE_WIDTH_PX * BLADE_LENGTH_PX * 3)
  const rootY = centreline[0][1]
  const tipY = centreline.at(-1)[1]
  const texel = (x, y) => (y * scan.width + x) * 4
  const rowStride = BLADE_WIDTH_PX * 3
  // Root to tip, so rows past the end of the photographed tip repeat the last real one.
  for (let row = BLADE_LENGTH_PX - 1; row >= 0; row--) {
    const y = Math.round(tipY + ((rootY - tipY) * row) / (BLADE_LENGTH_PX - 1))
    const isBlade = x => scan.data[texel(x, y) + 3] > 250
    // The polyline only approximates a curved blade: snap to the nearest texel on it.
    const guessX = Math.round(centreAt(centreline, y))
    let centreX = guessX
    for (let offset = 0; offset < BLADE_SNAP_PX && !isBlade(centreX); offset++) {
      centreX = isBlade(guessX - offset) ? guessX - offset : guessX + offset
    }
    if (!isBlade(centreX)) {
      column.copyWithin(row * rowStride, (row + 1) * rowStride, (row + 2) * rowStride)
      continue
    }
    const reach = direction => {
      let distance = 0
      while (distance < BLADE_MAX_HALF_WIDTH_PX && isBlade(centreX + direction * distance)) distance++
      return Math.max(distance - 1, 0)
    }
    const left = centreX - reach(-1)
    const right = centreX + reach(1)
    for (let col = 0; col < BLADE_WIDTH_PX; col++) {
      const x = Math.round(left + ((right - left) * col) / (BLADE_WIDTH_PX - 1))
      for (let c = 0; c < 3; c++) column[(row * BLADE_WIDTH_PX + col) * 3 + c] = scan.data[texel(x, y) + c]
    }
  }
  return column
}

const channelMeans = column => [0, 1, 2].map(c => column.reduce((sum, v, i) => (i % 3 === c ? sum + v : sum), 0) / (column.length / 3)) // prettier-ignore

async function buildBlades(scan) {
  const columns = BLADE_CENTRELINES.map(centreline => straightenBlade(scan, centreline))
  const bladeMeans = columns.map(channelMeans)
  const scanMean = [0, 1, 2].map(c => bladeMeans.reduce((sum, mean) => sum + mean[c], 0) / bladeMeans.length)
  const width = BLADE_WIDTH_PX * columns.length
  const pixels = Buffer.alloc(width * BLADE_LENGTH_PX * 3)
  columns.forEach((column, blade) => {
    // Half of each blade's own cast is removed: the palette already mixes in
    // straw-coloured blades, and two dry blades of eight would double them.
    const reference = scanMean.map((mean, c) => (mean + bladeMeans[blade][c]) / 2)
    for (let texel = 0; texel < column.length / 3; texel++) {
      const ratio = reference.map((mean, c) => column[texel * 3 + c] / mean)
      const brightness = 0.2126 * ratio[0] + 0.7152 * ratio[1] + 0.0722 * ratio[2]
      const row = Math.floor(texel / BLADE_WIDTH_PX)
      const col = blade * BLADE_WIDTH_PX + (texel % BLADE_WIDTH_PX)
      ratio.forEach((channelRatio, c) => {
        const tint = brightness * (channelRatio / brightness) ** CHROMA_STRENGTH
        pixels[(row * width + col) * 3 + c] = Math.min(255, tint * 127.5)
      })
    }
  })
  await sharp(pixels, { raw: { width, height: BLADE_LENGTH_PX, channels: 3 } })
    .webp({ quality: 82 })
    .toFile(join(OUT_DIR, "blades.webp"))
}

// Cards
// #####

// Resizing zeroes the colour of fully transparent texels, which would darken the
// silhouettes in every mip. They take the plant's mean colour instead.
async function encodeCard(image) {
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true })
  const sum = [0, 0, 0]
  let opaqueCount = 0
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 255) continue
    opaqueCount++
    for (let c = 0; c < 3; c++) sum[c] += data[i + c]
  }
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) for (let c = 0; c < 3; c++) data[i + c] = sum[c] / opaqueCount
  }
  return { data, width: info.width, height: info.height }
}

// The scan pads its islands with smeared colour, some of it nearly opaque. A
// flood fill from the stem that bridges gaps of a few texels keeps only the plant.
async function cutSeedHead(scan, { left, top, width, height, stem }) {
  const BRIDGE_PX = 3
  const inside = (x, y) => x >= left && y >= top && x < left + width && y < top + height
  const alphaAt = (x, y) => scan.data[(y * scan.width + x) * 4 + 3]
  const kept = new Uint8Array(width * height)
  const stack = [stem]
  while (stack.length > 0) {
    const [x, y] = stack.pop()
    for (let dy = -BRIDGE_PX; dy <= BRIDGE_PX; dy++) {
      for (let dx = -BRIDGE_PX; dx <= BRIDGE_PX; dx++) {
        if (!inside(x + dx, y + dy) || alphaAt(x + dx, y + dy) < 200) continue
        const i = (y + dy - top) * width + (x + dx - left)
        if (kept[i]) continue
        kept[i] = 1
        stack.push([x + dx, y + dy])
      }
    }
  }
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < kept.length; i++) {
    const source = ((top + Math.floor(i / width)) * scan.width + left + (i % width)) * 4
    data.set(scan.data.subarray(source, source + 3), i * 4)
    data[i * 4 + 3] = kept[i] * 255
  }
  return encodeCard(
    toSharp({ data, width, height }).resize(SEED_HEAD_WIDTH_PX, CARD_ROW_PX, {
      fit: "contain",
      position: "bottom",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
  )
}

// A square orthographic picture with a depth buffer.
const createCanvas = size => ({
  size,
  pixels: new Uint8Array(size * size * 4),
  depth: new Float32Array(size * size).fill(-Infinity),
})

// Depth- and alpha-tested textured triangle. Corners are { x, y, z, u, v } with x
// and y in pixels and larger z in front. `wraps` makes the canvas a torus, for
// tileable textures.
function fillTriangle(canvas, texture, [a, b, c], wraps = false) {
  const { size, pixels, depth } = canvas
  const edge = (p, q, x, y) => (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x)
  const area = edge(a, b, c.x, c.y)
  if (Math.abs(area) < 1e-6) return
  const bound = value => (wraps ? value : Math.max(0, Math.min(size - 1, value)))
  const xEnd = bound(Math.ceil(Math.max(a.x, b.x, c.x)))
  const yEnd = bound(Math.ceil(Math.max(a.y, b.y, c.y)))
  for (let y = bound(Math.floor(Math.min(a.y, b.y, c.y))); y <= yEnd; y++) {
    for (let x = bound(Math.floor(Math.min(a.x, b.x, c.x))); x <= xEnd; x++) {
      const wa = edge(b, c, x + 0.5, y + 0.5) / area
      const wb = edge(c, a, x + 0.5, y + 0.5) / area
      const wc = 1 - wa - wb
      if (wa < 0 || wb < 0 || wc < 0) continue
      const z = wa * a.z + wb * b.z + wc * c.z
      const at = ((y + size) % size) * size + ((x + size) % size)
      if (z <= depth[at]) continue
      const texelX = Math.min(texture.width - 1, Math.floor((wa * a.u + wb * b.u + wc * c.u) * texture.width))
      const texelY = Math.min(texture.height - 1, Math.floor((wa * a.v + wb * b.v + wc * c.v) * texture.height))
      const texel = (texelY * texture.width + texelX) * 4
      if (texture.data[texel + 3] < 128) continue
      depth[at] = z
      pixels.set(texture.data.subarray(texel, texel + 3), at * 4)
      pixels[at * 4 + 3] = 255
    }
  }
}

// `project(position)` returns the { x, y, z } a vertex lands on.
function drawPrimitive(canvas, texture, primitive, project, wraps) {
  const positions = primitive.getAttribute("POSITION")
  const uvs = primitive.getAttribute("TEXCOORD_0")
  const indices = primitive.getIndices()
  for (let t = 0; t < indices.getCount(); t += 3) {
    const corners = [0, 1, 2].map(k => {
      const index = indices.getScalar(t + k)
      const [u, v] = uvs.getElement(index, [])
      return { ...project(positions.getElement(index, [])), u, v }
    })
    fillTriangle(canvas, texture, corners, wraps)
  }
}

// Side view of a plant, stretched to fill the square card (the shader restores the
// aspect, see DANDELION_ASPECT in flower.wgsl). Supersampled, then reduced.
async function renderSideView(primitive, texture) {
  const SUPERSAMPLE = 4
  const canvas = createCanvas(CARD_ROW_PX * SUPERSAMPLE)
  const { size } = canvas
  const [minX] = primitive.getAttribute("POSITION").getMin([])
  const [maxX, heightM] = primitive.getAttribute("POSITION").getMax([])
  drawPrimitive(canvas, texture, primitive, ([x, y, z]) => ({
    x: ((x - minX) / (maxX - minX)) * size,
    y: (1 - y / heightM) * size,
    z,
  }))
  return encodeCard(toSharp({ data: canvas.pixels, width: size, height: size }).resize(CARD_ROW_PX, CARD_ROW_PX))
}

async function buildCards(scan, dandelionPrimitives, dandelionTexture) {
  const seedHeads = await Promise.all(SEED_HEADS.map(bounds => cutSeedHead(scan, bounds)))
  const dandelions = await Promise.all(dandelionPrimitives.map(prim => renderSideView(prim, dandelionTexture)))
  const width = SEED_HEAD_WIDTH_PX * SEED_HEADS.length
  const atlas = { data: new Uint8Array(width * CARD_ROW_PX * 2 * 4), width, height: CARD_ROW_PX * 2 }
  const place = (card, left, top) => {
    for (let y = 0; y < card.height; y++) {
      const row = card.data.subarray(y * card.width * 4, (y + 1) * card.width * 4)
      atlas.data.set(row, ((top + y) * width + left) * 4)
    }
  }
  seedHeads.forEach((card, i) => place(card, i * SEED_HEAD_WIDTH_PX, 0))
  dandelions.forEach((card, i) => place(card, i * CARD_ROW_PX, CARD_ROW_PX))
  await toSharp(atlas).webp({ quality: 82, alphaQuality: 90, exact: true }).toFile(join(OUT_DIR, "plants.webp"))
}

// Moss
// ####

// Mulberry32, so a rebuild reproduces the same carpet.
function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Plants the scanned sprigs on a torus and photographs the carpet from above.
async function buildMoss({ color, alpha, mesh }) {
  const SUPERSAMPLE = 2
  const canvas = createCanvas(MOSS_TILE_PX * SUPERSAMPLE)
  const { size } = canvas
  const texture = await loadCutout(color, alpha)
  const document = await new NodeIO().read(mesh)
  const sprigs = document.getRoot().listMeshes().map(sprig => sprig.listPrimitives()[0]) // prettier-ignore
  const random = seededRandom(1)
  const pxPerM = size / MOSS_TILE_M
  for (let i = 0; i < MOSS_SPRIG_COUNT; i++) {
    const [centreX, centreY] = [random() * size, random() * size]
    const yawRad = random() * Math.PI * 2
    const leanRad = (0.35 + 0.65 * random()) * MOSS_MAX_LEAN_RAD
    const sinkM = random() * 0.012
    drawPrimitive(canvas, texture, sprigs[Math.floor(random() * sprigs.length)], ([x, y, z]) => {
      // Lean about the x axis, then turn about the vertical.
      const leanedY = y * Math.cos(leanRad) - z * Math.sin(leanRad)
      const leanedZ = y * Math.sin(leanRad) + z * Math.cos(leanRad)
      return {
        x: centreX + (x * Math.cos(yawRad) - leanedZ * Math.sin(yawRad)) * pxPerM,
        y: centreY + (x * Math.sin(yawRad) + leanedZ * Math.cos(yawRad)) * pxPerM,
        z: leanedY - sinkM,
      }
    }, true) // prettier-ignore
  }
  const sorted = canvas.depth.filter(Number.isFinite).sort()
  const [low, high] = [sorted[Math.floor(sorted.length * 0.02)], sorted[Math.floor(sorted.length * 0.98)]]
  const pixels = new Uint8Array(canvas.pixels)
  for (let i = 0; i < canvas.depth.length; i++) {
    const height = Math.max(0, Math.min(1, (canvas.depth[i] - low) / (high - low)))
    // Little light reaches down between the sprigs.
    for (let c = 0; c < 3; c++) pixels[i * 4 + c] *= 0.45 + 0.55 * height
    pixels[i * 4 + 3] = 255 * height
  }
  // Colour and height shrink separately: sharp premultiplies RGBA before a resize,
  // which would weight colour by height and blow up where the height is near zero.
  const full = toSharp({ data: pixels, width: size, height: size })
  const reduce = async (plane, colourspace) => {
    const { data, info } = await plane.raw().toBuffer({ resolveWithObject: true })
    return sharp(data, { raw: info }).resize(MOSS_TILE_PX, MOSS_TILE_PX).toColourspace(colourspace).raw().toBuffer()
  }
  const [rgb, heights] = await Promise.all([
    reduce(full.clone().removeAlpha(), "srgb"),
    reduce(full.clone().extractChannel(3), "b-w"),
  ])
  const data = new Uint8Array(MOSS_TILE_PX * MOSS_TILE_PX * 4)
  for (let i = 0; i < heights.length; i++) {
    data.set(rgb.subarray(i * 3, i * 3 + 3), i * 4)
    data[i * 4 + 3] = heights[i]
  }
  await toSharp({ data, width: MOSS_TILE_PX, height: MOSS_TILE_PX })
    .webp({ quality: 74, alphaQuality: 70, exact: true })
    .toFile(join(OUT_DIR, "moss.webp"))
}

// Plant meshes
// ############

async function loadPlant(path, { asset, variants, keepRatio }) {
  const io = new NodeIO().registerExtensions([KHRMeshQuantization])
  const document = await io.read(path)
  const root = document.getRoot()
  for (const node of root.listNodes()) {
    if (variants.includes(node.getName())) node.setTranslation([0, 0, 0])
    else node.dispose()
  }
  for (const material of root.listMaterials()) material.dispose()
  for (const texture of root.listTextures()) texture.dispose()
  await document.transform(
    prune({ keepAttributes: true }),
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio: keepRatio, error: 0.02 })
  )
  const primitives = root.listMeshes().map(mesh => mesh.listPrimitives()[0])
  for (const prim of primitives) {
    const [minX] = prim.getAttribute("POSITION").getMin([])
    const [maxX, heightM] = prim.getAttribute("POSITION").getMax([])
    console.log(`[plants] ${asset}: ${prim.getIndices().getCount() / 3} triangles, height ${heightM.toFixed(3)} m, aspect ${((maxX - minX) / heightM).toFixed(2)}`) // prettier-ignore
  }
  return { io, document, primitives }
}

async function writePlant(name, { io, document, primitives }, { color, alpha }) {
  for (const prim of primitives) {
    for (const semantic of prim.listSemantics()) {
      if (!["POSITION", "NORMAL", "TEXCOORD_0"].includes(semantic)) prim.setAttribute(semantic, null)
    }
  }
  await document.transform(prune({ keepAttributes: true }), quantize({ quantizePosition: 14, quantizeTexcoord: 12 }))
  await io.write(join(OUT_DIR, `${name}.glb`), document)
  // Reduced from the sources so colour and coverage scale independently: the
  // scan's colour padding under transparent texels survives.
  await toSharp(await loadCutout(color, alpha, PLANT_TEXTURE_PX))
    .webp({ quality: 80, alphaQuality: 90, exact: true })
    .toFile(join(OUT_DIR, `${name}.webp`))
}

await mkdir(OUT_DIR, { recursive: true })
const [grassFiles, dandelionFiles, nettleFiles, mossFiles] = await Promise.all([
  fetchScan("grass_medium_01", "4k"),
  fetchScan(DANDELION.asset),
  fetchScan(NETTLE.asset),
  fetchScan("moss_01", "1k"),
])
const grassScan = await loadCutout(grassFiles.color, grassFiles.alpha)
const dandelion = await loadPlant(dandelionFiles.mesh, DANDELION)
await buildBlades(grassScan)
await buildCards(grassScan, dandelion.primitives, await loadCutout(dandelionFiles.color, dandelionFiles.alpha))
await writePlant("dandelion", dandelion, dandelionFiles)
await writePlant("nettle", await loadPlant(nettleFiles.mesh, NETTLE), nettleFiles)
await buildMoss(mossFiles)
for (const name of (await readdir(OUT_DIR)).sort()) {
  console.log(`[plants] ${name}: ${((await readFile(join(OUT_DIR, name))).length / 1024).toFixed(0)} KB`)
}
