// GPU Buffers
// ###########
//
// Geometry, texture, and render target creation. Each init function takes a
// WebGPUDevice and returns the created GPU resources.
//
// - Grass: sparse + dense instanced blades with per-blade voronoi noise
// - Ground, fullscreen quad, 3D noise, wind noise, shadow map, cloud shadow
// - Rain, particles, fireflies, bird geometry, SSAO kernel
// - Render targets: G-buffer MRT, HDR scene, SSAO ping-pong, bloom mips, god ray

import { BIRD_COUNT } from "../shared/boids-system.js"
import { FLOWER_CAPACITY, FLOWER_STRIDE } from "../shared/flower-field.js"
import { smoothstep } from "../shared/math-utils.js"
import { loadGLB, loadGLBNodes } from "../shared/glb-loader.js"
import S from "../shared/settings.js"

// Constants (mirrored from WebGL renderer)
// ########################################

export const AREA_SIZE = 40.0
export const BLADE_HEIGHT = 0.3
export const BLADE_WIDTH = 0.015
// Near-field blade curve. Doubled on desktop (8 → 16) after the LOD, dedup and
// panorama wins freed the vertex budget — the dense field is where individual
// blade silhouettes are actually read. Low-spec takes a smaller step (6 → 8):
// mobile never had the same headroom, and the adaptive grassDenseDensity lever
// (adaptive-quality.js) is its safety valve, not the mesh.
export const BLADE_SEGMENTS = S.lowSpec ? 8 : 16
// Blade mesh LODs. Distant-field blades are widened 2× and stand a few pixels
// tall, and the shadow map resolves silhouettes even less — neither can show a
// full-segment Bézier curve, so coarser strips halve their vertex + curve work.
export const SPARSE_SEGMENTS = S.lowSpec ? 3 : 4
export const SHADOW_SEGMENTS = S.lowSpec ? 2 : 3
export const TILE_SIZE = 2.0
export const TILES_X = Math.ceil((2 * AREA_SIZE) / TILE_SIZE)
export const NUM_TILES = TILES_X * TILES_X
export const DENSE_X = 11
export const DENSE_TILES = DENSE_X * DENSE_X
export const BLADES_SPARSE = S.lowSpecTBDR ? 200 : 400
// Doubled from the historical remainder budget (2975 / 661 per tile) for the
// same reason as BLADE_SEGMENTS. grassDenseDensity draws a per-tile prefix, so
// adaptive quality (and the debug control) can dial this back to the old
// density live without touching the buffers.
export const BLADES_DENSE = S.lowSpecTBDR ? 1322 : 5950
export const BLADE_COUNT = NUM_TILES * BLADES_SPARSE + DENSE_TILES * BLADES_DENSE
export const SHADOWMAP_SIZE = S.lowSpec ? 1024 : 2048
export const GROUND_N = 256
export const BLOOM_LEVELS = S.lowSpec ? 1 : 4
// Sentinel for tile slots the grass worker has not populated yet.
export const TILE_UNSET = 0x7fffffff
export const NOISE_TEX_WIDTH = S.lowSpec ? 64 : 128
export const NOISE_TEX_HEIGHT = S.lowSpec ? 64 : 128
export const NOISE_TEX_DEPTH = S.lowSpec ? 64 : 128
// The period is the noise feature count per tile; the texel count is only how
// finely those features are sampled. The periods stay at their pre-doubling
// values (16 low-spec / 32 desktop — the lattice hash depends only on the
// period, so cloud and fog shapes are bit-identical), while the doubled texel
// count raises sampling from 2 to 4 texels per noise cell — which is what
// sharpens the high fbm octaves the cloud march and fog stack on top.
export const NOISE_TEX_PERIOD_X = NOISE_TEX_WIDTH * 0.25
export const NOISE_TEX_PERIOD_Y = NOISE_TEX_HEIGHT * 0.25
export const NOISE_TEX_PERIOD_Z = NOISE_TEX_DEPTH * 0.25

export { BIRD_COUNT }

