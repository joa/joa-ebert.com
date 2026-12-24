// Moss
// ####
//
// Where moss covers the soil, shared by the ground that shows it and the grass
// passes that thin out over it. It grows in damp hollows across the meadow and
// spreads widest in the shade of the letters (letter-shade.js).

const SHADE_CENTRE: vec2f = vec2f(-11.0, 6.5);
const SHADE_SIZE_WU: f32 = 32.0;
// Share of the blades that give way under a closed moss cushion.
const MOSS_BLADE_LOSS: f32 = 0.88;

fn letterShadeUV(xz: vec2f) -> vec2f {
  return (xz - SHADE_CENTRE) / SHADE_SIZE_WU + 0.5;
}

fn mossCover(xz: vec2f, letterShade: f32, amount: f32) -> f32 {
  let hollows = snowNoise(xz * 0.55 + 17.3) * 0.7 + snowNoise(xz * 2.3 + 4.1) * 0.3;
  let dampness = hollows + letterShade * 0.35;
  let threshold = mix(1.4, 0.5, amount);
  return smoothstep(threshold, threshold + 0.26, dampness);
}

// Blade size left over moss: most blades vanish, the rest stay short.
fn mossBladeScale(cover: f32, seed: f32) -> f32 {
  return select(1.0 - 0.3 * cover, 0.0, seed < cover * MOSS_BLADE_LOSS);
}
