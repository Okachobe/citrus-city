// bindState.js — the single UI entry point (CONTRACT §8).
//
// main.js calls `initUI(state, bus, controller)` exactly once after the DOM
// skeleton (from index.html) is in place. This module owns nothing of its own:
// it locates the overlay root, then delegates to the three self-contained UI
// installers. Each installer takes the bus and self-subscribes to the events it
// cares about (HUD: cash/time/rep/...; SidePanel: morning controls;
// Modals: report/shop/win). World modules, by contrast, are driven by main —
// they never touch the bus.
//
// Keeping all three wired from one place means main only knows about a single
// `initUI` call, and the UI's knowledge of `controller` stays limited to
// `controller.open()` / `controller.startNewDay()` (plus any recompute helper).

import { initHUD } from './HUD.js';
import { initSidePanel } from './SidePanel.js';
import { initModals } from './Modals.js';
import { initSheetNav } from './SheetNav.js';
import { initTutorial } from './Tutorial.js';

/**
 * Wire up the entire DOM overlay.
 *
 * @param {object} state      the single mutable GameState
 * @param {object} bus        the shared EventBus (UI self-subscribes)
 * @param {object} controller exposes open() / startNewDay() (the BusinessDay)
 * @returns {{ showStartModal: function, startTutorial: function }} the
 *   start-modal opener main uses at boot to offer Continue/New Game (§12.7) and
 *   the tutorial launcher main uses to fire the first-run tour / `#btn-help`
 *   replay (TUTORIAL_CONTRACT §7). HUD/SidePanel returns are unused here.
 */
export function initUI(state, bus, controller) {
  // The overlay container must exist before any sub-installer runs; if it is
  // missing the page skeleton is broken and there is nothing meaningful the UI
  // can bind to, so fail loudly rather than half-initialising.
  const uiRoot = document.getElementById('ui-root');
  if (!uiRoot) {
    throw new Error('[bindState] #ui-root not found — index.html overlay skeleton missing.');
  }

  // Order is not load-bearing: the three regions bind disjoint DOM ids and each
  // self-subscribes to the bus. We install top bar, side controls, then modals
  // for natural top-to-bottom / front-to-back layering.
  initHUD(state, bus);
  initSidePanel(state, bus, controller);
  // Modals returns { showStartModal } (§12.7); HUD/SidePanel returns are unused.
  const modals = initModals(state, bus, controller);

  // Citrus Dock: the adaptive nav shell. MUST run AFTER initSidePanel so the
  // injected restock/ad buttons + ice/fresh/staff notes already live inside their
  // sections and travel along when SheetNav relocates whole section subtrees, and
  // AFTER initHUD/initModals so the speed/shop/mute nodes it relocates already
  // carry their click handlers. We attach the handle as `controller.nav` so the
  // tutorial (which already receives `controller`) can call revealSection(key)
  // to open the right sheet before each anchored step is spotlit.
  const sheetNav = initSheetNav(state, bus, controller);
  controller.nav = sheetNav;

  // Tutorial / FTUE (TUTORIAL_CONTRACT §7). It subscribes read-only to the bus,
  // owns its own spotlight overlay in #tutorial-layer, and never emits gameplay
  // events. Installed after the modals so the first-run welcome card (a centered
  // Spotlight step, NOT a #modal-layer modal) layers above the rest of the UI.
  const tutorial = initTutorial(state, bus, controller);

  // Help button → replay the tour on demand ("pull, not push"). Optional chain
  // so a missing #btn-help (e.g. older markup) is a quiet no-op rather than a
  // throw during init.
  document
    .getElementById('btn-help')
    ?.addEventListener('click', () => tutorial.startTutorial());

  // Surface the start-modal opener (Continue/New Game at boot), the difficulty
  // picker (shown for a new game), and the tutorial launcher (first-run gate in
  // main's startFresh). main guards each with `typeof ui.<fn> === 'function'`.
  return {
    showStartModal: modals.showStartModal,
    showDifficultyModal: modals.showDifficultyModal,
    startTutorial: tutorial.startTutorial,
  };
}