// Per bird: position, wing phase, forward direction, bank angle
export const BIRD_INSTANCE_FLOATS = 8

// Grass Buffers
// #############

// One instanced grass field: a ring of gridSize² tiles around the camera, each
// holding bladesPerTile contiguous instances. `seed` decorrelates the two fields'
// blade placement in the voronoi worker — it is a hash input, not an index.
// `distant` marks the field whose blades are sub-texel in the shadow map, so
// adaptive quality may thin it there.
function buildGrassLayer(gpu, { seed, gridSize, bladesPerTile, distant = false }) {
  const bladeCount = gridSize * gridSize * bladesPerTile
  const V = GPUBufferUsage.VERTEX
  const CD = GPUBufferUsage.COPY_DST
  return {
    seed,
    gridSize,
    bladesPerTile,
    bladeCount,
    distant,
    // Interleaved dynamic: [posX,posY,posZ, groundY,roll,lean] stride 24 — updated per tile scroll
    dynamic: gpu.createBuffer(bladeCount * 6 * 4, V | CD),
    // Interleaved static attribs: [height, baseWidth, rotation] stride 12 — filled once by the
    // grass worker (GrassTileWorker.dispatchBladeAttribs); zero-height blades draw nothing until then
    attribs: gpu.createBuffer(bladeCount * 3 * 4, V | CD),
    // Per-blade noise: [tuftDist, tuftSeed, noiseX, noiseY, noiseZ] stride 20
    noise: gpu.createBuffer(bladeCount * 5 * 4, V | CD),
    // Tile each slot is assigned to (set on dispatch) and the tile whose blades
    // the GPU buffers actually hold (set on upload); they differ while in flight.
    tileCoords: new Int32Array(gridSize * gridSize * 2).fill(TILE_UNSET),
    uploadedCoords: new Int32Array(gridSize * gridSize * 2).fill(TILE_UNSET),
  }
}

// One blade mesh at the given segment count: a vertical quad strip whose vertex
// t ∈ [0, 1] drives the Bézier curve in the vertex shader. All LODs share the
// same vertex layout, so every grass pipeline accepts any of them.
function buildBladeMesh(gpu, segments) {
  const vertCount = (segments + 1) * 2
  const vertices = new Float32Array(vertCount * 3)
  const texCoords = new Float32Array(vertCount * 2)
  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const b = i * 2
    vertices.set([0, t, 0, 1, t, 0], b * 3)
    texCoords.set([0, t, 1, t], b * 2)
  }
  const indices = new Uint16Array(segments * 6)
  for (let i = 0; i < segments; i++) {
    const b = i * 2
    indices.set([b, b + 1, b + 2, b + 1, b + 3, b + 2], i * 6)
  }
  return {
    vertices: gpu.createBuffer(vertices, GPUBufferUsage.VERTEX),
    texCoords: gpu.createBuffer(texCoords, GPUBufferUsage.VERTEX),
    indices: gpu.createBuffer(indices, GPUBufferUsage.INDEX),
    indexCount: indices.length,
  }
}

export function initGrassBuffers(gpu) {
  const sparse = buildGrassLayer(gpu, {
    seed: 0,
    gridSize: TILES_X,
    bladesPerTile: BLADES_SPARSE,
    distant: true,
  })
  const dense = buildGrassLayer(gpu, { seed: 1, gridSize: DENSE_X, bladesPerTile: BLADES_DENSE })

  return {
    meshFull: buildBladeMesh(gpu, BLADE_SEGMENTS),
    meshSparse: buildBladeMesh(gpu, SPARSE_SEGMENTS),
    meshShadow: buildBladeMesh(gpu, SHADOW_SEGMENTS),
    // Dense first: it covers the near field, so it primes depth for the sparse draw.
    layers: [dense, sparse],
  }
}

// Flower Buffers
// ##############
//
// Two crossed vertical cards form the impostor. Per vertex: position (vec3f),
// uv (vec2f), and the card's outward normal in the local XZ plane (vec2f) so the
// vertex shader can rotate it into world space. Stride 28 bytes.

