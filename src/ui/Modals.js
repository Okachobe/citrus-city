// Modals.js — the dialog layer (CONTRACT §8). Builds three modals into
// #modal-layer entirely from DOM at runtime, styled by the shared CSS classes:
//   1. End-of-day REPORT  (shown on Events.DAY_END) -> "NEXT DAY" calls
//      controller.startNewDay().
//   2. SHOP modal (opened by a #btn-shop button we create) — buy UPGRADES via
//      state.buyUpgrade and relocate via state.relocate, gated by
//      state.unlockedLocations, with a "reputation resets to 40" confirm.
//      Relocation is additionally phase-gated to MORNING (mirrors SidePanel):
//      moving mid-OPEN would desync the running day's locked constants and
//      mis-credit the close-time report header + Stadium win counter.
//   3. WIN screen (shown on Events.WIN) with an "endless mode" continue.
//
// This module takes the bus and self-subscribes. It reads balance tables for
// labels/costs/descriptions and the formatters from format.js for display — it
// never recomputes economy numbers itself (BusinessDay owns those).

import {
  UPGRADES,
  UPGRADE_BY_KEY,
  LOCATIONS,
  LOCATION_BY_KEY,
  RELOCATE_REP_FLOOR,
  DIFFICULTY,
  DEFAULT_DIFFICULTY,
} from '../sim/balance.js';
import { Events } from '../sim/EventBus.js';
import { money, pct, temp as fmtTemp, weatherGlyph, dollarsSigned } from './format.js';
// money is also used by the start modal's Continue label (§12.7).

/**
 * initModals(state, bus, controller) — wire up the modal layer.
 *
 * @param {object} state       the single GameState (read for shop pricing/ownership/locations)
 * @param {EventBus} bus       self-subscribed for DAY_END and WIN
 * @param {object} controller  exposes startNewDay() (and open(), unused here)
 */
