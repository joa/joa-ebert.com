// Mesh Builder
// ############
//
// Accumulates one static, vertex-coloured triangle mesh. Every decoration piece
// (needles, ribbons, baubles, candles) lands in the same buffer so the whole
// installation is one draw in the G-buffer pass and one in the shadow pass.
//
// Vertex layout (20 bytes):
//   position  float32x3
//   normal    snorm8x4   (xyz, w unused)
//   color     unorm8x4   (rgb = albedo, a = smoothness → G-buffer shininess)

export const VERTEX_STRIDE_BYTES = 20

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const normalize = a => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1))
const madd = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]

export const vec = { add, sub, scale, dot, cross, normalize, madd }

// Any unit vector perpendicular to n.
export function perpendicular(n) {
  const helper = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  return normalize(cross(n, helper))
}

// Rotation-minimising frames along a polyline (Wang et al., "Computation of
// Rotation Minimizing Frames", ACM TOG 2008 — the double-reflection method).
// Tubes and needle whorls built on them never twist or flip at inflections,
// which a Frenet frame does on a catenary's straight-ish middle.
export function rotationMinimizingFrames(points, closed = false) {
  const n = points.length
  const tangentAt = i => {
    const prev = points[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]
    const next = points[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]
    return normalize(sub(next, prev))
  }
  const tangents = points.map((point, i) => tangentAt(i))
  const normals = [perpendicular(tangents[0])]
  for (let i = 0; i < n - 1; i++) {
    const v1 = sub(points[i + 1], points[i])
    const c1 = dot(v1, v1) || 1e-12
    const rL = sub(normals[i], scale(v1, (2 / c1) * dot(v1, normals[i])))
    const tL = sub(tangents[i], scale(v1, (2 / c1) * dot(v1, tangents[i])))
    const v2 = sub(tangents[i + 1], tL)
    const c2 = dot(v2, v2) || 1e-12
    normals.push(normalize(sub(rL, scale(v2, (2 / c2) * dot(v2, rL)))))
  }
  return points.map((p, i) => ({ p, t: tangents[i], n: normals[i], b: cross(tangents[i], normals[i]) }))
}

// Resamples a polyline at uniform arc-length spacing.
export function resampleByArcLength(points, spacingWu) {
  const out = [points[0]]
  let carried = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const segment = sub(points[i], a)
    const length = Math.hypot(...segment)
    let s = spacingWu - carried
    while (s <= length) {
      out.push(madd(a, segment, s / length))
      s += spacingWu
    }
    carried = length - (s - spacingWu)
  }
  return out
}

export class MeshBuilder {
  #positions = []
  #normals = []
  #colors = []
  #indices = []

  get vertexCount() {
    return this.#positions.length / 3
  }

  vertex(p, n, rgb, smoothness) {
    this.#positions.push(p[0], p[1], p[2])
    this.#normals.push(n[0], n[1], n[2])
    this.#colors.push(rgb[0], rgb[1], rgb[2], smoothness)
    return this.vertexCount - 1
  }

  triangle(a, b, c) {
    this.#indices.push(a, b, c)
  }

  quad(a, b, c, d) {
    this.#indices.push(a, b, c, a, c, d)
  }

  // A needle as a folded ridge: two thin triangles meeting along its spine, so
  // it catches light on one flank and falls dark on the other like a real one.
  // The shading normal is bent toward the foliage volume's outward direction —
  // the usual foliage trick that makes a mass of needles shade as one soft body
  // instead of noisy per-needle facets.
  needle(base, dir, lengthWu, widthWu, outward, rootRgb, tipRgb, smoothness) {
    const crossed = cross(dir, outward)
    const side = dot(crossed, crossed) > 1e-6 ? normalize(crossed) : perpendicular(dir)
    const up = cross(side, dir)
    const mid = madd(base, dir, lengthWu * 0.35)
    const tip = madd(base, dir, lengthWu)
    const ridge = madd(mid, up, widthWu * 0.35)
    const left = madd(mid, side, -widthWu * 0.5)
    const right = madd(mid, side, widthWu * 0.5)
    const OUTWARD_BEND = 0.55
    const shade = n => normalize(madd(scale(n, 1 - OUTWARD_BEND), outward, OUTWARD_BEND))
    const nLeft = shade(normalize(madd(up, side, -0.7)))
    const nRight = shade(normalize(madd(up, side, 0.7)))
    const nSpine = shade(up)
    const iBase = this.vertex(base, nSpine, rootRgb, smoothness)
    const iTip = this.vertex(tip, nSpine, tipRgb, smoothness)
    const iRidge = this.vertex(ridge, nSpine, tipRgb, smoothness)
    const iLeft = this.vertex(left, nLeft, rootRgb, smoothness)
    const iRight = this.vertex(right, nRight, rootRgb, smoothness)
    this.triangle(iBase, iLeft, iRidge)
    this.triangle(iRidge, iLeft, iTip)
    this.triangle(iBase, iRidge, iRight)
    this.triangle(iRidge, iTip, iRight)
  }