export function initFlowerBuffers(gpu) {
  // prettier-ignore
  const verts = new Float32Array([
    // card A — faces +Z: x in [-.5,.5], y in [0,1], z = 0
    -0.5, 0.0, 0.0,  0.0, 0.0,  0.0, 1.0,
     0.5, 0.0, 0.0,  1.0, 0.0,  0.0, 1.0,
    -0.5, 1.0, 0.0,  0.0, 1.0,  0.0, 1.0,
     0.5, 1.0, 0.0,  1.0, 1.0,  0.0, 1.0,
    // card B — faces +X: z in [-.5,.5], y in [0,1], x = 0
     0.0, 0.0, -0.5, 0.0, 0.0,  1.0, 0.0,
     0.0, 0.0,  0.5, 1.0, 0.0,  1.0, 0.0,
     0.0, 1.0, -0.5, 0.0, 1.0,  1.0, 0.0,
     0.0, 1.0,  0.5, 1.0, 1.0,  1.0, 0.0,
  ])
  const indices = new Uint16Array([0, 1, 2, 2, 1, 3, 4, 5, 6, 6, 5, 7])
  const V = GPUBufferUsage.VERTEX
  // Interleaved instances: [posX,posY,posZ, rotation,scale,kind,seed] — updated on tile scroll
  const instances = gpu.createBuffer(FLOWER_CAPACITY * FLOWER_STRIDE * 4, V | GPUBufferUsage.COPY_DST)
  return {
    instances,
    streams: [gpu.createBuffer(verts, V), instances],
    indices: gpu.createBuffer(indices, GPUBufferUsage.INDEX),
    indexFormat: "uint16",
    indexCount: indices.length,
    instanceCount: 0,
  }
}

// One mesh per variant of a plant, scaled to unit height so the instance scale
// means the same as it does for the cards. Each has room for `capacity` instances.
export async function loadPlantMeshes(gpu, url, capacity) {
  const V = GPUBufferUsage.VERTEX
  const variants = await loadGLBNodes(url)
  return variants.map(({ positions, normals, uvs, indices }) => {
    const heightM = positions.reduce((max, v, i) => (i % 3 === 1 ? Math.max(max, v) : max), 0)
    const instances = gpu.createBuffer(capacity * FLOWER_STRIDE * 4, V | GPUBufferUsage.COPY_DST)
    const unitPositions = positions.map(v => v / heightM)
    return {
      instances,
      streams: [...[unitPositions, normals, uvs].map(data => gpu.createBuffer(data, V)), instances],
      indices: gpu.createBuffer(indices, GPUBufferUsage.INDEX),
      indexFormat: indices instanceof Uint32Array ? "uint32" : "uint16",
      indexCount: indices.length,
      instanceCount: 0,
    }
  })
}

// Plant Photos
// ############

const PHOTO_MIP_LEVELS = 5

// A 1×1 stand-in, so the first frames need not wait for the photos.
export function createPlaceholderPhoto(gpu, rgba) {
  const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
  return gpu.createTexture2D(1, 1, "rgba8unorm", usage, new Uint8Array(rgba))
}

export async function loadPhotoTexture(gpu, url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  const blob = await response.blob()
  const decode = resize =>
    createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none", ...resize })
  const base = await decode()
  const { width, height } = base
  const texture = gpu.device.createTexture({
    label: url,
    size: [width, height],
    format: "rgba8unorm",
    mipLevelCount: PHOTO_MIP_LEVELS,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  })
  for (let mipLevel = 0; mipLevel < PHOTO_MIP_LEVELS; mipLevel++) {
    const size = [width >> mipLevel, height >> mipLevel]
    const image =
      mipLevel === 0 ? base : await decode({ resizeWidth: size[0], resizeHeight: size[1], resizeQuality: "medium" })
    gpu.queue.copyExternalImageToTexture({ source: image }, { texture, mipLevel, premultipliedAlpha: false }, size)
    image.close()
  }
  return texture
}

// Ground Buffers
// ##############

