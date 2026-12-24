// Grass Blade
// ###########
//
// Rest pose of a blade, shared by the G-buffer and shadow passes so a blade and
// its shadow bend alike.

struct BladeDroop {
  mid: vec3f, // offset of the third Bézier control point
  tip: vec3f, // offset of the fourth
}

// Real blades arch over under their own weight. Each one bends along the
// direction its flat side faces; cubing the hash keeps most of them fairly
// upright and lets a minority flop right over.
fn bladeDroop(rotationRad: f32, seed: f32, bladeHeight: f32, amount: f32) -> BladeDroop {
  let facing = vec3f(-sin(rotationRad), 0.0, cos(rotationRad));
  let limpness = fract(seed * 23.17);
  let reach = bladeHeight * amount * mix(0.12, 1.15, limpness * limpness);
  let sag = bladeHeight * min(amount * 0.45 * limpness * limpness * limpness, 0.8);
  return BladeDroop(facing * reach * 0.35, facing * reach - vec3f(0.0, sag, 0.0));
}
