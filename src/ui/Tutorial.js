// Tutorial.js — the first-run guided tour for Lemonade Stand Tycoon
// (TUTORIAL_CONTRACT §5). This is the *director*: it sequences the lemon-mascot
// coach-marks, reads the bus + DOM to auto-advance, renders the live checklist
// and the first-sale toast, and writes the `lst.tutorialDone` flag when the
// player finishes or skips.
//
// Hard rules honored here (TUTORIAL_CONTRACT §0):
//   - GUIDE-ONLY ECONOMY: this file never touches `balance.js` or GameState start
//     values. It only reads state and routes the player toward a sane starter
//     kit. The only writes to the world are the player's own clicks on the
//     spotlit control (Spotlight owns the cut-out lockout).
//   - STRICT LOCKOUT: each anchored step spotlights exactly ONE control — and the
//     four "Stock up" sub-steps spotlight ONLY the recommended tier button, so
//     the player can't overspend or open an empty stand (soft-lock).
//   - READ-ONLY BUS: detection is `bus.on(...)` only. The tutorial NEVER emits a
//     gameplay event (faking PURCHASE/OPEN/etc. would fire real world/audio/day
//     side effects). Every `on()` returns an unsubscribe fn we capture + tear
//     down on done/skip/dispose; the high-frequency first-sale listener is
//     unsubscribed after the first hit.
//   - REDUCED MOTION / A11Y: all motion lives in CSS (reduced-motion guarded);
//     we never advance a step off an animation/transition end. Spotlight handles
//     the dialog role, focus and Esc->Skip; we just feed it copy + targets.
//   - DEFENSIVE: localStorage is wrapped in try/catch; nothing here throws into
//     bootstrap. `dispose()` is fully idempotent.
//
// No external assets, no build step, ES module, named export only.

import { createSpotlight } from './Spotlight.js';
import { createMascot } from './LemonMascot.js';
import { Events } from '../sim/EventBus.js';

// localStorage flag key (TUTORIAL_CONTRACT §1). Written (guarded) on complete OR
// skip; main.js reads it at boot and clears it on ?reset=1 / ?tutorial=1.
const FLAG_KEY = 'lst.tutorialDone';

// Recommended starter kit the tour rails to (TUTORIAL_CONTRACT §1, verified vs
// BULK_TIERS — total $16.00 of $20). `bulkKey` is SINGULAR (matches the buttons'
// data-bulk-key); `invKey` is PLURAL (matches state.inv.*). `tier` indexes
// BULK_TIERS[bulkKey] and selects the lone clickable button per sub-step, which
// is what enforces the no-overspend lockout.
const STOCK_STEPS = [
  { bulkKey: 'lemon', invKey: 'lemons', tier: 1, body: "You're out of lemons — grab a pack!" },
  { bulkKey: 'sugar', invKey: 'sugar', tier: 0, body: 'Now sugar.' },
  { bulkKey: 'ice', invKey: 'ice', tier: 1, body: 'Plenty of ice.' },
  { bulkKey: 'cup', invKey: 'cups', tier: 0, body: 'And cups to serve in.' },
];

// Build the live restock-button selector for a given sub-step. Re-resolved each
// time because the restock list is rebuilt via `innerHTML=''` (SidePanel) — a
// cached node would go stale.
function restockSelector(bulkKey) {
  // The restock UI is now one Buy button per ingredient (with an amount <select>
  // that defaults to the recommended starter tier), so we spotlight by ingredient
  // only — the player buys whatever the dropdown is set to, and the step advances
  // when that ingredient's on-hand count goes positive (checkStockProgress).
  return `#restock-list .restock-btn[data-bulk-key="${bulkKey}"]`;
}

// Guarded flag write. A throw here must never escape into bootstrap.
function writeDoneFlag() {
  try {
    localStorage.setItem(FLAG_KEY, '1');
  } catch (_) {
    /* private mode / disabled storage — the tour still completes visually */
  }
}