export function initGroundBuffers(gpu) {
  const N = GROUND_N
  const SIZE = AREA_SIZE * 2.0
  const positions = new Float32Array((N + 1) * (N + 1) * 3)
  const texCoords = new Float32Array((N + 1) * (N + 1) * 2)
  const indices = new Uint32Array(N * N * 6)
  let pi = 0
  let ti = 0
  for (let z = 0; z <= N; z++) {
    for (let x = 0; x <= N; x++) {
      positions[pi++] = (x / N - 0.5) * SIZE * 2
      positions[pi++] = 0.0
      positions[pi++] = (z / N - 0.5) * SIZE * 2
      texCoords[ti++] = x / N
      texCoords[ti++] = z / N
    }
  }
  let ii = 0
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const tl = z * (N + 1) + x
      const tr = tl + 1
      const bl = tl + (N + 1)
      const br = bl + 1
      indices[ii++] = tl
      indices[ii++] = bl
      indices[ii++] = tr
      indices[ii++] = tr
      indices[ii++] = bl
      indices[ii++] = br
    }
  }
  return {
    streams: [gpu.createBuffer(positions, GPUBufferUsage.VERTEX), gpu.createBuffer(texCoords, GPUBufferUsage.VERTEX)],
    indices: gpu.createBuffer(indices, GPUBufferUsage.INDEX),
    indexFormat: "uint32",
    indexCount: indices.length,
  }
}

// 3D Noise Texture (128³ R8 ~2 MiB desktop, 64³ ~256 KiB low-spec)
// ################################################################

export function initNoiseTextureAsync(gpu) {
  const W = NOISE_TEX_WIDTH,
    H = NOISE_TEX_HEIGHT,
    D = NOISE_TEX_DEPTH
  const PX = NOISE_TEX_PERIOD_X,
    PY = NOISE_TEX_PERIOD_Y,
    PZ = NOISE_TEX_PERIOD_Z
  return new Promise(resolve => {
    const worker = new Worker(new URL("../worker/cloud-noise.js", import.meta.url), { type: "module" })
    worker.onmessage = ({ data: { data } }) => {
      worker.terminate()
      const texture = gpu.createTexture3D(
        W,
        H,
        D,
        "r8unorm",
        GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        data
      )
      resolve({ texture, data })
    }
    worker.postMessage({ W, H, D, PX, PY, PZ })
  })
}

// Wind Noise Texture (256x256 R8)
// ###############################

export function initWindNoiseTexture(gpu) {
  const SIZE = 256
  const PERIOD = 32
  const data = new Uint8Array(SIZE * SIZE)
  const hash = (x, y) => {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
    return n - Math.floor(n)
  }
  for (let ty = 0; ty < SIZE; ty++) {
    for (let tx = 0; tx < SIZE; tx++) {
      const px = ((tx + 0.5) / SIZE) * PERIOD
      const py = ((ty + 0.5) / SIZE) * PERIOD
      const ix = Math.floor(px)
      const iy = Math.floor(py)
      const fx = smoothstep(px - ix)
      const fy = smoothstep(py - iy)
      const a = hash(ix % PERIOD, iy % PERIOD)
      const b = hash((ix + 1) % PERIOD, iy % PERIOD)
      const c = hash(ix % PERIOD, (iy + 1) % PERIOD)
      const d = hash((ix + 1) % PERIOD, (iy + 1) % PERIOD)
      const v = a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy
      data[ty * SIZE + tx] = Math.round(v * 255)
    }
  }
  return gpu.createTexture2D(SIZE, SIZE, "r8unorm", GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST, data)
}

// Rain Buffers
// ############

export function initRainBuffers(gpu, eff) {
  if (!eff.rainPositions) return null
  const V = GPUBufferUsage.VERTEX
  return {
    streams: [gpu.createBuffer(new Float32Array([0.0, 1.0]), V), gpu.createBuffer(eff.rainPositions, V)],
    count: eff.rainCount,
  }
}

// Sprite Buffers (particles, fireflies, flies, bees)
// #################################################
//
// All four are point sprites: an instance position stream that is rewritten
// every frame, plus static per-instance attributes.

