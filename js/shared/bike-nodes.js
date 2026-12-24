// Node names in the road bike export that carry meaning.

// Studio lights, ground plane and shadow catcher exported alongside the bike.
export function isSceneProp(nodeName) {
  return nodeName.startsWith("alights") || nodeName === "Plane" || nodeName === "Circle.007"
}

export function bikeLightEmission(nodeName) {
  return nodeName === "front" || nodeName === "back" ? 1.0 : 0.0
}
