// SidePanel.js — the MORNING control column (CONTRACT §8). Wires the recipe
// sliders, price slider, restock buttons, advertising selector, staff toggles,
// the capacity readout and the OPEN button to GameState. It reads the live
// pure-sim helpers (recipeScore, willingness, priceFactor) so the player sees
// the same numbers the simulation will use, and refreshes its readouts whenever
// the day, inventory or cash changes. All controls are disabled outside MORNING.
//
// DOM ownership (from index.html, per CONTRACT §8):
//   #recipe-lemons #recipe-sugar #recipe-ice  (range inputs) + #recipe-score
//   #price-input (range)                       + #price-accept
//   #restock-list (buttons injected here)
//   #ad-select  #staff-cashier #staff-clown
//   #capacity-readout  #btn-open
//   #forecast  #news-line   (painted from DAY_START for context)

import {
  RECIPE,
  BULK_TIERS,
  AD_TIERS,
  GLASSES_PER_PITCHER,
  ICE_PER_GLASS,
  ICE_MELT_BASE,
  OPEN_MINUTES,
  STAFF,
  SHELF_LIFE,
  UNIT_COST,
} from '../sim/balance.js';
import { recipeScore } from '../sim/recipe.js';
import { willingness, priceFactor } from '../sim/demand.js';
import { money, pct, temp as fmtTemp, weatherGlyph } from './format.js';
import { createInfoTip } from './InfoTips.js';
import { Events } from '../sim/EventBus.js';

// Price slider bounds (display-only; the sim clamps price >= 0 in setPrice).
const PRICE_MIN = 0;       // dollars/glass
const PRICE_MAX = 8;       // generous ceiling so even Stadium pricing fits
const PRICE_STEP = 0.05;   // 5¢ granularity

// Ingredients offered in the restock list, paired with the inventory key they
// fill. (BULK_TIERS uses singular keys; inv uses 'cups' for cups.)
// `defaultTier` indexes BULK_TIERS[bulkKey] for the amount the restock <select>
// pre-selects — chosen to match the old tutorial starter kit (lemon 24, sugar 12,
// ice 200, cup 75 ≈ $16) so the recommended buy is one tap away.
const RESTOCK_KINDS = [
  { bulkKey: 'lemon', invKey: 'lemons', label: 'Lemons', defaultTier: 1 },
  { bulkKey: 'sugar', invKey: 'sugar', label: 'Sugar', defaultTier: 0 },
  { bulkKey: 'ice', invKey: 'ice', label: 'Ice', defaultTier: 1 },
  { bulkKey: 'cup', invKey: 'cups', label: 'Cups', defaultTier: 0 },
];

const $ = (id) => document.getElementById(id);

