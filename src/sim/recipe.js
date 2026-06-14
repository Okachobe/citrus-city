// recipe.js — pure recipe math (CONTRACT §4). Side-effect free: every function
// is a deterministic transform of its inputs, mutating nothing. All tunables
// come from balance.js; nothing numeric is hardcoded here.

import {
  RECIPE,
  RECIPE_PENALTY,
  UNIT_COST,
  GLASSES_PER_PITCHER,
  ICE_PER_GLASS,
} from './balance.js';

// Small local clamp helper (kept private; the sim has no shared math util).
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

// idealIce(temp) — how many ice cubes a pitcher "wants" for a given air temp.
// Hotter days call for more ice. Bounded to a sane 1..8 cubes per pitcher.
export function idealIce(temp) {
  return clamp(Math.round(temp / 7), 1, 8);
}

// recipeScore(recipe, temp) — 0.05..1 quality of the mix for today's temp.
// Each axis (lemon / sugar / ice) loses points for straying from its ideal;
// lemon/sugar ideals are fixed, the ice ideal tracks temperature via idealIce.
export function recipeScore(recipe, temp) {
  const score =
    1 -
    RECIPE_PENALTY.lemon * Math.abs(recipe.lemons - RECIPE.idealLemons) -
    RECIPE_PENALTY.sugar * Math.abs(recipe.sugar - RECIPE.idealSugar) -
    RECIPE_PENALTY.ice * Math.abs(recipe.ice - idealIce(temp));
  return clamp(score, 0.05, 1);
}

// costPerGlass(recipe) — variable cost to pour one glass: the pitcher's
// ingredient cost amortized over GLASSES_PER_PITCHER, plus the flat per-glass
// serving ice and the cup.
export function costPerGlass(recipe) {
  const pitcherCost =
    recipe.lemons * UNIT_COST.lemon +
    recipe.sugar * UNIT_COST.sugar +
    recipe.ice * UNIT_COST.ice;
  return (
    pitcherCost / GLASSES_PER_PITCHER +
    ICE_PER_GLASS * UNIT_COST.ice +
    UNIT_COST.cup
  );
}
