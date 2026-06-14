// spoilage.js — end-of-day spoilage accounting (CONTRACT §4).
//
// Pure-ish: this module is one of the explicitly-allowed mutators (alongside
// weather/reputation). `applySpoilage(state)` is called once at day close by
// BusinessDay._close(), BEFORE the report is assembled, so the report can show
// the dollar value of everything that perished overnight.
//
// It mutates `state` (inventory + batches + pitcher) and fills the dollar
// values in `state.today.spoilage` ({ ice, lemon, sugar, pitcher }), then
// returns that same object for the caller's convenience.
//
// No Three, no Math.random/Date.now — reads only `state` and balance tables.

import { UNIT_COST, SHELF_LIFE, GLASSES_PER_PITCHER } from './balance.js';

// applySpoilage(state) -> state.today.spoilage  (dollar values)
//
// Order of operations mirrors the contract: ice melt, then lemon/sugar aging,
// then any glasses left in an open pitcher. Each section is independently
// gated by the relevant upgrade flag (Ice-O-Matic for ice, Mr. Fridge for
// ingredients) read off `state.derived()`.
export function applySpoilage(state) {
  const d = state.derived();
  const spoilage = state.today.spoilage; // mutated in place: { ice, lemon, sugar, pitcher }

  // --- ICE -----------------------------------------------------------------
  // Ice-O-Matic (derived.noIceMelt) carries ice overnight; otherwise every
  // remaining cube is lost and its purchase value is recorded as spoilage.
  if (!d.noIceMelt) {
    spoilage.ice = state.inv.ice * UNIT_COST.ice;
    state.inv.ice = 0;
  }

  // --- LEMON / SUGAR -------------------------------------------------------
  // Mr. Fridge (derived.noSpoil) negates ingredient aging entirely. Otherwise
  // each batch ages by whole days; a batch bought on day D spoils once
  // (state.day - D) >= SHELF_LIFE[kind]. Surviving batches are kept (FIFO order
  // preserved); spoiled batches contribute qty*UNIT_COST to the spoilage total.
  if (!d.noSpoil) {
    // Difficulty can grant extra shelf-life days (Easy +1) so ingredients are
    // less likely to perish before they're used.
    const grace = state.diff().shelfLifeBonus;
    state.lemonBatches = ageBatches(state.lemonBatches, state.day, SHELF_LIFE.lemon + grace, UNIT_COST.lemon,
      (loss) => { spoilage.lemon += loss; });
    state.sugarBatches = ageBatches(state.sugarBatches, state.day, SHELF_LIFE.sugar + grace, UNIT_COST.sugar,
      (loss) => { spoilage.sugar += loss; });
    // Re-derive inv.lemons / inv.sugar from the surviving batches.
    state.syncInv();
  }

  // --- OPEN PITCHER --------------------------------------------------------
  // Any mixed lemonade left in the pitcher at close is dumped. Its value is the
  // ingredient cost of a full pitcher prorated by the fraction of glasses still
  // unsold (ice in the pitcher recipe is mix ice, distinct from per-glass
  // serving ice, hence recipe.ice is included here).
  if (state.pitcher.glassesLeft > 0) {
    const fullPitcherCost = state.recipe.lemons * UNIT_COST.lemon
      + state.recipe.sugar * UNIT_COST.sugar
      + state.recipe.ice * UNIT_COST.ice;
    spoilage.pitcher = fullPitcherCost * (state.pitcher.glassesLeft / GLASSES_PER_PITCHER);
    state.pitcher.glassesLeft = 0;
  }

  return spoilage;
}

// Drop any batch that has reached its shelf life, reporting the lost dollar
// value via `onLoss`, and return the array of survivors. A batch bought on day
// `dayBought` spoils when `today - dayBought >= shelfLife`.
function ageBatches(batches, today, shelfLife, unitCost, onLoss) {
  const survivors = [];
  for (const batch of batches) {
    if ((today - batch.dayBought) >= shelfLife) {
      onLoss(batch.qty * unitCost);
    } else {
      survivors.push(batch);
    }
  }
  return survivors;
}