// initSidePanel(state, bus, controller) — bind every MORNING control once, then
// keep readouts current via bus subscriptions. Returns nothing useful (the
// panel lives in the DOM); the bus subscriptions live for the page lifetime.
export function initSidePanel(state, bus, controller) {
  const els = {
    lemons: $('recipe-lemons'),
    sugar: $('recipe-sugar'),
    ice: $('recipe-ice'),
    recipeScore: $('recipe-score'),
    price: $('price-input'),
    priceAccept: $('price-accept'),
    priceValue: $('price-value'),
    openHint: $('open-hint'),
    restockList: $('restock-list'),
    adSelect: $('ad-select'),
    cashier: $('staff-cashier'),
    clown: $('staff-clown'),
    capacity: $('capacity-readout'),
    open: $('btn-open'),
    forecast: $('forecast'),
    news: $('news-line'),
  };

  // --- one-time setup of slider ranges, ad buttons & restock buttons -------
  configureRecipeSliders(els);
  configurePriceSlider(els);
  const adButtons = buildAdSelector(els.adSelect, state);
  const restockButtons = buildRestockList(els.restockList, state, bus, refreshAll);

  // Ice-insight line, injected under the restock list (index.html ships static
  // markup, so we create it here). It demystifies where ice goes — the #1 source
  // of player confusion — by showing per-glass + per-pitcher use and the day's
  // melt, and warns loudly when far more ice is on hand than the day can use
  // (leftover ice is dumped at close, so over-buying is pure waste).
  els.iceNote = document.createElement('p');
  els.iceNote.id = 'ice-note';
  els.iceNote.className = 'ice-note';
  els.iceNote.hidden = true;
  if (els.restockList && els.restockList.parentElement) {
    els.restockList.parentElement.appendChild(els.iceNote);
  }

  // Ingredient-freshness line, injected right after the ice note. Lemons & sugar
  // spoil by AGE (not by use), so without a cue the drop at close looks identical
  // to ordinary usage. This mirrors paintIceNote's literacy approach for the OTHER
  // perishable trap: it reports the oldest batch's remaining shelf life and shouts
  // when a batch will be binned at the very next close. dayBought is already on
  // state (lemonBatches/sugarBatches) and the panel redraws on INVENTORY, so this
  // needs no new plumbing.
  els.freshNote = document.createElement('p');
  els.freshNote.id = 'fresh-note';
  els.freshNote.className = 'fresh-note';
  els.freshNote.hidden = true;
  if (els.iceNote.parentElement) {
    els.iceNote.insertAdjacentElement('afterend', els.freshNote);
  }

  // Live MORNING staff readout + a disabled-phase hint, both injected once into
  // the ops section that holds the staff toggles. The readout gives a toggle an
  // immediate on-screen consequence (today's wage overhead + serve/patience
  // effect); the hint makes the OPEN/REPORT disabled state read as "comes back
  // tomorrow" instead of "broken". No new bus events (CONTRACT §728) — both are
  // repainted from the existing staff change handlers + refreshAll.
  const staffHost = els.cashier?.closest('.staff-toggles')?.parentElement
    ?? els.cashier?.closest('.panel-ops')
    ?? els.adSelect?.parentElement;
  els.staffReadout = document.createElement('p');
  els.staffReadout.id = 'staff-readout';
  els.staffReadout.className = 'staff-readout';
  els.phaseHint = document.createElement('p');
  els.phaseHint.id = 'ops-phase-hint';
  els.phaseHint.className = 'phase-hint';
  els.phaseHint.textContent = 'Marketing & staff are set in the morning — available before you Open.';
  els.phaseHint.hidden = true;
  if (staffHost) {
    staffHost.appendChild(els.staffReadout);
    staffHost.appendChild(els.phaseHint);
  }

  // Clickable "?" info tips that explain each section + the marketing/staff
  // options (what they do AND when they're worth the money). Built once.
  setupInfoTips(state);

  // --- recipe sliders: write state, recompute score for TODAY's temp -------
  const onRecipeInput = () => {
    state.setRecipe({
      lemons: Number(els.lemons.value),
      sugar: Number(els.sugar.value),
      ice: Number(els.ice.value),
    });
    // Mirror back the clamped values the state actually stored.
    els.lemons.value = state.recipe.lemons;
    els.sugar.value = state.recipe.sugar;
    els.ice.value = state.recipe.ice;
    const score = recipeScore(state.recipe, state.weather.temp);
    bus.emit(Events.RECIPE, { recipe: { ...state.recipe }, recipeScore: score });
    paintRecipeScore(els, score);
    paintCapacity(els, state); // recipe changes how far ingredients stretch
  };
  els.lemons.addEventListener('input', onRecipeInput);
  els.sugar.addEventListener('input', onRecipeInput);
  els.ice.addEventListener('input', onRecipeInput);

  // --- price slider: write state, show live estimated acceptance -----------
  const onPriceInput = () => {
    const p = Number(els.price.value);
    state.setPrice(p);
    els.price.value = state.price; // reflect clamp (price >= 0)
    bus.emit(Events.PRICE, { price: state.price });
    paintPriceAccept(els, state);
    paintPriceValue(els, state); // keep the #price-value chip in lock-step
  };
  els.price.addEventListener('input', onPriceInput);

  // --- ad selector: write state, restyle the active tier -------------------
  for (const btn of adButtons) {
    btn.addEventListener('click', () => {
      if (state.phase !== 'MORNING') return;
      state.setAd(btn.dataset.adKey);
      paintAdSelector(adButtons, state);
    });
  }

  // --- staff toggles: write state, refresh the live wage/effect readout ----
  els.cashier.addEventListener('change', () => {
    state.setStaff('cashier', els.cashier.checked);
    paintStaffReadout(els, state); // immediate on-screen consequence of the toggle
    paintCapacity(els, state);     // a cashier serves faster → capacity hint shifts
  });
  els.clown.addEventListener('change', () => {
    state.setStaff('clown', els.clown.checked);
    paintStaffReadout(els, state);
  });

  // --- OPEN button: hand off to the day controller -------------------------
  els.open.addEventListener('click', () => {
    if (state.phase !== 'MORNING') return;
    controller.open();
  });

  // --- full repaint: pull every readout/control from current state ---------
  function refreshAll() {
    // recipe sliders + score
    els.lemons.value = state.recipe.lemons;
    els.sugar.value = state.recipe.sugar;
    els.ice.value = state.recipe.ice;
    paintRecipeScore(els, recipeScore(state.recipe, state.weather.temp));

    // price slider + acceptance + the #price-value chip
    els.price.value = state.price;
    paintPriceAccept(els, state);
    paintPriceValue(els, state);

    // staff + ad
    els.cashier.checked = !!state.staff.cashier;
    els.clown.checked = !!state.staff.clown;
    paintAdSelector(adButtons, state);
    paintStaffReadout(els, state);

    // restock on-hand counts + affordability
    paintRestock(restockButtons, state);

    // morning context (forecast / news)
    paintContext(els, state);

    // disable the whole panel outside MORNING (phase gate). paintCapacity runs
    // LAST so its readiness soft-gate on #btn-open is never clobbered by the
    // broad phase-based setEnabled above.
    setEnabled(els, adButtons, restockButtons, state.phase === 'MORNING');
    paintCapacity(els, state);
    paintFreshnessNote(els, state);
  }

  // --- bus subscriptions: keep the panel in sync ---------------------------
  bus.on(Events.DAY_START, refreshAll);
  bus.on(Events.INVENTORY, () => {
    paintRestock(restockButtons, state);
    paintCapacity(els, state);
    paintFreshnessNote(els, state); // batches changed → re-check oldest-batch age
  });
  bus.on(Events.CASH, () => {
    // cash gates affordability of restock tiers + the OPEN guard implicitly
    paintRestock(restockButtons, state);
  });

  // initial paint (DAY_START will fire from BusinessDay.init too, but paint now
  // so the panel is correct even before the first event arrives)
  refreshAll();
}

