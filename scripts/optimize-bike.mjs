// Optimize Bike
// #############
//
// Shrinks a Blender export of the road bike for the web: drops studio props and
// attributes the renderer never reads, welds duplicate vertices and quantizes what
// is left. Node names survive, because worker/bike-mesh.js finds the lamps by name.
// It does not simplify: even a 0.005% error bound visibly distorts the spokes.
//
// Usage: node scripts/optimize-bike.mjs <export.glb>   (writes assets/roadbike.glb)
// The unoptimized export is in git history: git show 79714d1:assets/roadbike.glb

import { NodeIO } from "@gltf-transform/core"
import { KHRMeshQuantization } from "@gltf-transform/extensions"
import { prune, quantize, weld } from "@gltf-transform/functions"
import { stat } from "fs/promises"
import { resolve } from "path"
import { isSceneProp } from "../js/shared/bike-nodes.js"

const OUT_PATH = resolve(import.meta.dirname, "../assets/roadbike.glb")
const USED_ATTRIBUTES = ["POSITION", "NORMAL"]

const sourcePath = process.argv[2]
if (!sourcePath) throw new Error("usage: node scripts/optimize-bike.mjs <export.glb>")

const io = new NodeIO().registerExtensions([KHRMeshQuantization])
const document = await io.read(resolve(sourcePath))
const root = document.getRoot()
const primitives = () => root.listMeshes().flatMap(mesh => mesh.listPrimitives())

for (const node of root.listNodes()) if (isSceneProp(node.getName())) node.dispose()
for (const prim of primitives()) {
  for (const name of prim.listSemantics()) if (!USED_ATTRIBUTES.includes(name)) prim.setAttribute(name, null)
}
await document.transform(prune(), weld(), quantize({ quantizePosition: 16, quantizeNormal: 8 }))
await io.write(OUT_PATH, document)
console.log(`[bike] ${(await stat(OUT_PATH)).size >> 10} KB`)