function initSpriteBuffers(gpu, positions, attribs, count) {
  if (!positions) return null
  const V = GPUBufferUsage.VERTEX
  const positionBuffer = gpu.createBuffer(positions, V | GPUBufferUsage.COPY_DST)
  return {
    positions: positionBuffer,
    streams: [positionBuffer, ...attribs.map(a => gpu.createBuffer(a, V))],
    count,
  }
}

export function initParticleBuffers(gpu, eff) {
  const buffers = initSpriteBuffers(gpu, eff.particlePositions, [eff.particleSizes], eff.particleCount)
  if (!buffers) return null
  // Lives are simulated on the CPU, so they stream alongside the positions.
  buffers.lives = gpu.createBuffer(eff.particleLives, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST)
  buffers.streams.push(buffers.lives, gpu.createBuffer(eff.particlePhases, GPUBufferUsage.VERTEX))
  return buffers
}

export function initFireflyBuffers(gpu, eff) {
  if (!eff.fireflyPositions) return null
  const usage = GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
  const positions = gpu.createBuffer(eff.fireflyPositions, usage)
  const brightness = gpu.createBuffer(eff.fireflyBrightness, usage)
  return { positions, brightness, streams: [positions, brightness], count: eff.fireflyCount }
}

export function initFlyBuffers(gpu, eff) {
  return initSpriteBuffers(gpu, eff.flyPositions, [eff.flySizes, eff.flyPhases], eff.flyCount)
}

export function initBeeBuffers(gpu, eff) {
  return initSpriteBuffers(gpu, eff.beePositions, [eff.beeSizes, eff.beePhases], eff.beeCount)
}

// Text (GLB) Buffers
// ##################

export async function initTextBuffers(gpu) {
  const meshes = await loadGLB(S.model)
  if (meshes.length === 0) return null
  const mesh = meshes[0]
  const normals = mesh.normals ? mesh.normals.data : new Float32Array(mesh.positions.data.length)
  const V = GPUBufferUsage.VERTEX
  const positions = gpu.createBuffer(mesh.positions.data, V)
  return {
    // The shadow pass needs positions only; the G-buffer pass also needs normals.
    shadowStreams: [positions],
    streams: [positions, gpu.createBuffer(normals, V)],
    indices: gpu.createBuffer(mesh.indices.data, GPUBufferUsage.INDEX),
    indexCount: mesh.indices.count,
    source: { positions: mesh.positions.data, indices: mesh.indices.data }, // for LetterShade
    indexFormat: mesh.indices.data instanceof Uint32Array ? "uint32" : "uint16",
  }
}

// Bike Buffers
// ##################

// The merge runs in worker/bike-mesh.js; resolves to null when the GLB holds no mesh.
function loadBikeMesh() {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../worker/bike-mesh.js", import.meta.url), { type: "module" })
    const settle = (settler, value) => {
      worker.terminate()
      settler(value)
    }
    worker.onmessage = ({ data }) => (data.error ? settle(reject, new Error(data.error)) : settle(resolve, data.bike))
    worker.onerror = event => settle(reject, new Error(event.message))
  })
}

export async function initBikeBuffers(gpu) {
  const bike = await loadBikeMesh()
  if (!bike) return null
  const V = GPUBufferUsage.VERTEX
  const positions = gpu.createBuffer(bike.positions, V)
  return {
    shadowStreams: [positions],
    streams: [
      positions,
      gpu.createBuffer(bike.normals, V),
      gpu.createBuffer(bike.colors, V),
      gpu.createBuffer(bike.material, V),
      gpu.createBuffer(bike.emissive, V),
    ],
    indices: gpu.createBuffer(bike.indices, GPUBufferUsage.INDEX),
    indexFormat: "uint32",
    indexCount: bike.indexCount,
    bbox: bike.bbox,
  }
}

// Bird Buffers
// ############

// Mirrored in bird.inc.wgsl
const BIRD_PART = { body: 0, wing: 1, tail: 2 }
const BIRD_WRIST_X = 0.36