// ---- one-time builders --------------------------------------------------

// configureRecipeSliders — clamp each range input to the RECIPE min/max so the
// player can never request an out-of-band recipe.
function configureRecipeSliders(els) {
  els.lemons.min = RECIPE.lemonMin;
  els.lemons.max = RECIPE.lemonMax;
  els.lemons.step = 1;
  els.sugar.min = RECIPE.sugarMin;
  els.sugar.max = RECIPE.sugarMax;
  els.sugar.step = 1;
  els.ice.min = RECIPE.iceMin;
  els.ice.max = RECIPE.iceMax;
  els.ice.step = 1;
}

// configurePriceSlider — set the display range for the price control.
function configurePriceSlider(els) {
  els.price.min = PRICE_MIN;
  els.price.max = PRICE_MAX;
  els.price.step = PRICE_STEP;
}

// buildAdSelector — render one chunky button per AD_TIERS entry into #ad-select.
// Each button carries its tier key on dataset.adKey. Returns the button array.
function buildAdSelector(host, state) {
  host.innerHTML = '';
  const buttons = [];
  for (const tier of AD_TIERS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ad-btn';
    btn.dataset.adKey = tier.key;
    const cost = tier.cost > 0 ? ` (${money(tier.cost)})` : '';
    btn.textContent = `${tier.label}${cost}`;
    // Rich hover detail straight from the balance copy (what it does + when it
    // pays off); the section's "?" info tip gives the same as a clickable popover.
    btn.title = `${tier.desc}\n${tier.why}`;
    host.appendChild(btn);
    buttons.push(btn);
  }
  return buttons;
}

