// reputation.js — end-of-day reputation update for the active location.
// Pure-ish: the only side effect is mutating the passed `state` (specifically
// `state.rep()`), exactly as the spoilage/weather sim modules are allowed to.
// No Three imports, no Math.random/Date.now — all randomness lives upstream.

import { AD_BY_KEY } from './balance.js';

// Small numeric helper kept local so this module depends only on balance.js.
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Tunables for the end-of-day reputation easing. These weights are local to the
// reputation model (they are not throughput/economy constants) and match the
// algorithm spelled out in CONTRACT §4.
const SATISFACTION_WEIGHTS = { recipe: 0.45, price: 0.25, served: 0.30 };
const SATISFACTION_EASE = 0.35; // how far satisfaction moves toward its target
const POPULARITY_DRIFT = 1.5;   // baseline daily popularity gain (word of mouth)
const POPULARITY_SAT_SLOPE = 0.04; // popularity sway from being above/below "okay" (50)

/**
 * endOfDay(state, W) — ease the current location's satisfaction toward today's
 * target and drift popularity upward, both clamped to 0..100. Mutates
 * `state.rep()` in place (the active {satisfaction, popularity}).
 *
 * @param {object} state  the GameState; reads state.today, state.price, state.adTier
 * @param {number} W      the day's willingness-to-pay (state.today.W), used to judge price fairness
 */
export function endOfDay(state, W) {
  const rep = state.rep();
  const t = state.today;

  // Fraction of would-be customers actually served (1 when nobody showed up).
  const totalLost =
    t.lost.OUT_OF_STOCK + t.lost.LINE_TOO_LONG + t.lost.TOO_PRICEY + t.lost.BAD_RECIPE;
  const servedFrac = t.served / Math.max(1, t.served + totalLost);

  // How fair the price felt vs. willingness-to-pay: 1 when at/below W, falling
  // toward 0 as price overshoots W. Guard W>0 to avoid divide-by-zero.
  const priceFairness =
    W > 0 ? clamp(1 - Math.max(0, (state.price - W) / W), 0, 1) : 0;

  // Target satisfaction blends recipe quality, price fairness, and reliability.
  const S_target =
    100 *
    (SATISFACTION_WEIGHTS.recipe * t.recipeScore +
      SATISFACTION_WEIGHTS.price * priceFairness +
      SATISFACTION_WEIGHTS.served * servedFrac);

  // Ease satisfaction toward the target (sticky reputation, not a jump).
  rep.satisfaction = clamp(
    rep.satisfaction + SATISFACTION_EASE * (S_target - rep.satisfaction),
    0,
    100,
  );

  // Popularity drifts up with a baseline, a sway from satisfaction relative to
  // the neutral midpoint (50), plus today's advertising tier bonus.
  rep.popularity = clamp(
    rep.popularity +
      POPULARITY_DRIFT +
      POPULARITY_SAT_SLOPE * (rep.satisfaction - 50) +
      AD_BY_KEY[state.adTier].popBonus,
    0,
    100,
  );
}