// Cross-sections of the body from throat to rump: a diamond of four vertices each
const BIRD_BODY_RINGS = [
  { z: 0.31, centreY: 0.015, halfWidth: 0.055, halfHeight: 0.055 },
  { z: 0.12, centreY: 0, halfWidth: 0.1, halfHeight: 0.1 },
  { z: -0.24, centreY: 0.01, halfWidth: 0.045, halfHeight: 0.035 },
]

// Right wing; the left one is its mirror image
const BIRD_WING = {
  shoulder: [0.06, 0.04, 0.18],
  armpit: [0.05, 0.02, -0.12],
  wrist: [BIRD_WRIST_X, 0.05, 0.25],
  elbowTrail: [0.34, 0.02, -0.09],
  handLead: [0.62, 0.04, 0.14],
  handTrail: [0.58, 0.02, -0.05],
  tip: [0.88, 0.03, -0.06],
}
const BIRD_WING_TRIANGLES = [
  ["shoulder", "wrist", "armpit"],
  ["armpit", "wrist", "elbowTrail"],
  ["wrist", "handTrail", "elbowTrail"],
  ["wrist", "handLead", "handTrail"],
  ["handLead", "tip", "handTrail"],
]

// A low-poly starling, nose along +z, about 30 shared vertices. At flock distance
// a bird is a dozen pixels wide: the outline and the normals carry it, not detail.
function buildBirdGeometry() {
  const positions = []
  const normals = []
  const indices = []
  const addVertex = ([x, y, z], part, normal) => {
    positions.push(x, y, z, part)
    normals.push(...normal)
    return positions.length / 4 - 1
  }

  const beak = addVertex([0, 0, 0.46], BIRD_PART.body, [0, 0, 1])
  const rings = BIRD_BODY_RINGS.map(({ z, centreY, halfWidth, halfHeight }) =>
    [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ].map(([x, y]) => addVertex([x * halfWidth, centreY + y * halfHeight, z], BIRD_PART.body, [x, y, 0]))
  )
  const [throat, , rump] = rings
  for (let side = 0; side < 4; side++) {
    const next = (side + 1) % 4
    indices.push(beak, throat[side], throat[next])
    for (let r = 0; r + 1 < rings.length; r++) {
      const [a, b, c, d] = [rings[r][side], rings[r][next], rings[r + 1][side], rings[r + 1][next]]
      indices.push(a, c, b, b, c, d)
    }
  }

  const up = [0, 1, 0]
  const [tailRight, tailNotch, tailLeft] = [
    [0.09, 0.01, -0.48],
    [0, 0.01, -0.45],
    [-0.09, 0.01, -0.48],
  ].map(position => addVertex(position, BIRD_PART.tail, up))
  const [rumpRight, , rumpLeft] = rump
  indices.push(rumpRight, tailNotch, tailRight, rumpRight, rumpLeft, tailNotch, rumpLeft, tailLeft, tailNotch)

  for (const side of [1, -1]) {
    const wing = {}
    for (const [name, [x, y, z]] of Object.entries(BIRD_WING)) {
      wing[name] = addVertex([side * x, y, z], BIRD_PART.wing, up)
    }
    for (const [a, b, c] of BIRD_WING_TRIANGLES) {
      // Mirroring flips the winding, by which the shader tells top from underside
      indices.push(wing[a], ...(side > 0 ? [wing[c], wing[b]] : [wing[b], wing[c]]))
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  }
}

export function initBirdBuffers(gpu) {
  const geo = buildBirdGeometry()
  const V = GPUBufferUsage.VERTEX
  const instanceData = new Float32Array(BIRD_COUNT * BIRD_INSTANCE_FLOATS)
  const instanceBuffer = gpu.createBuffer(instanceData.byteLength, V | GPUBufferUsage.COPY_DST)
  return {
    instanceBuffer,
    instanceData,
    instanceCount: BIRD_COUNT,
    // Normals come last: the shadow pass does without them.
    streams: [gpu.createBuffer(geo.positions, V), instanceBuffer, gpu.createBuffer(geo.normals, V)],
    indices: gpu.createBuffer(geo.indices, GPUBufferUsage.INDEX),
    indexFormat: "uint16",
    indexCount: geo.indices.length,
  }
}

// Fullscreen Quad
// ###############

export function initFullscreenQuad(gpu) {
  const V = GPUBufferUsage.VERTEX
  return {
    streams: [
      gpu.createBuffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), V),
      // WebGPU textures: y=0 at top. NDC y=-1 (bottom) must sample UV y=1, not y=0.
      gpu.createBuffer(new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]), V),
    ],
    vertexCount: 4,
  }
}