// buildRestockList — for every ingredient, render ONE compact row: the on-hand
// count, an amount <select> (the BULK_TIERS tiers), and a single Buy button.
// The select replaces the old wall of 2–3 tier buttons per ingredient (works as
// a dropdown on desktop and a native picker on mobile), which frees the space to
// fold Recipe + Price + Stock into one page. Buying reads the selected tier,
// calls state.buyBulk, and refreshes; failures (cash / cap) flash on the button.
//
// The Buy button keeps data-bulk-key (and a data-tier-index mirroring the live
// selection) so the first-run tutorial can still spotlight "buy lemons" etc.
// Returns a descriptor list used by paintRestock for counts/affordability.
function buildRestockList(host, state, bus, refreshAll) {
  host.innerHTML = '';
  const rows = [];
  for (const kind of RESTOCK_KINDS) {
    const tiers = BULK_TIERS[kind.bulkKey];

    const row = document.createElement('div');
    row.className = 'restock-row';

    const count = document.createElement('span');
    count.className = 'restock-count';
    row.appendChild(count);

    // amount selector — one option per tier ("+24 · $7.20")
    const select = document.createElement('select');
    select.className = 'restock-amount';
    select.setAttribute('aria-label', `${kind.label} amount to buy`);
    for (let i = 0; i < tiers.length; i++) {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `+${tiers[i].qty} · ${money(tiers[i].price)}`;
      select.appendChild(opt);
    }
    // pre-select the recommended starter amount, clamped to the tier count
    select.value = String(Math.min(kind.defaultTier ?? 0, tiers.length - 1));

    // single Buy button — the tutorial anchor (data-bulk-key); tier-index mirrors
    // the live selection so any tooling keyed on it still resolves.
    const buyBtn = document.createElement('button');
    buyBtn.type = 'button';
    buyBtn.className = 'restock-btn';
    buyBtn.dataset.bulkKey = kind.bulkKey;
    buyBtn.dataset.tierIndex = select.value;
    buyBtn.textContent = 'Buy';

    const selectedTier = () => tiers[Number(select.value) || 0];
    const updateTitle = () => {
      const t = selectedTier();
      buyBtn.title = `${kind.label}: ${t.qty} for ${money(t.price)} (${money(t.price / t.qty)}/unit)`;
    };
    updateTitle();

    select.addEventListener('change', () => {
      buyBtn.dataset.tierIndex = select.value;
      updateTitle();
      paintRestock(rows, state); // re-gate affordability for the new amount
    });

    buyBtn.addEventListener('click', () => {
      if (state.phase !== 'MORNING') return;
      const i = Number(select.value) || 0;
      const tier = tiers[i];
      const res = state.buyBulk(kind.bulkKey, i);
      if (res.ok) {
        // cash + inventory both moved; let the conductor's events drive the rest
        // of the UI, and repaint this panel fully right away.
        bus.emit(Events.CASH, { cash: state.cash, delta: -tier.price });
        bus.emit(Events.INVENTORY, { inv: state.inv, pitcher: state.pitcher });
        // a successful spend: announce it so audio/etc. can react (§12.7).
        bus.emit(Events.PURCHASE, { kind: 'restock' });
        refreshAll();
      } else {
        // refused (no cash / at storage cap): surface it on the bus too.
        bus.emit(Events.DENIED, { reason: res.reason });
        flashDenied(buyBtn, res.reason);
      }
    });

    row.append(select, buyBtn);
    host.appendChild(row);
    rows.push({ kind, count, select, buyBtn });
  }
  return rows;
}

// setupInfoTips — attach the clickable "?" popovers once. Section headers get an
// overview; the two staff toggles get their own role tip. The ad tiers carry the
// same copy as rich hover titles (set in buildAdSelector), and the section "?"
// gives the clickable version, so a player never has to guess what a purchase does.
function setupInfoTips(state) {
  const tip = (selector, opts) => {
    const host = document.querySelector(selector);
    if (host) host.appendChild(createInfoTip(opts));
  };

  tip('.panel-recipe .panel-title', {
    title: 'Recipe (per pitcher)',
    body:
      'Your mix for one pitcher (8 glasses). A higher Recipe score means more customers like the taste and buy.\n' +
      'Lemons and sugar have a fixed sweet spot. The ideal amount of ICE rises with temperature — hot days want more ice, cool days less. Straying from the ideal lowers the score.',
  });

  tip('.panel-price .panel-title', {
    title: 'Price per glass',
    body:
      '"Est. acceptance" is the share of today\'s customers willing to pay this price.\n' +
      'Charge more = more profit per glass but fewer buyers. Charge less = more volume, thinner margin. Hot days, big crowds, and nicer locations all let you charge more.',
  });

  // The headline answer to "what are these and why would I pay for them?"
  tip('.panel-ops .panel-title', {
    title: 'Marketing & Staff',
    body:
      'Optional DAILY costs, paid whether or not you sell.\n\n' +
      'ADVERTISING brings more customers (hover a tier for details). It only pays off once you can serve the bigger crowd.\n\n' +
      'STAFF help a busy counter cope: a Cashier serves faster; a Clown makes the line wait longer before leaving.\n\n' +
      'Rule of thumb: spend here only when customers are walking away — watch for "Line too long" in the end-of-day report.',
  });

  // Per-staff tips, inserted as SIBLINGS after each toggle label (a button placed
  // INSIDE a <label> would toggle its checkbox; a sibling button never does).
  const staffTip = (inputId, key) => {
    const input = document.getElementById(inputId);
    const label = input?.closest('.staff-toggle');
    if (!label) return;
    const s = STAFF[key];
    label.insertAdjacentElement(
      'afterend',
      createInfoTip({
        title: `${s.label} — ${money(s.wage)}/day`,
        body: `${s.desc}\n\nWhen it's worth it: ${s.why}`,
      }),
    );
  };
  staffTip('staff-cashier', 'cashier');
  staffTip('staff-clown', 'clown');
}

