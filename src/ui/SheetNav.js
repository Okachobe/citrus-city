// SheetNav.js — the "Citrus Dock" adaptive navigation shell.
//
// Replaces the old tall right-hand control column with a modern, touch-first
// layout WITHOUT renaming a single bound id/class: it RELOCATES the existing
// static section nodes (built by index.html + painted by SidePanel.js) into new
// containers via appendChild, so every getElementById / querySelector binding
// (and every tutorial spotlight anchor) keeps resolving exactly as before.
//
// Layout (one model, two skins driven by matchMedia):
//   • Phone / tablet (<980px): a floating bottom DOCK of pill buttons raises ONE
//     focused bottom SHEET at a time over the still-interactive 3D diorama, with
//     a permanently-visible FOOTER (capacity + Open) and a top-right FLOAT
//     cluster (speed / shop / mute / help). The scrim exists ONLY while a sheet
//     is open, so OrbitControls keeps the canvas the rest of the time.
//   • Desktop (>=980px): the same dock + sheet + footer stack into a slim right
//     RAIL (tabs on top, the one open section below, footer pinned at the
//     bottom) that can be collapsed to an icon strip to hand the frame to the
//     diorama.
//
// Phase is read from `state.phase` (never a bus event — Events.PHASE is unused):
// syncPhase() runs on DAY_START / OPEN / DAY_END and locks the dock + swaps the
// footer to a live read during the running day.
//
// The load-bearing contract for the first-run tutorial is revealSection(key):
// Tutorial.js calls it SYNCHRONOUSLY before Spotlight measures, and it mounts
// the requested section with NO transition (the .cc-instant path) so the target
// has its final bounding rect in the same frame — defusing Spotlight's smooth
// scroll + single deferred re-measure. The two no-Next steps (Stock buys, Open)
// anchor to always-mounted targets, so neither can hang.

import { Events } from '../sim/EventBus.js';
import { money, clock as fmtClock } from './format.js';

// The five static SidePanel sections, by key → wrapper selector.
const SECTION_SEL = {
  forecast: '.panel-forecast',
  recipe: '.panel-recipe',
  price: '.panel-price',
  stock: '.panel-restock',
  ops: '.panel-ops',
};

// Dock PAGES — each pill opens one page, which mounts one or more sections
// together. Recipe + Price + Stock fold into a single "Setup" page; Marketing &
// Staff is its own. Forecast is intentionally omitted (today's weather/temp live
// in the slim HUD), so its section simply never mounts. Order here = dock order.
const PAGE_DEFS = [
  { key: 'setup', label: 'Setup', icon: '🥤', sections: ['recipe', 'price', 'stock'] },
  { key: 'marketing', label: 'Marketing', icon: '📣', sections: ['ops'] },
];

// section key → the page that owns it (for the tutorial's revealSection bridge).
const PAGE_FOR_SECTION = {};
for (const p of PAGE_DEFS) for (const s of p.sections) PAGE_FOR_SECTION[s] = p.key;

const DESKTOP_MQ = '(min-width: 980px)';
const LS_KEY = 'cc.dock.v1';        // persisted UI prefs (last desktop section + collapsed)
const SWIPE_DISMISS_PX = 90;        // drag the grabber down past this → close

// small DOM helper
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; }
  catch (_) { return {}; }
}
function savePrefs(p) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(p)); } catch (_) {}
}

/**
 * initSheetNav(state, bus, controller) — build the dock/sheet/footer shell and
 * relocate the existing controls into it. Runs AFTER initSidePanel so the
 * injected restock/ad buttons and ice/fresh/staff notes already live inside
 * their sections and travel along with the relocation.
 *
 * @returns the nav handle (also attached as controller.nav for the tutorial):
 *   { revealSection, open, close, toggle, setSummary, syncPhase, isDesktop }
 */