// initTutorial(state, bus, controller) -> { startTutorial, dispose }
// `state`  — the live GameState (read-only here; we never mutate it).
// `bus`    — the EventBus (we only subscribe; never emit).
// `controller` — the day controller (unused: the player drives every action via
//                the spotlit control; included to match the contract signature
//                and for forward-compat).
export function initTutorial(state, bus, controller) {
  // ----------------------------------------------------------------- lifecycle
  let running = false; // guards startTutorial idempotency
  let finished = false; // true once we've torn down (no double teardown)
  const unsubs = []; // every bus.on() unsubscribe fn, drained on teardown
  let spotlight = null; // the Spotlight controller (created on start)
  let checklist = null; // the checklist widget handle (created on start)
  let toastEl = null; // the transient first-sale toast node
  let toastMascot = null; // its sm mascot avatar
  let toastTimer = 0; // auto-dismiss timer for the toast
  let firstSaleUnsub = null; // CUSTOMER_SERVED listener (dropped after first hit)

  // The tutorial-layer host (Spotlight mounts its own dim here too). Checklist /
  // toast are siblings of the dim so they float above the scrim.
  const layer = typeof document !== 'undefined'
    ? document.getElementById('tutorial-layer')
    : null;

  // Step machine state. `stockIndex` walks the four Stock-up sub-steps.
  let stepName = null; // current logical step id (for re-entrancy guards)
  let stockIndex = 0;

  // Track checklist completion so auto-advance + ticks stay idempotent even if
  // an event fires more than once (e.g. RECIPE on every slider nudge). Reset by
  // resetSession() so a replay (help button) starts from a clean slate.
  let done = freshDone();

  function freshDone() {
    return {
      recipe: false,
      price: false,
      stock: [false, false, false, false],
      open: false,
      sale: false,
    };
  }

  // -------------------------------------------------------------- subscriptions
  // Subscribe read-only and remember the unsubscribe fn for teardown.
  function sub(type, fn) {
    const off = bus.on(type, fn);
    if (typeof off === 'function') unsubs.push(off);
    return off;
  }

  function drainSubs() {
    while (unsubs.length) {
      const off = unsubs.pop();
      try {
        off();
      } catch (_) {}
    }
    firstSaleUnsub = null;
  }

  // ---------------------------------------------------------------- checklist
  // A small persistent widget above the dim listing the five trackable goals,
  // ticking live as events land. "Stock up" is one line that fills to (n/4).
  function buildChecklist() {
    if (!layer) return null;
    const root = document.createElement('div');
    root.className = 'tut-checklist';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.setAttribute('aria-label', 'Tutorial progress');

    const heading = document.createElement('p');
    heading.className = 'tut-checklist-title';
    const count = document.createElement('span');
    count.className = 'tut-checklist-count';
    heading.append('Getting started ', count);
    root.appendChild(heading);

    const ul = document.createElement('ul');
    ul.className = 'tut-check-list';

    // Each item: a tickbox + label. The stock item carries its own (n/4) tail.
    const items = {};
    const makeItem = (key, label) => {
      const li = document.createElement('li');
      li.className = 'tut-check';
      li.dataset.key = key;
      const box = document.createElement('span');
      box.className = 'tut-check-box';
      box.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.className = 'tut-check-label';
      text.textContent = label;
      li.append(box, text);
      ul.appendChild(li);
      items[key] = { li, text, baseLabel: label };
      return items[key];
    };

    makeItem('recipe', 'Recipe');
    makeItem('price', 'Price');
    makeItem('stock', 'Stock up (0/4)');
    makeItem('open', 'Open');
    makeItem('sale', 'First sale');

    root.appendChild(ul);
    layer.appendChild(root);

    // The five top-level goals (stock counts as one line) for the "x of 5".
    const TOTAL = 5;
    function refreshCount() {
      const n =
        (done.recipe ? 1 : 0) +
        (done.price ? 1 : 0) +
        (done.stock.every(Boolean) ? 1 : 0) +
        (done.open ? 1 : 0) +
        (done.sale ? 1 : 0);
      count.textContent = `${n} of ${TOTAL}`;
    }

    // tick(key): mark a line done with a small CSS pop. The 'stock' line updates
    // its (n/4) tail every call and only flips to done at 4/4.
    function tick(key) {
      const item = items[key];
      if (!item) {
        refreshCount();
        return;
      }
      if (key === 'stock') {
        const n = done.stock.filter(Boolean).length;
        item.text.textContent = `Stock up (${n}/4)`;
        if (n >= 4) item.li.classList.add('is-done');
      } else {
        item.li.classList.add('is-done');
      }
      // Re-trigger the pop animation (no-op under reduced motion via CSS).
      item.li.classList.remove('just-ticked');
      // Force reflow so the animation restarts even on rapid re-ticks.
      void item.li.offsetWidth;
      item.li.classList.add('just-ticked');
      refreshCount();
    }

    refreshCount();

    return {
      root,
      tick,
      destroy() {
        try {
          if (root.parentNode) root.parentNode.removeChild(root);
        } catch (_) {}
      },
    };
  }

  // ------------------------------------------------------------------- toast
  // First-sale celebration: a small toast (no spotlight) in the tutorial layer.
  // Auto-dismisses; also removed on teardown. The world's coin pop / sale sfx
  // already fire via main — we add only the lemon mascot's cheer here.
  function showFirstSaleToast() {
    if (!layer) return;
    clearToast();

    toastEl = document.createElement('div');
    toastEl.className = 'tut-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');

    // A cheering sm mascot beside the message (the toast lives outside the
    // callout, so it builds its own avatar via the shared factory).
    try {
      toastMascot = createMascot({ size: 'sm' });
    } catch (_) {
      toastMascot = null;
    }
    if (toastMascot && toastMascot.el) {
      try {
        toastMascot.setExpression('cheer');
      } catch (_) {}
      const avatar = document.createElement('div');
      avatar.className = 'tut-toast-avatar';
      avatar.appendChild(toastMascot.el);
      toastEl.appendChild(avatar);
    }

    const msg = document.createElement('p');
    msg.className = 'tut-toast-msg';
    msg.textContent = 'Your first sale! 🍋';
    toastEl.appendChild(msg);

    layer.appendChild(toastEl);

    // Auto-dismiss after a few seconds; teardown also clears it.
    try {
      toastTimer = window.setTimeout(clearToast, 3600);
    } catch (_) {
      toastTimer = 0;
    }
  }

  function clearToast() {
    if (toastTimer) {
      try {
        window.clearTimeout(toastTimer);
      } catch (_) {}
      toastTimer = 0;
    }
    if (toastMascot && typeof toastMascot.destroy === 'function') {
      try {
        toastMascot.destroy();
      } catch (_) {}
    }
    toastMascot = null;
    if (toastEl) {
      try {
        if (toastEl.parentNode) toastEl.parentNode.removeChild(toastEl);
      } catch (_) {}
    }
    toastEl = null;
  }

  // ------------------------------------------------------------------- helpers
  // Live servable-glasses count for the "Ready" step. Prefer reading the live
  // capacity readout (kept exact by SidePanel); fall back to a conservative
  // bound from inventory if the text can't be parsed.
  function servableNow() {
    try {
      const el = document.getElementById('capacity-readout');
      if (el && typeof el.textContent === 'string') {
        const m = el.textContent.match(/(\d+)/);
        if (m) return Number(m[1]);
      }
    } catch (_) {}
    // Fallback: cups are the usual binding constraint for the starter kit.
    try {
      return Math.max(0, Math.floor(state.inv.cups || 0));
    } catch (_) {
      return 0;
    }
  }

  // Common skip handler shared by every step's Skip affordance + Esc.
  function onSkip() {
    teardown(false);
  }

  // Map a spotlight target selector → the Citrus Dock section key that contains
  // it, so the dock can reveal that sheet/tab BEFORE the step is spotlit. The
  // footer-anchored steps (#capacity-readout, #btn-open) and the centered cards
  // (target: null) return null → the sheet closes (the footer is always visible).
  function sectionForTarget(target) {
    if (typeof target !== 'string') return null;
    if (target.includes('.panel-recipe')) return 'recipe';
    if (target.includes('.panel-price')) return 'price';
    if (target.includes('#restock-list') || target.includes('.panel-restock')) return 'stock';
    if (target.includes('.panel-ops')) return 'ops';
    if (target.includes('.panel-forecast')) return 'forecast';
    return null;
  }

  // show() wrapper that always wires our skip handler (Spotlight also renders the
  // Skip affordance + Esc binding, calling this). CRITICAL: before Spotlight
  // measures the target, synchronously reveal the dock section that holds it.
  // SheetNav.revealSection mounts the section with NO transition (the instant
  // path), so the target has its final bounding rect in the same frame — this is
  // what stops the no-Next steps (Stock buys, Open) from hanging behind a closed
  // or mid-animation sheet. Guarded by optional chaining so an older bundle
  // without a nav just falls back to Spotlight's "target vanished → centered".
  function show(opts) {
    if (!spotlight) return;
    try {
      controller?.nav?.revealSection?.(sectionForTarget(opts && opts.target));
    } catch (_) { /* never let the reveal bridge break the tour */ }
    try {
      spotlight.show({ ...opts, onSkip });
    } catch (_) {}
  }

  // ---------------------------------------------------------------- step machine
  // Step 1 — Welcome (centered card, full dim, no hole).
  function stepWelcome() {
    stepName = 'welcome';
    show({
      target: null,
      title: 'Welcome to Lemonade Stand Tycoon!',
      body: 'Make lemonade, sell it, get rich — want a quick hand?',
      mascotExpression: 'wave',
      actions: [
        { label: 'Show me the ropes', kind: 'primary', onClick: stepRecipe },
        { label: "I've got this", kind: 'ghost', onClick: onSkip },
      ],
    });
  }

  // Step 2 — Recipe. Advance on Events.RECIPE OR the Next fallback (defaults are
  // already valid, so the player can simply proceed).
  function stepRecipe() {
    stepName = 'recipe';
    show({
      target: '.panel-recipe',
      title: 'Recipe',
      body: 'Mix your recipe — the defaults are great; add ice on hot days.',
      stepLabel: 'Step 2 of 6',
      mascotExpression: 'point',
      actions: [{ label: 'Next', kind: 'primary', onClick: advanceRecipe }],
    });
  }

  function advanceRecipe() {
    if (stepName !== 'recipe') return;
    if (!done.recipe) {
      done.recipe = true;
      if (checklist) checklist.tick('recipe');
    }
    stepPrice();
  }

  // Step 3 — Price. Advance on Events.PRICE OR Next.
  function stepPrice() {
    stepName = 'price';
    show({
      target: '.panel-price',
      title: 'Price',
      body: 'Set your price. Watch Est. acceptance — too high and fewer buy.',
      stepLabel: 'Step 3 of 6',
      mascotExpression: 'point',
      actions: [{ label: 'Next', kind: 'primary', onClick: advancePrice }],
    });
  }

  function advancePrice() {
    if (stepName !== 'price') return;
    if (!done.price) {
      done.price = true;
      if (checklist) checklist.tick('price');
    }
    stockIndex = 0;
    stepStock();
  }

  // Step 4 — Stock up (four sub-steps). Each sub-step spotlights ONLY the
  // recommended tier button; buying it advances via Events.INVENTORY when the
  // matching ingredient's on-hand count goes positive. The button is re-resolved
  // each sub-step by selector (the restock list is rebuilt via innerHTML='').
  function stepStock() {
    if (stockIndex >= STOCK_STEPS.length) {
      stepReady();
      return;
    }
    stepName = 'stock';
    const s = STOCK_STEPS[stockIndex];
    show({
      target: restockSelector(s.bulkKey),
      title: 'Stock up',
      body: s.body,
      stepLabel: `Step 4 of 6 · ${stockIndex + 1}/4`,
      mascotExpression: 'point',
      // No Next: the only way forward is the (single) spotlit buy button. This
      // is the lockout that prevents overspend / empty-open.
    });
  }

  // Detect that the current Stock-up ingredient was purchased (its inv count is
  // now positive) and walk to the next sub-step / the Ready step.
  function checkStockProgress() {
    if (stepName !== 'stock') return;
    const s = STOCK_STEPS[stockIndex];
    if (!s) return;
    let onHand = 0;
    try {
      onHand = Number(state.inv[s.invKey] || 0);
    } catch (_) {
      onHand = 0;
    }
    if (onHand > 0) {
      if (!done.stock[stockIndex]) {
        done.stock[stockIndex] = true;
        if (checklist) checklist.tick('stock');
      }
      stockIndex += 1;
      stepStock();
    }
  }

  // Step 5 — Ready. Read the live servable count; advance via Next.
  function stepReady() {
    stepName = 'ready';
    const n = servableNow();
    show({
      target: '#capacity-readout',
      title: 'Ready to roll',
      body: `You can serve ~${n} glass${n === 1 ? '' : 'es'} now. You're ready!`,
      stepLabel: 'Step 5 of 6',
      mascotExpression: 'happy',
      actions: [{ label: 'Next', kind: 'primary', onClick: stepOpen }],
    });
  }

  // Step 6 — Open. Spotlight #btn-open (Spotlight scrolls it into view). Advance
  // on Events.OPEN. Until here Open was never reachable -> no empty-open dead day.
  function stepOpen() {
    stepName = 'open';
    show({
      target: '#btn-open',
      title: 'Open up!',
      body: 'Open the stand and watch the day roll!',
      stepLabel: 'Step 6 of 6',
      mascotExpression: 'point',
      // No Next: the player must click Open (the lone spotlit control).
    });
  }

  // Events.OPEN handler: tick Open, hide the spotlight (the day is now running),
  // and wait for the first sale / day end. We keep the layer mounted so the
  // checklist stays visible above the running day.
  function onOpen() {
    if (stepName !== 'open') return;
    stepName = 'running';
    if (!done.open) {
      done.open = true;
      if (checklist) checklist.tick('open');
    }
    // Clear the coach-mark + hole so the player can interact with the live game;
    // the checklist + (upcoming) toast remain.
    if (spotlight) {
      try {
        spotlight.hide();
      } catch (_) {}
    }
  }

  // Step 7 — First sale toast on the first Events.CUSTOMER_SERVED, then drop the
  // (high-frequency) listener immediately.
  function onFirstSale() {
    if (done.sale) return;
    done.sale = true;
    if (checklist) checklist.tick('sale');
    showFirstSaleToast();
    // Unsubscribe the first-sale listener right away (CUSTOMER_SERVED fires on
    // every glass — we only want the first).
    if (typeof firstSaleUnsub === 'function') {
      try {
        firstSaleUnsub();
      } catch (_) {}
      // also drop it from the unsubs list so teardown doesn't double-call.
      const i = unsubs.indexOf(firstSaleUnsub);
      if (i !== -1) unsubs.splice(i, 1);
      firstSaleUnsub = null;
    }
  }

  // Step 8 — Finish (centered card) on day-1 Events.DAY_END. Natural completion:
  // we render a closing card with a single "Let's go!" action that tears down.
  function onDayEnd(payload) {
    // Only the FIRST day's close ends the tutorial. Read the report's day if
    // present, else fall back to live state.day. Once finished we ignore further
    // DAY_END (teardown unsubscribes anyway).
    if (finished) return;
    let day = state && typeof state.day === 'number' ? state.day : 1;
    try {
      if (payload && payload.report && typeof payload.report.day === 'number') {
        day = payload.report.day;
      }
    } catch (_) {}
    if (day !== 1) return;

    stepName = 'finish';
    // Mark any not-yet-ticked goals visually complete (e.g. the player skipped a
    // sale-less day) is NOT done — we only celebrate genuine completion. The
    // checklist reflects whatever truly happened.
    // Write the flag now (idempotent) so a hard reload mid-finish-card still
    // counts as done.
    writeDoneFlag();

    // Clear any lingering coach-mark/toast, then show the centered finish card.
    clearToast();
    show({
      target: null,
      title: 'You survived Day 1!',
      body: 'Restock each morning and grow your empire. Tap ❔ anytime for help.',
      mascotExpression: 'cheer',
      actions: [
        {
          label: "Let's go!",
          kind: 'primary',
          onClick: () => teardown(true),
        },
      ],
    });
  }

  // --------------------------------------------------------------------- wiring
  // Subscribe the read-only auto-advance + checklist listeners. Each handler is
  // idempotent and guards on the current step so a stray event can't desync the
  // machine.
  function wireBus() {
    // RECIPE: tick + auto-advance from the Recipe step.
    sub(Events.RECIPE, () => {
      if (!done.recipe && stepName === 'recipe') {
        advanceRecipe();
      } else if (!done.recipe) {
        // Player edited the recipe before/after the step — still tick the goal.
        done.recipe = true;
        if (checklist) checklist.tick('recipe');
      }
    });

    // PRICE: tick + auto-advance from the Price step.
    sub(Events.PRICE, () => {
      if (!done.price && stepName === 'price') {
        advancePrice();
      } else if (!done.price) {
        done.price = true;
        if (checklist) checklist.tick('price');
      }
    });

    // INVENTORY: drives the four Stock-up sub-steps (and refreshes the Ready
    // readout indirectly — SidePanel repaints capacity on this same event).
    sub(Events.INVENTORY, () => {
      checkStockProgress();
    });

    // OPEN: the stand opened — tick Open and dismiss the coach-mark.
    sub(Events.OPEN, () => {
      onOpen();
    });

    // CUSTOMER_SERVED: first sale only (the handler self-unsubscribes).
    firstSaleUnsub = sub(Events.CUSTOMER_SERVED, () => {
      onFirstSale();
    });

    // DAY_END: finish card on day 1's close.
    sub(Events.DAY_END, (payload) => {
      onDayEnd(payload);
    });
  }

  // --------------------------------------------------------------------- teardown
  // teardown(natural): unsubscribe everything, destroy the spotlight + checklist
  // + toast, and write the done flag. `natural` is true only on the Finish
  // card's action; both skip and finish persist the flag. Fully idempotent.
  function teardown(natural) {
    if (finished) return;
    finished = true;
    running = false;

    // Persist the flag on BOTH finish and skip (TUTORIAL_CONTRACT §1).
    writeDoneFlag();

    drainSubs();
    clearToast();

    if (spotlight) {
      try {
        spotlight.destroy();
      } catch (_) {}
      spotlight = null;
    }
    if (checklist) {
      try {
        checklist.destroy();
      } catch (_) {}
      checklist = null;
    }

    stepName = null;
  }

  // --------------------------------------------------------------------- public
  // resetSession(): wipe the per-session machine so a finished/skipped tour can
  // be replayed (e.g. via the #btn-help button). Tears down any straggling DOM
  // first, then clears progress + flags. Safe to call when nothing is mounted.
  function resetSession() {
    drainSubs();
    clearToast();
    if (spotlight) {
      try {
        spotlight.destroy();
      } catch (_) {}
      spotlight = null;
    }
    if (checklist) {
      try {
        checklist.destroy();
      } catch (_) {}
      checklist = null;
    }
    done = freshDone();
    stockIndex = 0;
    stepName = null;
    finished = false;
    running = false;
  }

  // startTutorial(): idempotent. Spins up the spotlight + checklist, wires the
  // read-only bus listeners, and shows the welcome card. A no-op if a tour is
  // already running. After a prior finish/skip it resets the per-session machine
  // (resetSession) so the help button can replay the tour from the welcome card.
  function startTutorial() {
    if (running) return; // already running -> idempotent no-op
    // A replay (e.g. the help button after a prior finish/skip) resets the
    // per-session machine so the tour can run again from the welcome card.
    if (finished) resetSession();
    running = true;

    try {
      spotlight = createSpotlight();
    } catch (_) {
      spotlight = null;
    }

    checklist = buildChecklist();

    wireBus();
    stepWelcome();
  }

  // dispose(): hard teardown for the page/UI lifecycle (page unload / UI
  // rebuild). Unsubscribes every bus listener, destroys the spotlight, and
  // removes the checklist + toast. Never throws and is fully idempotent.
  //
  // Unlike skip/finish (handled by teardown), disposal is NOT a player decision,
  // so it does NOT write the `lst.tutorialDone` flag — if the tour was mid-flight
  // when the page tore down, the player should see it again next run. (If they
  // already finished/skipped, teardown set the flag earlier; we leave it.)
  function dispose() {
    running = false;
    finished = true;
    drainSubs();
    clearToast();
    if (spotlight) {
      try {
        spotlight.destroy();
      } catch (_) {}
      spotlight = null;
    }
    if (checklist) {
      try {
        checklist.destroy();
      } catch (_) {}
      checklist = null;
    }
    stepName = null;
  }

  return { startTutorial, dispose };
}