// ---- painters -----------------------------------------------------------

// paintRecipeScore — show today's quality as just the percentage. The panel
// already carries a "Recipe score" label in markup, so we drop the redundant
// "Recipe quality:" prefix to avoid reading "Recipe score Recipe quality: 95%".
function paintRecipeScore(els, score) {
  els.recipeScore.textContent = pct(score);
}

// paintPriceAccept — live estimated fraction of buyers who'll accept the price,
// using the same willingness/priceFactor the sim uses for today's weather.
function paintPriceAccept(els, state) {
  const W = willingness(state, state.weather);
  const accept = priceFactor(state.price, W);
  els.priceAccept.textContent =
    `${money(state.price)}/glass — ~${pct(accept)} will buy`;
}

// paintAdSelector — toggle the .active class onto the chosen tier's button.
function paintAdSelector(buttons, state) {
  for (const btn of buttons) {
    btn.classList.toggle('active', btn.dataset.adKey === state.adTier);
  }
}

// paintStaffReadout — the live MORNING staff line. Gives each toggle an
// immediate, legible consequence: today's wage overhead (paid whether or not you
// sell) plus the serve/patience effect each hire grants. Reads STAFF.wage and the
// derived serveRate/patience so the numbers match what open() will charge and what
// the sim will use — no new state, no new bus events (CONTRACT §728).
function paintStaffReadout(els, state) {
  const node = els.staffReadout;
  if (!node) return;
  const hires = [];
  let wage = 0;
  if (state.staff.cashier) { hires.push(STAFF.cashier.label); wage += STAFF.cashier.wage; }
  if (state.staff.clown) { hires.push(STAFF.clown.label); wage += STAFF.clown.wage; }

  if (hires.length === 0) {
    // Nudge with the price of each option so the cost is known before clicking.
    node.innerHTML =
      `No staff hired. Cashier <strong>${money(STAFF.cashier.wage)}/day</strong> (serves faster), ` +
      `Clown <strong>${money(STAFF.clown.wage)}/day</strong> (line waits longer).`;
    return;
  }

  const d = state.derived();
  node.innerHTML =
    `${hires.join(' + ')} hired: <strong>${money(wage)}/day</strong> wages — ` +
    `serve ~${d.serveRate.toFixed(2)} glasses/min, line tolerates ${d.patience}.`;
}

// paintRestock — refresh each ingredient's on-hand count and disable tiers the
// player can't currently afford (only meaningful in MORNING; phase-gating is
// applied separately by setEnabled).
function paintRestock(rows, state) {
  for (const { kind, count, select, buyBtn } of rows) {
    const onHand = Math.floor(state.inv[kind.invKey] ?? 0);
    count.textContent = `${kind.label}: ${onHand}`;
    const tiers = BULK_TIERS[kind.bulkKey];
    const tier = tiers[Number(select.value) || 0];
    buyBtn.classList.toggle('too-poor', state.cash < (tier?.price ?? 0));
  }
}