// Render Targets
// ##############

// Bloom accumulates >1.0 in its additive up-chain, so it needs a float format.
// rg11b10ufloat (when renderable) halves bandwidth vs rgba16float across the
// whole extract/down/up chain; bloom never uses alpha or negative values.
export function bloomChainFormat(device) {
  if (S.lowSpec) return "rgba8unorm"
  return device.features.has("rg11b10ufloat-renderable") ? "rg11b10ufloat" : "rgba16float"
}

// The scene colour buffer holds *pre-tonemap HDR*: the sun disc and bright forward
// lights are written well above 1.0 so the AgX tonemap (which maps up to EV +4)
// can roll them off into hot highlights instead of clipping everything to a flat
// white. rgba16float keeps an alpha channel for the forward alpha/additive blends.
// Low-spec stays rgba8unorm — highlights clip there as before — to spare bandwidth
// on TBDR GPUs. Every pipeline drawing into sceneTexture must use this format.
export const SCENE_FORMAT = S.lowSpec ? "rgba8unorm" : "rgba16float"

// gDepth carries a copy of the NDC depth each G-buffer fragment already computed,
// so the lighting pass can reconstruct world position without sampling the depth
// texture — which is what lets it share a render pass with the sky and forward
// effects (see gbuffer.inc.wgsl). r32float matches depth24plus' precision where it
// matters; r16float would band visibly in SSAO and world-position reconstruction.
export const GDEPTH_FORMAT = "r32float"

export function createRenderTargets(gpu, width, height) {
  const divisor = S.lowSpec ? 4 : 2
  const hw = Math.max(1, Math.floor(width / divisor))
  const hh = Math.max(1, Math.floor(height / divisor))
  // Mobile renders SSAO at half-res; temporal accumulation + linear upsample in
  // postprocess hide the resolution drop. Skip the blur target entirely (the blur
  // pass is also skipped on mobile — see Renderer#renderSSAOPass).
  // Desktop stays at full-res: half-res SSAO + temporal history accumulates
  // into horizontal scanlines (tried 2026-07-07, reverted — and the whole pass
  // is only ~0.1 ms, so there is nothing worth saving here).
  const ssaoW = S.lowSpec ? Math.max(1, Math.floor(width / 2)) : width
  const ssaoH = S.lowSpec ? Math.max(1, Math.floor(height / 2)) : height
  // DoF is half-res everywhere — dof-coc.wgsl box-downsamples a fixed full-res 2×2
  // block per texel, so it cannot follow the bloom/god-ray divisor down to quarter.
  const dofW = Math.max(1, Math.floor(width / 2))
  const dofH = Math.max(1, Math.floor(height / 2))
  const bloomFormat = bloomChainFormat(gpu.device)
  const makeRT = (w, h, fmt) => {
    const texture = gpu.createRenderTarget(w, h, fmt)
    return { texture, view: texture.createView(), width: w, height: h }
  }

  const bloomMips = []
  let mw = hw,
    mh = hh
  for (let i = 0; i < BLOOM_LEVELS; i++) {
    mw = Math.max(1, Math.floor(mw / 2))
    mh = Math.max(1, Math.floor(mh / 2))
    bloomMips.push(makeRT(mw, mh, bloomFormat))
  }
  return {
    gAlbedo: makeRT(width, height),
    gNormal: makeRT(width, height),
    gDepth: makeRT(width, height, GDEPTH_FORMAT),
    sceneTexture: makeRT(width, height, SCENE_FORMAT),
    bloomExtract: makeRT(hw, hh, bloomFormat),
    bloomMips,
    godRay: makeRT(hw, hh),
    // Volumetric fog march: rgb in-scattered light, a transmittance.
    fog: makeRT(hw, hh, "rgba16float"),
    // Half-res DoF: signed-CoC downsample → bokeh gather. rgba16float holds the
    // signed CoC (and unclamped colour) without banding.
    dofDown: makeRT(dofW, dofH, "rgba16float"),
    dofBlur: makeRT(dofW, dofH, "rgba16float"),
    ssao: makeRT(ssaoW, ssaoH),
    ssaoPrev: makeRT(ssaoW, ssaoH),
    ssaoBlur: S.lowSpec ? null : makeRT(width, height),
  }
}