export function initSheetNav(state, bus, controller) {
  const uiRoot = document.getElementById('ui-root');
  if (!uiRoot) {
    // Degrade to no-ops so the tutorial bridge + callers never throw.
    const noop = () => {};
    return { revealSection: noop, open: noop, close: noop, toggle: noop, setSummary: noop, syncPhase: noop, isDesktop: () => false };
  }

  const prefs = loadPrefs();
  const sidePanel = document.getElementById('side-panel');

  // ---- 1. collect the section nodes we will relocate ----------------------
  const sections = new Map(); // section key -> the .panel-section node
  for (const key of Object.keys(SECTION_SEL)) {
    const node = document.querySelector(SECTION_SEL[key]);
    if (node) sections.set(key, node);
  }
  const panelOpen = (sidePanel && sidePanel.querySelector('.panel-open'))
    || document.querySelector('.panel-open');

  // ---- 2. build the shell -------------------------------------------------
  const scrim = el('div', 'cc-scrim');
  scrim.id = 'sheet-scrim';
  scrim.hidden = true;

  const rail = el('div', 'cc-rail');
  rail.id = 'control-rail';

  const dock = el('nav', 'cc-dock');
  dock.id = 'cmd-dock';
  dock.setAttribute('aria-label', 'Stand controls');

  const host = el('div', 'cc-sheet-host');
  host.id = 'sheet-host';
  const sheet = el('section', 'cc-sheet');
  sheet.id = 'sheet';
  sheet.setAttribute('role', 'group');
  const grabber = el('div', 'cc-grabber');
  grabber.id = 'sheet-grabber';
  grabber.setAttribute('aria-hidden', 'true');
  const sheetHead = el('div', 'cc-sheet-head');
  const sheetTitle = el('span', 'cc-sheet-title');
  const sheetBody = el('div', 'cc-sheet-body');
  sheetBody.id = 'sheet-body';
  sheetHead.append(sheetTitle);
  sheet.append(grabber, sheetHead, sheetBody);
  host.appendChild(sheet);

  const footer = el('div', 'cc-footer');
  footer.id = 'cmd-footer';

  // desktop rail collapse caret (hidden on phone via CSS)
  const collapseBtn = el('button', 'cc-collapse');
  collapseBtn.type = 'button';
  collapseBtn.setAttribute('aria-label', 'Collapse controls');
  collapseBtn.innerHTML = '&#171;'; // «

  rail.append(collapseBtn, dock, host, footer);

  // Floating control cluster. On phones it collapses behind a single ☰ toggle
  // (a dropdown of speed/shop/mute/help) so it stops hogging the top of a small
  // screen; on desktop the ☰ is hidden and the controls show inline.
  const floatCtl = el('div', 'cc-floatctl');
  floatCtl.id = 'float-controls';
  const floatToggle = el('button', 'cc-float-toggle');
  floatToggle.id = 'float-toggle';
  floatToggle.type = 'button';
  floatToggle.setAttribute('aria-label', 'Controls menu');
  floatToggle.setAttribute('aria-expanded', 'false');
  floatToggle.innerHTML = '&#9776;'; // ☰
  const floatMenu = el('div', 'cc-float-menu');
  floatMenu.id = 'float-menu';
  floatCtl.append(floatToggle, floatMenu);

  // ---- 3. dock pills (one per PAGE) ---------------------------------------
  const pills = new Map(); // page key -> { pill, sum }
  const pages = PAGE_DEFS.filter((p) => p.sections.some((s) => sections.has(s)));
  for (const def of pages) {
    const pill = el('button', 'cc-pill');
    pill.type = 'button';
    pill.dataset.page = def.key;
    pill.setAttribute('aria-expanded', 'false');
    pill.append(
      el('span', 'cc-pill-ic', def.icon),
      el('span', 'cc-pill-label', def.label),
      el('span', 'cc-pill-sum'),
    );
    const sum = pill.querySelector('.cc-pill-sum');
    pill.addEventListener('click', () => toggle(def.key));
    dock.appendChild(pill);
    pills.set(def.key, { pill, sum });
  }

  // ---- 4. mount the shell + relocate existing controls --------------------
  // Append scrim first (lowest), then the rail, then the float cluster.
  uiRoot.append(scrim, rail, floatCtl);

  // The satisfaction/popularity meters move out of the slim top strip into the
  // footer's always-visible status area (HUD.js keeps painting their fills by id).
  const meters = document.querySelector('#hud .hud-meters');
  if (meters) footer.appendChild(meters);

  // Footer gets the always-visible .panel-open (capacity + open-hint + Open btn).
  if (panelOpen) footer.appendChild(panelOpen);
  // A live read shown only during the running day (clock + cash + pitcher gauge).
  const live = el('div', 'cc-live');
  live.id = 'footer-live';
  const liveText = el('span', 'cc-live-text');
  live.appendChild(liveText);
  footer.appendChild(live);

  // Relocate the HUD control cluster → into the float menu (handlers/refs survive).
  const speedGroup = document.querySelector('.speed-buttons');
  const btnShop = document.getElementById('btn-shop');
  const btnMute = document.getElementById('btn-mute');
  const btnHelp = document.getElementById('btn-help');
  if (speedGroup) floatMenu.appendChild(speedGroup);
  if (btnShop) floatMenu.appendChild(btnShop);
  if (btnMute) floatMenu.appendChild(btnMute);
  if (btnHelp) floatMenu.appendChild(btnHelp);
  // Drop the now-empty .hud-controls wrapper if it's left behind.
  const hudControls = document.querySelector('#hud .hud-controls');
  if (hudControls && hudControls.children.length === 0) hudControls.remove();

  // ☰ toggles the float menu on phones. Selecting any control (or tapping
  // outside / opening a sheet) closes it so it never lingers over the scene.
  const closeFloatMenu = () => {
    floatCtl.classList.remove('cc-float-open');
    floatToggle.setAttribute('aria-expanded', 'false');
  };
  floatToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !floatCtl.classList.contains('cc-float-open');
    floatCtl.classList.toggle('cc-float-open', open);
    floatToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  // tapping a control inside the menu dismisses it (after the control's own click)
  floatMenu.addEventListener('click', (e) => {
    if (e.target.closest('button')) closeFloatMenu();
  });
  // tap anywhere outside the cluster closes it
  document.addEventListener('click', (e) => {
    if (!floatCtl.contains(e.target)) closeFloatMenu();
  });

  // Pitcher gauge → footer live area (HUD.js keeps painting it via its node ref).
  const pitcher = document.getElementById('hud-pitcher');
  if (pitcher) live.insertBefore(pitcher, liveText);

  // Milestone ticker → a floating top-centre toast (HUD.js paints by node ref).
  const ticker = document.getElementById('hud-ticker');
  if (ticker) {
    ticker.classList.add('cc-ticker');
    uiRoot.appendChild(ticker);
  }

  // Hide the now-empty old side-panel husk.
  if (sidePanel) sidePanel.classList.add('cc-retired');

  // ---- 5. open / close / mount state --------------------------------------
  let activePage = null;           // currently mounted page key (or null)

  // Unmounted sections rest in this hidden holder (the retired side-panel's
  // scroll wrapper, display:none) — still in the document so getElementById /
  // querySelector resolve them (load-bearing for the tutorial + SidePanel), and
  // SidePanel paints them via cached node refs regardless of where they sit.
  const holder = (sidePanel && sidePanel.querySelector('.panel-scroll')) || sidePanel || uiRoot;
  const pageDef = (key) => PAGE_DEFS.find((p) => p.key === key);

  // Mount a PAGE: park every section currently in the sheet body back to the
  // holder, then append this page's section(s) in order. Moving whole subtrees
  // keeps every binding + injected note intact.
  function mount(key) {
    const def = pageDef(key);
    if (!def) return;
    // park anything mounted that isn't part of this page
    for (const [, node] of sections) {
      if (node.parentElement === sheetBody) holder.appendChild(node);
    }
    for (const secKey of def.sections) {
      const node = sections.get(secKey);
      if (node) sheetBody.appendChild(node);
    }
    sheetTitle.textContent = def.label;
  }

  function paintActivePill() {
    for (const [key, { pill }] of pills) {
      const on = key === activePage;
      pill.classList.toggle('is-active', on);
      pill.setAttribute('aria-expanded', on ? 'true' : 'false');
    }
  }

  // Core open. `instant` skips the slide transition (the tutorial reveal path)
  // and suppresses the scrim (the tutorial owns its own dim).
  function open(key, { instant = false, scrim: withScrim = true } = {}) {
    if (!pages.some((p) => p.key === key)) return;
    mount(key);
    activePage = key;
    paintActivePill();

    if (instant) host.classList.add('cc-instant');
    host.classList.add('is-open');
    document.body.classList.add('cc-sheet-open');
    if (withScrim && !isDesktop()) {
      scrim.hidden = false;
      // next frame so the fade-in transition runs
      requestAnimationFrame(() => scrim.classList.add('is-on'));
    }
    if (instant) {
      // Force layout so the final rect is available THIS frame, then re-enable
      // transitions for subsequent user-driven moves.
      void sheet.getBoundingClientRect();
      requestAnimationFrame(() => host.classList.remove('cc-instant'));
    }
    updateMetrics();
  }

  function close({ instant = false } = {}) {
    if (instant) host.classList.add('cc-instant');
    host.classList.remove('is-open');
    document.body.classList.remove('cc-sheet-open');
    scrim.classList.remove('is-on');
    // hide the scrim after the fade unless reduced-motion/instant
    if (instant) {
      scrim.hidden = true;
      requestAnimationFrame(() => host.classList.remove('cc-instant'));
    } else {
      window.setTimeout(() => { if (!host.classList.contains('is-open')) scrim.hidden = true; }, 220);
    }
    activePage = null;
    paintActivePill();
  }

  function toggle(key) {
    if (isDesktop()) {
      // On desktop the rail always shows one page; tapping the active tab again
      // is a no-op (collapsing it would leave the rail empty).
      if (activePage === key) return;
      open(key);
      prefs.page = key; savePrefs(prefs);
      return;
    }
    if (activePage === key && host.classList.contains('is-open')) close();
    else open(key);
  }

  // revealSection(sectionKey|null) — the SYNCHRONOUS tutorial bridge. A real
  // section key opens the PAGE that owns it with NO animation (final rect this
  // frame). null closes the sheet (the footer's capacity/Open are always visible
  // regardless). The spotlight then scrolls the specific control into view.
  function revealSection(sectionKey) {
    try {
      const pageKey = sectionKey && PAGE_FOR_SECTION[sectionKey];
      if (pageKey && pages.some((p) => p.key === pageKey)) {
        open(pageKey, { instant: true, scrim: false });
      } else if (!isDesktop()) {
        close({ instant: true });
      }
    } catch (_) { /* never throw into the tutorial */ }
  }

  // ---- 6. responsive mode --------------------------------------------------
  const mq = window.matchMedia ? window.matchMedia(DESKTOP_MQ) : { matches: false, addEventListener: () => {} };
  function isDesktop() { return !!mq.matches; }

  function applyMode() {
    const desktop = isDesktop();
    document.body.classList.toggle('cc-desktop', desktop);
    document.body.classList.toggle('cc-mobile', !desktop);
    if (desktop) {
      // The rail always shows one page; restore last choice (default Setup).
      const has = (k) => pages.some((p) => p.key === k);
      const want = (prefs.page && has(prefs.page)) ? prefs.page : (pages[0] && pages[0].key);
      // Only auto-open in MORNING-ish states; if the day is running we keep the
      // diorama clear (syncPhase decides). open() is cheap + idempotent.
      if (want && (state.phase === 'MORNING' || state.phase == null)) {
        open(want, { instant: true, scrim: false });
      }
      document.body.classList.toggle('cc-rail-collapsed', !!prefs.collapsed);
    } else {
      // Phone: start closed so the diorama is the hero.
      document.body.classList.remove('cc-rail-collapsed');
      close({ instant: true });
    }
    updateMetrics();
  }

  // ---- 7. metrics: publish dock/footer heights so the sheet positions cleanly
  // above them on phones (content-driven heights → CSS vars via measurement).
  const hudEl = document.getElementById('hud');
  function updateMetrics() {
    try {
      uiRoot.style.setProperty('--cc-dock-h', `${dock.offsetHeight || 0}px`);
      uiRoot.style.setProperty('--cc-footer-h', `${footer.offsetHeight || 0}px`);
      // The lowest edge of the top controls (HUD strip + the ☰ toggle), so the
      // phone sheet can start safely BELOW them with a gap (the float MENU is
      // absolutely positioned, so opening it doesn't push this down).
      const hudB = hudEl ? hudEl.getBoundingClientRect().bottom : 0;
      const togB = floatToggle ? floatToggle.getBoundingClientRect().bottom : 0;
      uiRoot.style.setProperty('--cc-top-h', `${Math.round(Math.max(hudB, togB)) + 10}px`);
    } catch (_) {}
  }
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => updateMetrics());
    ro.observe(dock); ro.observe(footer);
    if (hudEl) ro.observe(hudEl);
  }
  window.addEventListener('resize', updateMetrics);

  // ---- 8. dismiss affordances (scrim tap, Esc, swipe-down) ----------------
  scrim.addEventListener('click', () => close());
  collapseBtn.addEventListener('click', () => {
    prefs.collapsed = !prefs.collapsed;
    savePrefs(prefs);
    document.body.classList.toggle('cc-rail-collapsed', !!prefs.collapsed);
    collapseBtn.innerHTML = prefs.collapsed ? '&#187;' : '&#171;'; // » / «
    updateMetrics();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && host.classList.contains('is-open') && !isDesktop()) close();
  });

  // Swipe-to-dismiss on the grabber/header (phone only). Pointer-based; the
  // grabber owns touch-action:none so the gesture never fights page scroll.
  let dragStartY = 0, dragging = false, dragEl = null, dragPid = null;
  function onDragStart(e) {
    if (isDesktop()) return;
    dragging = true;
    dragStartY = e.clientY ?? 0;
    sheet.style.transform = '';                // clear any leftover from a prior drag
    host.classList.add('cc-instant');          // follow the finger 1:1
    dragEl = e.currentTarget || e.target;
    dragPid = e.pointerId;
    try { dragEl.setPointerCapture?.(dragPid); } catch (_) {}
  }
  function onDragMove(e) {
    if (!dragging) return;
    const dy = Math.max(0, (e.clientY ?? 0) - dragStartY); // down only
    sheet.style.transform = `translateY(${dy}px)`;
  }
  function onDragEnd(e) {
    // Always release the captured pointer first — even if `dragging` desynced
    // (e.g. a pointercancel after the drag aborted) — so later taps on the dock /
    // canvas / float controls are never misrouted to the grabber.
    try { dragEl?.releasePointerCapture?.(dragPid); } catch (_) {}
    dragEl = null; dragPid = null;
    if (!dragging) return;
    dragging = false;
    const dy = Math.max(0, (e.clientY ?? 0) - dragStartY);
    sheet.style.transform = '';
    host.classList.remove('cc-instant');
    if (dy > SWIPE_DISMISS_PX) close();
  }
  for (const node of [grabber, sheetHead]) {
    node.addEventListener('pointerdown', onDragStart);
  }
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', onDragEnd);

  // ---- 9. live summaries on the pills -------------------------------------
  function txt(id, fallback) {
    const n = document.getElementById(id);
    const v = n && typeof n.textContent === 'string' ? n.textContent.trim() : '';
    return v || fallback || '';
  }
  function setSummary(key, text, danger = false) {
    const p = pills.get(key);
    if (!p) return;
    p.sum.textContent = text || '';
    p.sum.classList.toggle('is-danger', !!danger);
  }
  function refreshSummaries() {
    // Setup pill (recipe+price+stock): low stock is the most actionable signal, so
    // surface "N out" in red when an ingredient is empty; otherwise the recipe score.
    let setupText = '', setupDanger = false;
    try {
      const inv = state.inv || {};
      const out = ['lemons', 'sugar', 'ice', 'cups'].filter((k) => (Number(inv[k]) || 0) < 1).length;
      if (out > 0) { setupText = `${out} out`; setupDanger = true; }
      else setupText = txt('recipe-score', '');
    } catch (_) {}
    setSummary('setup', setupText, setupDanger);

    // Marketing pill: how many of (ad tier / cashier / clown) are active.
    try {
      let n = 0;
      if (state.adTier && state.adTier !== 'none') n++;
      if (state.staff && state.staff.cashier) n++;
      if (state.staff && state.staff.clown) n++;
      setSummary('marketing', n > 0 ? `${n} on` : '');
    } catch (_) {}
  }

  // ---- 10. phase sync (read from state.phase, not a bus event) -------------
  function syncPhase() {
    const phase = state.phase;
    const open_ = phase === 'OPEN';
    const locked = phase !== 'MORNING';
    dock.classList.toggle('cc-locked', locked);
    footer.classList.toggle('phase-open', open_);
    footer.classList.toggle('phase-morning', !open_);
    document.body.classList.toggle('cc-running', open_);
    // During the running day clear any open sheet so the diorama is the hero
    // (desktop keeps its rail section visible — there's room).
    if (open_ && !isDesktop()) close({ instant: true });
    if (open_) paintLive();
  }

  // Last clock string seen on the TIME bus (HUD reads the same payload). Kept so
  // the OPEN-phase footer read can repaint on CASH without a fresh TIME tick.
  let lastClock = '';
  function paintLive() {
    try {
      liveText.textContent = `${lastClock ? lastClock + ' · ' : ''}${money(state.cash)}`;
    } catch (_) { /* the read falls back to blank */ }
  }

  // ---- 11. bus subscriptions ----------------------------------------------
  bus.on(Events.DAY_START, () => { refreshSummaries(); syncPhase(); if (isDesktop()) applyMode(); });
  bus.on(Events.OPEN, () => { syncPhase(); });
  bus.on(Events.DAY_END, () => { syncPhase(); });
  bus.on(Events.RECIPE, () => refreshSummaries());
  bus.on(Events.PRICE, () => refreshSummaries());
  bus.on(Events.INVENTORY, () => refreshSummaries());
  bus.on(Events.CASH, () => { refreshSummaries(); if (state.phase === 'OPEN') paintLive(); });
  bus.on(Events.TIME, (p) => {
    if (p && typeof p.clock === 'string') lastClock = p.clock;
    else if (p && typeof p.minutes === 'number') lastClock = fmtClock(p.minutes);
    if (state.phase === 'OPEN') paintLive();
  });

  // ---- 12. boot ------------------------------------------------------------
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', applyMode);
  collapseBtn.innerHTML = prefs.collapsed ? '&#187;' : '&#171;';
  refreshSummaries();
  applyMode();
  syncPhase();

  return { revealSection, open, close, toggle, setSummary, syncPhase, isDesktop };
}