// paintCapacity — the max number of glasses the CURRENT stock can ultimately
// serve, given the current recipe. Each glass needs: a cup, ICE_PER_GLASS
// serving ice, and a 1/GLASSES_PER_PITCHER share of a pitcher's ingredients
// (recipe.lemons lemons, recipe.sugar sugar, recipe.ice pitcher-ice). Already-
// brewed glasses in the pitcher only still need a cup + serving ice. We take the
// limiting ingredient across all of these.
function paintCapacity(els, state) {
  const { inv, recipe, pitcher } = state;
  const ready = pitcher.glassesLeft; // already brewed; no more pitcher ingredients

  // How many ADDITIONAL pitchers the raw ingredients can make.
  const byLemons = recipe.lemons > 0 ? Math.floor(inv.lemons / recipe.lemons) : Infinity;
  const bySugar = recipe.sugar > 0 ? Math.floor(inv.sugar / recipe.sugar) : Infinity;
  // pitcher-ice and serving-ice both draw from inv.ice, so ice is handled jointly below.
  const pitchersFromDry = Math.min(byLemons, bySugar);
  const glassesFromDry = pitchersFromDry === Infinity
    ? Infinity
    : pitchersFromDry * GLASSES_PER_PITCHER;

  // Total ice budget must cover (pitcher-ice per brewed pitcher) + (serving ice
  // per glass). Solve for the max servable glasses g (beyond the ready ones)
  // such that ceil(g/GLASSES_PER_PITCHER)*recipe.ice + g*ICE_PER_GLASS <= inv.ice,
  // while serving the `ready` glasses first costs ready*ICE_PER_GLASS serving ice.
  const glasses = maxGlasses(inv, recipe, ready, glassesFromDry);

  els.capacity.textContent =
    `Can serve ~${glasses} glass${glasses === 1 ? '' : 'es'} from stock`;

  // Demystify ice (the #1 confusion) + warn on over-buying.
  paintIceNote(els, state, glasses);

  // Readiness soft-gate: the player can only Open in MORNING AND with at least
  // one servable glass, so they can never open an empty stand (a dead day) or
  // soft-lock the tutorial. This is additive to the broad phase-based gate in
  // setEnabled — it only ever tightens (never re-enables) #btn-open.
  paintOpenReadiness(els, state, glasses);
}

// paintOpenReadiness — gate #btn-open on (MORNING && servable>0) and toggle the
// #open-hint accordingly. Only restricts the button (never loosens the phase
// gate). When nothing is servable, the hint nudges the player to stock up.
function paintOpenReadiness(els, state, servable) {
  const isMorning = state.phase === 'MORNING';
  if (els.open && isMorning) {
    // During MORNING the phase gate enables Open; here we refine on servable so
    // the button reflects live stock (enable as soon as a glass is buyable,
    // disable again if it drops to zero). Outside MORNING we leave #btn-open to
    // the phase-based setEnabled (which keeps it disabled), so we don't override.
    els.open.disabled = servable <= 0;
  }
  if (els.openHint) {
    if (isMorning && servable <= 0) {
      els.openHint.textContent = 'Buy lemons, sugar, ice & cups, then Open!';
      els.openHint.hidden = false;
    } else {
      els.openHint.hidden = true;
    }
  }
}

// paintPriceValue — mirror the live price onto the #price-value chip beside the
// price control, formatted as money (e.g. "$2.50").
function paintPriceValue(els, state) {
  if (els.priceValue) els.priceValue.textContent = money(state.price);
}

// paintIceNote — the ice-literacy line. Ice is the trap players misjudge: each
// glass quietly burns ICE_PER_GLASS *serving* ice on top of the recipe's *mix*
// ice, warm days melt a chunk over the day, and ANY leftover is dumped at close
// (it does not carry over without the Ice-O-Matic). So we spell out, in plain
// numbers for the player's CURRENT stock & recipe & weather: where the ice goes,
// roughly how much the day will melt, and — loudly — when they're holding far
// more than the day could ever use (pure waste they should not buy).
//   servableGlasses = the glasses the WHOLE current stock can ultimately serve
//   (already the min across cups/ice/ingredients), passed in from paintCapacity.
function paintIceNote(els, state, servableGlasses) {
  const note = els.iceNote;
  if (!note) return;
  const { inv, recipe } = state;
  if ((inv.ice ?? 0) <= 0) { note.hidden = true; return; }
  note.hidden = false;

  const d = state.derived();
  // Ice-O-Matic owners never melt or dump — say so, and stop worrying them.
  if (d.noIceMelt) {
    note.className = 'ice-note';
    note.textContent =
      `❄ ${Math.floor(inv.ice)} ice on hand. Ice-O-Matic: ice never melts and carries to tomorrow — stock up freely.`;
    return;
  }

  // Ice the current stock will actually consume if fully sold: serving ice for
  // every servable glass + mix ice for the pitchers those glasses need.
  const pitchers = Math.ceil(servableGlasses / GLASSES_PER_PITCHER);
  const iceToServe = servableGlasses * ICE_PER_GLASS + pitchers * recipe.ice;
  // Rough full-day melt at today's temperature (upper bound: assumes ice is on
  // hand all day). meltRate mirrors BusinessDay.step exactly, incl. difficulty.
  const meltRate = ICE_MELT_BASE * state.diff().meltMult * Math.max(0, (state.weather.temp - 10) / 10);
  const fullDayMelt = Math.round(meltRate * OPEN_MINUTES);
  const likelyUsed = Math.min(Math.floor(inv.ice), Math.round(iceToServe + fullDayMelt));
  const surplus = Math.floor(inv.ice) - likelyUsed;

  // Over-buy warning when the surplus is both large in absolute terms and a real
  // fraction of what's held — that ice is destined for the bin at close. Only when
  // the stand can actually serve something: if servableGlasses is 0 the real
  // problem is missing OTHER ingredients (the open-hint already nudges that), so
  // "buy less ice" would be misleading — fall through to the neutral line instead.
  if (servableGlasses > 0 && surplus > 40 && surplus > inv.ice * 0.25) {
    note.className = 'ice-note ice-note--warn';
    note.textContent =
      `⚠ ${Math.floor(inv.ice)} ice — today likely uses only ~${likelyUsed} ` +
      `(≈${fullDayMelt} melts away). About ${surplus} will be DUMPED at close (ice isn't saved). Buy less ice.`;
  } else {
    note.className = 'ice-note';
    note.textContent =
      `❄ ${Math.floor(inv.ice)} ice: ${ICE_PER_GLASS}/glass served + ${recipe.ice}/pitcher mixed` +
      `, ≈${fullDayMelt} melts today. Leftover is dumped at close.`;
  }
}

