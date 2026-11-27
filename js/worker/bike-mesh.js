// Bike Mesh Worker
// ################
//
// Loads the road bike GLB and merges its parts into one mesh. The merge walks
// every vertex of a 12 MiB model, which blocked the main thread for a third of
// a second during startup; here it runs beside it, and the merged typed arrays
// are transferred back zero-copy. Posts { bike } (null when the GLB holds no
// mesh) or { error }.

import { loadGLBMerged } from "../shared/glb-loader.js"

const BIKE_URL = "/assets/roadbike.glb"

function isSceneProp(nodeName) {
  return nodeName.startsWith("alights") || nodeName === "Plane" || nodeName === "Circle.007"
}

function bikeLightEmission(nodeName) {
  return nodeName === "front" || nodeName === "back" ? 1.0 : 0.0
}

async function mergeBike() {
  const bike = await loadGLBMerged(BIKE_URL, {
    skipNode: isSceneProp,
    mirrorHalvesAcrossX: false,
    emissiveNode: bikeLightEmission,
  })
  const buffers = bike ? Object.values(bike).flatMap(value => (ArrayBuffer.isView(value) ? [value.buffer] : [])) : []
  self.postMessage({ bike }, buffers)
}

mergeBike().catch(error => self.postMessage({ error: error.message }))