export function destroyRenderTargets(targets) {
  for (const target of Object.values(targets)) {
    for (const rt of Array.isArray(target) ? target : [target]) rt?.texture.destroy()
  }
}

// Shadow Map
// ##########

export function createShadowMap(gpu) {
  return gpu.createDepthTexture(SHADOWMAP_SIZE, SHADOWMAP_SIZE, "depth32float")
}

// Cloud Shadow Texture
// ####################

export function createCloudShadowTexture(gpu) {
  return gpu.createRenderTarget(256, 256, "r8unorm")
}

// Mountain Panorama (lat-long strip, re-baked when sun/camera/atmosphere move)
// ###########################################################################
//
// rgb = premultiplied mountain colour, a = hit mask. HDR mountain colour can
// pass 1.0 at golden hour, so desktop keeps a float format; low-spec's whole
// scene is rgba8unorm anyway.
//
// The strip is wide and short: it covers 360° of azimuth but only the
// [PANO_Y_MIN, PANO_Y_MAX] sliver of elevation (sky-common.inc.wgsl). Azimuth
// is the axis that needs the texels: the header is several times wider than
// tall and its 90° FOV is vertical, so toward the left and right edges the
// perspective stretches the horizon 4–8× sideways. Trunks and crown edges
// there smear into horizontal combs when the strip is too narrow.

export const MOUNTAIN_PANO_FORMAT = S.lowSpec ? "rgba8unorm" : "rgba16float"

export function createMountainPano(gpu) {
  const width = S.lowSpec ? 3072 : 8192
  const height = S.lowSpec ? 192 : 384
  return gpu.createRenderTarget(width, height, MOUNTAIN_PANO_FORMAT)
}

// Mountain Heightmap (1024x1024, GPU-baked, CPU-readable)
// #######################################################

export function createMountainHeightmap(gpu) {
  const size = S.lowSpec ? 1024 : 2048
  return gpu.createReadableRenderTarget(size, size)
}

// Ground Heightmap (512x512, GPU-baked, CPU-readable)
// ###################################################

export function createGroundHeightmap(gpu) {
  return gpu.createReadableRenderTarget(512, 512)
}

// Uniform Buffers
// ###############
//
// A GPU uniform buffer plus its host-side staging, pre-allocated so the render
// loop never allocates. The staging is exposed as both a Float32Array (`f`) and
// a DataView (`dv`) so f32 slots and explicit u32 slots share one struct and
// submit in a single writeBuffer call.

export class UniformBuffer {
  #queue
  buffer
  data
  f
  dv

  constructor(gpu, label, byteSize) {
    this.#queue = gpu.queue
    this.buffer = gpu.device.createBuffer({
      label,
      size: byteSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    this.data = new ArrayBuffer(byteSize)
    this.f = new Float32Array(this.data)
    this.dv = new DataView(this.data)
  }

  set(values) {
    this.f.set(values)
    return this
  }

  write(byteOffset = 0, byteLength = this.data.byteLength - byteOffset) {
    this.#queue.writeBuffer(this.buffer, byteOffset, this.data, byteOffset, byteLength)
  }
}