// paintFreshnessNote — the lemon/sugar literacy line, the spoilage analogue of
// paintIceNote. Lemons & sugar spoil by AGE, not by use: a batch bought on day D
// is binned at the close of day D + SHELF_LIFE[kind] + difficulty grace (see
// spoilage.ageBatches — drop when `day - dayBought >= shelfLife`). FIFO churn
// means a tidy player rarely sees it, and when it fires the inventory drop at
// close looks identical to ordinary usage — so this is the only pre-close cue.
// We report the OLDEST surviving batch's remaining shelf life (the soonest to
// perish) per ingredient and escalate to a loud warning when a batch expires at
// the very next close. Mr. Fridge (derived.noSpoil) stops aging entirely.
function paintFreshnessNote(els, state) {
  const note = els.freshNote;
  if (!note) return;

  const lemonB = state.lemonBatches ?? [];
  const sugarB = state.sugarBatches ?? [];
  const hasStock = lemonB.length > 0 || sugarB.length > 0;
  if (!hasStock) { note.hidden = true; return; }
  note.hidden = false;

  // Mr. Fridge owners never spoil — reassure them and stop worrying them, exactly
  // as paintIceNote does for the Ice-O-Matic.
  if (state.derived().noSpoil) {
    note.className = 'fresh-note';
    note.textContent = '🧊 Mr. Fridge: lemons & sugar never spoil — stockpile in bulk freely.';
    return;
  }

  const grace = state.diff().shelfLifeBonus;
  // Per ingredient, find the oldest surviving batch (max age) and its qty, then
  // turn that into days-until-spoil. daysLeft <= 0 means it perishes at this close.
  const summarize = (batches, kind, label) => {
    if (batches.length === 0) return null;
    const shelf = SHELF_LIFE[kind] + grace;
    let oldest = null; // the batch nearest to spoiling
    let expiringQty = 0; // total qty that spoils at the NEXT close
    for (const b of batches) {
      const daysLeft = shelf - (state.day - b.dayBought);
      if (oldest === null || daysLeft < oldest.daysLeft) oldest = { daysLeft, qty: b.qty };
      if (daysLeft <= 1) expiringQty += b.qty; // bought long enough ago to go tonight
    }
    return { label, kind, daysLeft: oldest.daysLeft, expiringQty };
  };

  const items = [summarize(lemonB, 'lemon', 'lemons'), summarize(sugarB, 'sugar', 'sugar')]
    .filter(Boolean);

  // At-risk: any stock that spoils at the next close (daysLeft <= 1). Warn loudly
  // with the dollar value lost, mirroring the ice over-buy warning.
  const atRisk = items.filter((it) => it.expiringQty > 0);
  if (atRisk.length > 0) {
    const parts = atRisk.map((it) => {
      const loss = it.expiringQty * UNIT_COST[it.kind];
      return `${it.expiringQty} ${it.label} (${money(loss)})`;
    });
    note.className = 'fresh-note fresh-note--warn';
    note.textContent =
      `⚠ Spoiling tonight: ${parts.join(', ')} will be tossed at close. Brew or sell them today, or buy Mr. Fridge.`;
    return;
  }

  // Otherwise the neutral line: how fresh the oldest of each ingredient is.
  note.className = 'fresh-note';
  const parts = items.map((it) => {
    const n = it.daysLeft;
    const when = n <= 1 ? 'expires tonight' : `expires in ${n} day${n === 1 ? '' : 's'}`;
    return `${it.label} ${when}`;
  });
  note.textContent = `🍋 Freshness: ${parts.join('; ')}. Lemons & sugar spoil by age, not use.`;
}

