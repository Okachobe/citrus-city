// customerDecision.js — the single ordered "gate" pipeline a prospective
// customer runs through the instant they reach the front of the stand's
// attention. Pure: no state mutation, no Math.random/Date.now — the only
// randomness comes from the injected `rng` (state.rng), so a day stays
// deterministic. Imports leave-reason keys from the single source of truth.

import { REASON } from './balance.js';

// decide — evaluate one customer against four sequential gates, short-circuiting
// at the first failure so we never roll dice we don't need (and so each rng()
// call maps to a well-defined gate, keeping the stream reproducible).
//
// Inputs (all supplied by BusinessDay, constant-per-day where noted):
//   hasStock     bool   — can a glass physically be produced right now?
//   stockReason  string — which stock kind is missing ('cups'|'ice'|'ingredients');
//                          echoed back only on an OUT_OF_STOCK reject (for STOCKOUT/VFX).
//   queueLength  int    — customers already waiting in line.
//   patience     int    — this customer's tolerated queue length (state.derived().patience).
//   priceFactor  0..1   — logistic price-acceptance probability (constant for the day).
//   raf          0..1   — recipe-accept factor = 0.4 + 0.6*recipeScore (constant for the day).
//   rng          fn     — seeded PRNG, rng() -> [0,1).
//
// Output: { accept:true } on success, otherwise
//   { accept:false, reason:<REASON.*> } and, for stock failures, the stockReason.
export function decide({ hasStock, stockReason, queueLength, patience, priceFactor, raf, rng }) {
  // Gate 1 — is there anything to sell? (deterministic; no roll)
  if (!hasStock) return { accept: false, reason: REASON.OUT_OF_STOCK, stockReason };

  // Gate 2 — is the line longer than this customer will tolerate? (deterministic)
  if (queueLength >= patience) return { accept: false, reason: REASON.LINE_TOO_LONG };

  // Gate 3 — willingness to pay at the posted price (probabilistic).
  if (rng() >= priceFactor) return { accept: false, reason: REASON.TOO_PRICEY };

  // Gate 4 — does the recipe taste good enough to commit (probabilistic).
  if (rng() >= raf) return { accept: false, reason: REASON.BAD_RECIPE };

  // All gates passed — the customer joins the queue / buys.
  return { accept: true };
}
