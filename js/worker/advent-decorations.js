// Advent Decorations Worker
// #########################
//
// Builds the Advent installation mesh (~200k vertices of needles, ribbons and
// baubles) off the main thread — on it, the build stalled startup for over a
// tenth of a second. Receives { modelUrl, textModelMatrix, viewerPos, candles,
// lowSpec }; posts the decorations with their buffers transferred, or { error }.

import { loadGLB } from "../shared/glb-loader.js"
import { buildAdventDecorations } from "../webgpu/events/advent/decorations.js"

self.onmessage = async ({ data }) => {
  try {
    const [textMesh] = await loadGLB(data.modelUrl)
    if (!textMesh) throw new Error("text model holds no mesh")
    const decorations = buildAdventDecorations({
      ...data,
      textPositions: textMesh.positions.data,
      textIndices: textMesh.indices.data,
    })
    self.postMessage({ decorations }, [decorations.vertices, decorations.indices.buffer])
  } catch (error) {
    self.postMessage({ error: error.message })
  }
}