export function initModals(state, bus, controller) {
  const layer = document.getElementById('modal-layer');
  if (!layer) {
    console.warn('[Modals] #modal-layer not found; modals disabled.');
    // Keep the §12.7 contract shape so callers can always read showStartModal
    // (and the difficulty picker), but the openers are intentionally NOT
    // functions: main.js gates its boot branches on `typeof fn === 'function'`,
    // so returning null here fails that guard and falls through to
    // startFresh() / chooseDifficultyThenStart() (no modal).
    return { showStartModal: null, showDifficultyModal: null };
  }

  // --- tiny DOM helpers -----------------------------------------------------
  // el(tag, className, text) — create + class + textContent in one call.
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  // Append several children at once (skips nulls so callers can short-circuit).
  const add = (parent, ...kids) => {
    for (const k of kids) if (k) parent.appendChild(k);
    return parent;
  };

  // A modal = an overlay backdrop + a centered card. We keep one reusable
  // backdrop per modal kind so opening twice never stacks duplicates.
  // The CARD carries the `.modal` class the CSS styles (centered cream card,
  // 560px width, pop-in, scroll); the win card also gets `.modal--win`.
  function makeModal(kind, extraCardClass) {
    const backdrop = el('div', `modal-backdrop modal-${kind}`);
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.hidden = true;
    const card = el('div', 'modal' + (extraCardClass ? ` ${extraCardClass}` : ''));
    backdrop.appendChild(card);
    layer.appendChild(backdrop);
    return { backdrop, card };
  }

  // The scrim/pointer-capture in ui.css is gated on the LAYER carrying `.open`
  // (`#modal-layer.open` / `.is-open`) — NOT on the backdrop. Toggling `.open`
  // only on the backdrop (the old behaviour) never armed the scrim. So we drive
  // `.open` on the layer here and refcount opens so closing one modal while
  // another is still up keeps the scrim armed. We also keep adding/removing
  // `.open` on the backdrop for any per-modal styling.
  let openCount = 0;

  function showModal(backdrop) {
    if (backdrop.hidden) {
      backdrop.hidden = false;
      backdrop.classList.add('open');
      openCount += 1;
    }
    layer.classList.add('open');
  }
  function hideModal(backdrop) {
    if (!backdrop.hidden) {
      backdrop.classList.remove('open');
      backdrop.hidden = true;
      openCount = Math.max(0, openCount - 1);
    }
    if (openCount === 0) layer.classList.remove('open');
  }

  // =========================================================================
  // 1) END-OF-DAY REPORT
  // =========================================================================
  const report = makeModal('report');

  // A labelled "Label .... value" row used throughout the report ledger.
  // `kind` optionally tints the value (good/bad) via a modifier class.
  // `.value` is the right-hand cell ui.css styles; good/bad map to the CSS
  // colour-coding classes `.is-positive` / `.is-negative`.
  const KIND_CLASS = { good: 'is-positive', bad: 'is-negative' };
  function ledgerRow(label, value, kind) {
    const row = el('div', 'modal-row');
    add(row, el('span', 'modal-row-label', label));
    const v = el('span', 'value' + (kind && KIND_CLASS[kind] ? ` ${KIND_CLASS[kind]}` : ''), value);
    add(row, v);
    return row;
  }

  // Render the full report card from a §7 report payload. Rebuilt each DAY_END
  // (cheap; the card is shown at most once per real day).
  function renderReport(r) {
    const card = report.card;
    card.replaceChildren();

    // Header: "Day N — Location" plus weather glyph/temp and the news line.
    const header = el('div', 'modal-header');
    add(
      header,
      el('h2', 'modal-title', `Day ${r.day} — ${r.location}`),
      el(
        'div',
        'modal-subtitle',
        `${weatherGlyph(r.weather.key)} ${fmtTemp(r.weather.temp)}`,
      ),
    );
    add(card, header);
    if (r.news) add(card, el('p', 'modal-news', r.news));

    // Storm wash-out banner (only when the day was cut short by a storm).
    if (r.washout) {
      add(card, el('div', 'modal-banner modal-banner-danger', 'Storm washed out the afternoon!'));
    }

    // Early-close banner (out of materials before 18:00). A positive "sold out"
    // tint when we actually served customers, else a neutral out-of-stock note.
    // Built on the same .modal-banner base as the wash-out banner above; the
    // positive case adds the existing .is-positive colour class (styled in
    // ui.css) so the sell-out reads as a win, not a warning.
    if (r.closedEarly) {
      const soldOut = r.served > 0;
      add(
        card,
        el(
          'div',
          'modal-banner' + (soldOut ? ' is-positive' : ' modal-note'),
          soldOut ? '🍋 Sold out — closed early!' : 'Closed early — out of materials.',
        ),
      );
    }

    // --- Sales summary ------------------------------------------------------
    const sales = el('section', 'modal-section');
    add(sales, el('h3', 'modal-section-title', 'Sales'));
    add(
      sales,
      ledgerRow('Glasses served', String(r.served)),
      ledgerRow('Glasses made', String(r.glassesMade)),
      ledgerRow('Revenue', money(r.revenue), 'good'),
    );
    add(card, sales);

    // --- Lost customers (reason breakdown) ----------------------------------
    const lost = el('section', 'modal-section');
    add(lost, el('h3', 'modal-section-title', `Walked Away (${r.lostTotal})`));
    add(
      lost,
      ledgerRow('Out of stock', String(r.lost.OUT_OF_STOCK)),
      ledgerRow('Line too long', String(r.lost.LINE_TOO_LONG)),
      ledgerRow('Too pricey', String(r.lost.TOO_PRICEY)),
      ledgerRow('Disliked recipe', String(r.lost.BAD_RECIPE)),
    );
    add(card, lost);

    // --- Costs ledger (expenses shown as negative dollars) ------------------
    const costs = el('section', 'modal-section');
    add(costs, el('h3', 'modal-section-title', 'Costs'));
    add(
      costs,
      ledgerRow('Ingredients (COGS)', dollarsSigned(-r.cogs), 'bad'),
      ledgerRow('Rent', dollarsSigned(-r.rent), 'bad'),
      ledgerRow('Wages', dollarsSigned(-r.wages), 'bad'),
      ledgerRow('Advertising', dollarsSigned(-r.adSpend), 'bad'),
    );
    add(card, costs);

    // --- Spoilage lines (each waste category + total) -----------------------
    const spoil = el('section', 'modal-section');
    add(spoil, el('h3', 'modal-section-title', 'Spoilage & Waste'));
    add(
      spoil,
      ledgerRow('Melted ice', dollarsSigned(-r.spoilage.ice), 'bad'),
      ledgerRow('Spoiled lemons', dollarsSigned(-r.spoilage.lemon), 'bad'),
      ledgerRow('Spoiled sugar', dollarsSigned(-r.spoilage.sugar), 'bad'),
      ledgerRow('Wasted pitcher', dollarsSigned(-r.spoilage.pitcher), 'bad'),
      ledgerRow('Total waste', dollarsSigned(-r.spoilageTotal), 'bad'),
    );
    add(card, spoil);

    // --- Bottom line: today's profit/loss + running net worth ---------------
    const bottom = el('section', 'modal-section modal-section-profit');
    add(
      bottom,
      ledgerRow('Profit', dollarsSigned(r.profit), r.profit >= 0 ? 'good' : 'bad'),
      ledgerRow('Net worth', money(r.netWorth)),
    );
    add(card, bottom);

    // --- Reputation deltas (satisfaction + popularity, with change arrows) --
    const rep = el('section', 'modal-section');
    add(rep, el('h3', 'modal-section-title', 'Reputation'));
    add(
      rep,
      ledgerRow(
        'Satisfaction',
        `${pct(r.satisfaction / 100)}  (${deltaText(r.dSatisfaction)})`,
        deltaKind(r.dSatisfaction),
      ),
      ledgerRow(
        'Popularity',
        `${pct(r.popularity / 100)}  (${deltaText(r.dPopularity)})`,
        deltaKind(r.dPopularity),
      ),
    );
    add(card, rep);

    // --- Forecast accuracy note (how trustworthy the shown forecast was) ----
    if (r.forecastAccuracyNote) {
      add(card, el('p', 'modal-note', r.forecastAccuracyNote));
    }

    // --- Actions: continue to next morning ----------------------------------
    const actions = el('div', 'modal-actions');
    const nextBtn = el('button', 'btn btn-primary', 'NEXT DAY');
    nextBtn.type = 'button';
    nextBtn.addEventListener('click', () => {
      hideModal(report.backdrop);
      controller.startNewDay();
    });
    add(actions, nextBtn);
    add(card, actions);
  }

  // Format a reputation delta as a signed, 1-decimal point change (rep is 0..100
  // so we show absolute points moved, not a percentage).
  function deltaText(d) {
    const v = Math.round(d * 10) / 10;
    return `${v >= 0 ? '+' : ''}${v.toFixed(1)} pts`;
  }
  function deltaKind(d) {
    if (d > 0.05) return 'good';
    if (d < -0.05) return 'bad';
    return null;
  }

  // =========================================================================
  // 2) SHOP (upgrades + relocation)
  // =========================================================================
  const shop = makeModal('shop');

  // Static chrome (title + close + tab containers) is built once; the dynamic
  // lists are re-rendered each open so cash/ownership/unlocks stay current.
  const shopHeader = el('div', 'modal-header');
  add(shopHeader, el('h2', 'modal-title', 'Shop'));
  const shopClose = el('button', 'btn btn-ghost modal-close', '✕');
  shopClose.type = 'button';
  shopClose.title = 'Close';
  shopClose.addEventListener('click', () => hideModal(shop.backdrop));
  add(shopHeader, shopClose);

  const upgradesSection = el('section', 'modal-section');
  add(upgradesSection, el('h3', 'modal-section-title', 'Upgrades'));
  const upgradeList = el('div', 'shop-list');
  add(upgradesSection, upgradeList);

  const locationsSection = el('section', 'modal-section');
  add(locationsSection, el('h3', 'modal-section-title', 'Locations'));
  const locationList = el('div', 'shop-list');
  add(locationsSection, locationList);

  add(shop.card, shopHeader, upgradesSection, locationsSection);

  // Render one upgrade row: label, description, cost, and a buy button whose
  // state reflects ownership and affordability.
  function renderUpgrades() {
    upgradeList.replaceChildren();
    for (const u of UPGRADES) {
      const owned = state.has(u.key);
      const affordable = state.cash >= u.cost;

      const item = el('div', 'shop-item' + (owned ? ' owned' : ''));
      const info = el('div', 'shop-info');
      add(
        info,
        el('div', 'shop-name', u.label),
        el('div', 'shop-desc', u.desc),
      );
      add(item, info);

      const buyBtn = el('button', 'btn btn-buy');
      buyBtn.type = 'button';
      if (owned) {
        buyBtn.textContent = 'Owned';
        buyBtn.disabled = true;
        buyBtn.classList.add('btn-disabled');
      } else {
        buyBtn.textContent = money(u.cost);
        buyBtn.disabled = !affordable;
        if (!affordable) buyBtn.classList.add('btn-disabled');
        buyBtn.addEventListener('click', () => {
          const res = state.buyUpgrade(u.key);
          if (res && res.ok) {
            // Reflect the cash spend on the HUD; INVENTORY unchanged.
            bus.emit(Events.CASH, { cash: state.cash, delta: -u.cost });
            // a successful spend: announce it so audio/etc. can react (§12.7).
            bus.emit(Events.PURCHASE, { kind: 'upgrade' });
          } else {
            // buyUpgrade fails when already owned or short on cash; tell which.
            bus.emit(Events.DENIED, { reason: state.has(u.key) ? 'owned' : 'cash' });
          }
          renderShop(); // re-render to flip to "Owned"/refresh affordability
        });
      }
      add(item, buyBtn);
      add(upgradeList, item);
    }
  }

  // Render one location row. The current location is marked; locked locations
  // show the net-worth requirement; relocating triggers the rep-reset confirm.
  // Moves are phase-gated to MORNING (mirrors SidePanel's setEnabled): relocating
  // mid-OPEN is the one shop mutation that conflicts with open()'s locked per-day
  // constants (W/nDay/priceFactor/already-paid rent) and the close-time reads of
  // state.currentLocation (report header + Stadium win counter). Upgrades stay
  // live — BusinessDay.step re-reads derived() every step, so buying mid-day is fine.
  function renderLocations() {
    locationList.replaceChildren();
    const canMove = state.phase === 'MORNING';
    for (const loc of LOCATIONS) {
      const isCurrent = state.currentLocation === loc.key;
      const unlocked = state.unlockedLocations.has(loc.key);

      const item = el(
        'div',
        'shop-item' +
          (isCurrent ? ' current' : '') +
          (!unlocked ? ' locked' : ''),
      );
      const info = el('div', 'shop-info');
      const meta =
        `Rent ${money(loc.rent)}/day · Traffic ${loc.baseTraffic}` +
        (loc.patienceBonus ? ` · +${loc.patienceBonus} patience` : '');
      add(
        info,
        el('div', 'shop-name', loc.label),
        el('div', 'shop-desc', meta),
      );
      add(item, info);

      const btn = el('button', 'btn btn-buy');
      btn.type = 'button';
      if (isCurrent) {
        btn.textContent = 'Current';
        btn.disabled = true;
        btn.classList.add('btn-disabled');
      } else if (!unlocked) {
        btn.textContent = `Locked · ${money(loc.unlockNetWorth)}`;
        btn.disabled = true;
        btn.classList.add('btn-disabled');
      } else if (!canMove) {
        // Phase gate: only relocate in MORNING. A mid-OPEN move would conflict
        // with the running day's locked constants and mis-credit the close-time
        // report header + Stadium win counter, so render the move disabled.
        btn.textContent = 'Move between days';
        btn.disabled = true;
        btn.classList.add('btn-disabled');
      } else {
        btn.textContent = 'Move here';
        btn.addEventListener('click', () => {
          // Relocating starts the new spot's reputation at the floor (40) —
          // make the player confirm before throwing away word of mouth.
          const ok = window.confirm(
            `Move to ${loc.label}? Your reputation there resets to ${RELOCATE_REP_FLOOR}.`,
          );
          if (!ok) return;
          state.relocate(loc.key);
          const rep = state.rep();
          bus.emit(Events.REPUTATION, {
            satisfaction: rep.satisfaction,
            popularity: rep.popularity,
          });
          // relocation is a committed player action: announce it (§12.7).
          bus.emit(Events.PURCHASE, { kind: 'relocate' });
          // Drive the world's per-location re-theme (StreetScene/Traffic/
          // DayNight/Customers) — main.js owns the bus->world bridge and runs
          // the moving-day transition off this event. `loc.key` is the same
          // LOCATIONS key state.relocate() just committed to.
          bus.emit(Events.LOCATION, { location: loc.key });
          renderShop();
        });
      }
      add(item, btn);
      add(locationList, item);
    }
  }

  function renderShop() {
    renderUpgrades();
    renderLocations();
  }

  // --- Shop open button -----------------------------------------------------
  // Create #btn-shop in the modal layer (per task) unless index.html already
  // provides one (HUD/side-panel may host it); if so, just wire that element.
  let shopBtn = document.getElementById('btn-shop');
  if (!shopBtn) {
    shopBtn = el('button', 'btn btn-shop', 'Shop');
    shopBtn.id = 'btn-shop';
    shopBtn.type = 'button';
    layer.appendChild(shopBtn);
  }
  shopBtn.addEventListener('click', () => {
    renderShop();
    showModal(shop.backdrop);
  });

  // =========================================================================
  // 3) WIN screen
  // =========================================================================
  const win = makeModal('win', 'modal--win');

  function renderWin(payload) {
    const card = win.card;
    card.replaceChildren();
    const header = el('div', 'modal-header');
    add(header, el('h2', 'modal-title', 'Lemonade Mogul!'));
    add(
      card,
      header,
      el(
        'p',
        'modal-news',
        `You hit a net worth of ${money(payload.netWorth)} on day ${payload.day}.`,
      ),
      el(
        'p',
        'modal-note',
        'You have conquered the lemonade business. Keep playing in endless mode to chase a new high score.',
      ),
    );
    const actions = el('div', 'modal-actions');
    const continueBtn = el('button', 'btn btn-primary', 'CONTINUE (Endless)');
    continueBtn.type = 'button';
    continueBtn.addEventListener('click', () => hideModal(win.backdrop));
    add(actions, continueBtn);
    add(card, actions);
  }

  // =========================================================================
  // 4) START modal (save-aware boot — §12.7)
  // =========================================================================
  // Shown by main.js (NOT the bus) when a continuable save exists, offering a
  // Continue/New Game choice. It reuses the SAME makeModal/.modal card +
  // showModal/hideModal refcount as the report/shop/win modals so the
  // `#modal-layer.open` scrim arms and (critically) clears via the shared
  // openCount — no parallel scrim mechanism, so no permanent-scrim bug.
  const start = makeModal('start');

  // showStartModal({ snapshot, onContinue, onNewGame }) — render + show the
  // start choice. `snapshot` is the parsed save (the §12.1 schema). Continue
  // resumes the saved game; New Game wipes it and starts fresh. Both callbacks
  // are invoked by main AFTER we hide the modal (so the scrim is already down).
  function showStartModal({ snapshot, onContinue, onNewGame }) {
    const card = start.card;
    card.replaceChildren();

    // Title.
    const header = el('div', 'modal-header');
    add(header, el('h2', 'modal-title', 'Lemonade Stand Tycoon'));
    add(card, header);

    // The resume day: a REPORT snapshot resumes on the NEXT morning (the closed
    // day is kept, not replayed); a MORNING snapshot resumes that same morning.
    const resumeDay = snapshot.phase === 'REPORT' ? snapshot.day + 1 : snapshot.day;
    add(
      card,
      el(
        'p',
        'modal-news',
        'A saved game is in progress. Pick up where you left off, or start over.',
      ),
    );

    // --- Actions: primary Continue + secondary New Game ---------------------
    const actions = el('div', 'modal-actions');

    const continueBtn = el(
      'button',
      'btn btn-primary',
      `Continue — Day ${resumeDay} · ${money(snapshot.cash)}`,
    );
    continueBtn.type = 'button';
    continueBtn.addEventListener('click', () => {
      hideModal(start.backdrop); // drop the scrim first, then hand off
      onContinue();
    });

    const newBtn = el('button', 'btn btn-ghost', 'New Game');
    newBtn.type = 'button';
    newBtn.addEventListener('click', () => {
      hideModal(start.backdrop);
      onNewGame();
    });

    add(actions, continueBtn, newBtn);
    add(card, actions);

    // Subtle affordance that New Game is destructive.
    add(card, el('p', 'modal-note', 'New Game erases your saved game.'));

    showModal(start.backdrop);
  }

  // =========================================================================
  // 5) DIFFICULTY picker (new-game mode select)
  // =========================================================================
  // Shown by main.js (NOT the bus) when starting a fresh game, letting the
  // player choose easy/normal/hard before the run begins. Like the start modal
  // it reuses the SAME makeModal/.modal card + showModal/hideModal refcount, so
  // the `#modal-layer.open` scrim arms and clears via the shared openCount — no
  // parallel scrim mechanism (the historical permanent-scrim trap).
  const difficulty = makeModal('difficulty');

  // showDifficultyModal({ onPick }) — render + show the mode select. `onPick` is
  // invoked by main with the chosen mode's `.key` AFTER we hide the modal (so
  // the scrim is already down before the game spins up), mirroring how the start
  // modal's Continue/New Game handlers hide first then hand off.
  function showDifficultyModal({ onPick }) {
    const card = difficulty.card;
    card.replaceChildren();

    // Title + intro line.
    const header = el('div', 'modal-header');
    add(header, el('h2', 'modal-title', 'Choose Your Difficulty'));
    add(card, header);
    add(
      card,
      el(
        'p',
        'modal-news',
        'How tough do you want your lemonade empire to be? You can start a New Game any time to change it.',
      ),
    );

    // One selectable row per mode. We mirror the shop's row pattern
    // (.shop-item > .shop-info{.shop-name,.shop-desc} + .btn.btn-buy) so the
    // styling is consistent: mode label + blurb on the left, a Play button on
    // the right. Normal is marked recommended (a `.current` row + label note)
    // but every mode is clickable.
    const list = el('div', 'shop-list');
    for (const mode of Object.values(DIFFICULTY)) {
      const isDefault = mode.key === DEFAULT_DIFFICULTY;

      const item = el('div', 'shop-item' + (isDefault ? ' current' : ''));
      const info = el('div', 'shop-info');
      add(
        info,
        el('div', 'shop-name', mode.label + (isDefault ? ' (Recommended)' : '')),
        el('div', 'shop-desc', mode.blurb),
        // Starting cash is the one concrete, comparable number across modes.
        el('div', 'shop-desc', `Start: ${money(mode.startCash)}`),
      );
      add(item, info);

      const playBtn = el('button', 'btn btn-buy', 'Play');
      playBtn.type = 'button';
      playBtn.addEventListener('click', () => {
        hideModal(difficulty.backdrop); // drop the scrim first, then hand off
        onPick(mode.key);
      });
      add(item, playBtn);
      add(list, item);
    }
    add(card, list);

    showModal(difficulty.backdrop);
  }

  // =========================================================================
  // Subscriptions
  // =========================================================================
  bus.on(Events.DAY_END, ({ report: r }) => {
    renderReport(r);
    showModal(report.backdrop);
  });

  bus.on(Events.WIN, (payload) => {
    renderWin(payload);
    showModal(win.backdrop);
  });

  // Expose the start modal so main can offer Continue/New Game at boot (§12.7),
  // and the difficulty picker so main can prompt for a mode on a fresh game.
  return { showStartModal, showDifficultyModal };
}