// maxGlasses — exact integer search for total servable glasses (ready pitcher
// glasses + freshly brewed) limited by cups, serving ice, pitcher ingredients
// and pitcher ice. Cheap linear count; inventory is small.
function maxGlasses(inv, recipe, ready, glassesFromDry) {
  const cups = Math.floor(inv.cups ?? 0);
  let iceLeft = inv.ice ?? 0;
  let glasses = 0;

  // Serve the already-brewed glasses first: each needs a cup + serving ice.
  let readyLeft = ready;
  while (
    readyLeft > 0 &&
    glasses < cups &&
    iceLeft >= ICE_PER_GLASS
  ) {
    iceLeft -= ICE_PER_GLASS;
    glasses++;
    readyLeft--;
  }

  // Then brew & serve from raw ingredients, one pitcher at a time. Each new
  // pitcher consumes recipe.ice pitcher-ice up front; each glass then needs a
  // cup + serving ice. Stop at the dry-ingredient ceiling.
  let dryGlasses = glassesFromDry === Infinity ? Number.MAX_SAFE_INTEGER : glassesFromDry;
  while (dryGlasses > 0) {
    if (iceLeft < recipe.ice) break;            // can't even brew the pitcher
    iceLeft -= recipe.ice;                       // pitcher-ice paid once
    let perPitcher = Math.min(GLASSES_PER_PITCHER, dryGlasses);
    let pouredThisPitcher = 0;
    while (
      pouredThisPitcher < perPitcher &&
      glasses < cups &&
      iceLeft >= ICE_PER_GLASS
    ) {
      iceLeft -= ICE_PER_GLASS;
      glasses++;
      pouredThisPitcher++;
    }
    dryGlasses -= perPitcher;
    // If we couldn't pour any glass from this pitcher (out of cups or serving
    // ice), no further pitcher will help either.
    if (pouredThisPitcher === 0) break;
    if (glasses >= cups) break;                  // cups exhausted
  }

  return glasses;
}

// paintContext — show the morning's forecast glyphs/temps and the news line so
// the player can plan the recipe/price before opening.
function paintContext(els, state) {
  if (els.forecast) {
    const shown = state.forecastShown ?? [];
    els.forecast.textContent =
      'Forecast: ' +
      shown
        .map((d) => `${weatherGlyph(d.key)} ${fmtTemp(d.temp)}`)
        .join('   ');
  }
  if (els.news) {
    els.news.textContent = state.news?.text ?? '';
  }
}

// setEnabled — gate every interactive control on MORNING. Outside MORNING the
// panel is read-only (the day is running or the report is up).
function setEnabled(els, adButtons, restockButtons, on) {
  const disabled = !on;
  els.lemons.disabled = disabled;
  els.sugar.disabled = disabled;
  els.ice.disabled = disabled;
  els.price.disabled = disabled;
  els.cashier.disabled = disabled;
  els.clown.disabled = disabled;
  els.open.disabled = disabled;
  for (const btn of adButtons) btn.disabled = disabled;
  for (const { select, buyBtn } of restockButtons) {
    select.disabled = disabled;
    buyBtn.disabled = disabled;
  }
  // Outside MORNING the marketing/staff controls are greyed by design; surface a
  // hint so the disabled state reads as "set this before you Open" rather than a
  // broken click. The live wage readout is only meaningful while editable.
  if (els.phaseHint) els.phaseHint.hidden = !disabled;
  if (els.staffReadout) els.staffReadout.hidden = disabled;
}

// flashDenied — brief visual cue when a restock purchase is refused (no cash or
// at the storage cap). Non-blocking; clears itself.
function flashDenied(btn, reason) {
  const cls = reason === 'cap' ? 'denied-cap' : 'denied-cash';
  btn.classList.add(cls);
  window.setTimeout(() => btn.classList.remove(cls), 450);
}