  // Tube along rotation-minimising frames. radiusAt(i, angleRad) may vary the
  // cross-section per ring and around it.
  tube(frames, sides, radiusAt, rgb, smoothness, closed = false) {
    const first = this.vertexCount
    frames.forEach((frame, i) => {
      for (let k = 0; k < sides; k++) {
        const angleRad = (k / sides) * Math.PI * 2
        const dir = add(scale(frame.n, Math.cos(angleRad)), scale(frame.b, Math.sin(angleRad)))
        this.vertex(madd(frame.p, dir, radiusAt(i, angleRad)), dir, rgb, smoothness)
      }
    })
    const rings = closed ? frames.length : frames.length - 1
    for (let i = 0; i < rings; i++) {
      const a = first + i * sides
      const b = first + ((i + 1) % frames.length) * sides
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides
        this.quad(a + k, b + k, b + k1, a + k1)
      }
    }
  }

  // Flat ribbon along a centre line; widthDirs[i] spans its width. Rendered
  // double-sided (cullMode none), the fragment shader flips back-face normals.
  ribbon(points, widthDirs, widthWu, rgb, smoothness) {
    const first = this.vertexCount
    points.forEach((p, i) => {
      const prev = points[Math.max(0, i - 1)]
      const next = points[Math.min(points.length - 1, i + 1)]
      const tangent = normalize(sub(next, prev))
      const across = widthDirs[i]
      const normal = normalize(cross(tangent, across))
      this.vertex(madd(p, across, -widthWu * 0.5), normal, rgb, smoothness)
      this.vertex(madd(p, across, widthWu * 0.5), normal, rgb, smoothness)
    })
    for (let i = 0; i < points.length - 1; i++) {
      const a = first + i * 2
      this.quad(a, a + 2, a + 3, a + 1)
    }
  }

  // Surface of revolution about `axis` through `base`; profile is [radius, height] pairs.
  lathe(base, axis, profile, sides, rgb, smoothness) {
    const u = perpendicular(axis)
    const v = cross(axis, u)
    const first = this.vertexCount
    profile.forEach(([radius, height], j) => {
      const prev = profile[Math.max(0, j - 1)]
      const next = profile[Math.min(profile.length - 1, j + 1)]
      const dr = next[0] - prev[0]
      const dh = next[1] - prev[1]
      for (let k = 0; k < sides; k++) {
        const angleRad = (k / sides) * Math.PI * 2
        const radial = add(scale(u, Math.cos(angleRad)), scale(v, Math.sin(angleRad)))
        const p = madd(madd(base, axis, height), radial, radius)
        const n = normalize(add(scale(radial, dh), scale(axis, -dr)))
        this.vertex(p, n, rgb, smoothness)
      }
    })
    for (let j = 0; j < profile.length - 1; j++) {
      const a = first + j * sides
      const b = a + sides
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides
        this.quad(a + k, a + k1, b + k1, b + k)
      }
    }
  }

  sphere(center, radiusWu, rgb, smoothness, rings = 10, segments = 16, stretch = [1, 1, 1]) {
    const first = this.vertexCount
    for (let j = 0; j <= rings; j++) {
      const polar = (j / rings) * Math.PI
      for (let k = 0; k < segments; k++) {
        const azimuth = (k / segments) * Math.PI * 2
        const n = [Math.sin(polar) * Math.cos(azimuth), Math.cos(polar), Math.sin(polar) * Math.sin(azimuth)]
        const p = [n[0] * stretch[0], n[1] * stretch[1], n[2] * stretch[2]]
        const ns = normalize([n[0] / stretch[0], n[1] / stretch[1], n[2] / stretch[2]])
        this.vertex(madd(center, p, radiusWu), ns, rgb, smoothness)
      }
    }
    for (let j = 0; j < rings; j++) {
      for (let k = 0; k < segments; k++) {
        const k1 = (k + 1) % segments
        const a = first + j * segments
        const b = a + segments
        this.quad(a + k, b + k, b + k1, a + k1)
      }
    }
  }

  // Packs into the interleaved 20-byte layout above.
  build() {
    const count = this.vertexCount
    const bytes = new ArrayBuffer(count * VERTEX_STRIDE_BYTES)
    const f32 = new Float32Array(bytes)
    const i8 = new Int8Array(bytes)
    const u8 = new Uint8Array(bytes)
    const toSnorm = x => Math.round(Math.max(-1, Math.min(1, x)) * 127)
    const toUnorm = x => Math.round(Math.max(0, Math.min(1, x)) * 255)
    for (let v = 0; v < count; v++) {
      const o = v * VERTEX_STRIDE_BYTES
      f32[o / 4] = this.#positions[v * 3]
      f32[o / 4 + 1] = this.#positions[v * 3 + 1]
      f32[o / 4 + 2] = this.#positions[v * 3 + 2]
      i8[o + 12] = toSnorm(this.#normals[v * 3])
      i8[o + 13] = toSnorm(this.#normals[v * 3 + 1])
      i8[o + 14] = toSnorm(this.#normals[v * 3 + 2])
      for (let c = 0; c < 4; c++) u8[o + 16 + c] = toUnorm(this.#colors[v * 4 + c])
    }
    return { vertices: bytes, indices: new Uint32Array(this.#indices), indexCount: this.#indices.length }
  }
}
