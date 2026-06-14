// HUD.js — the top status bar. Binds the live readouts (cash / day / clock /
// weather / temperature), the satisfaction & popularity meters, the three speed
// buttons, and the milestone ticker. Pure DOM + bus subscriptions: the HUD owns
// no game logic, it only paints what the sim emits and writes back `state.speed`
// when the player taps a speed button.
//
// Per CONTRACT §8 it subscribes to: CASH, TIME, REPUTATION, DAY_START,
// INVENTORY, MILESTONE — and self-binds against the #hud-* DOM ids declared by
// index.html. Display formatting comes exclusively from ui/format.js so number
// styling stays consistent across every widget.

import { Events } from '../sim/EventBus.js';
import { GLASSES_PER_PITCHER } from '../sim/balance.js';
import { money, temp as fmtTemp, clock as fmtClock, weatherGlyph } from './format.js';

// How long a milestone headline lingers in the ticker before it fades out (ms).
const TICKER_VISIBLE_MS = 6000;

/**
 * initHUD(state, bus) — wire the top bar to live state.
 * @param {object} state  the single mutable GameState (read for paint + write speed).
 * @param {EventBus} bus  the pub/sub channel the sim emits on.
 * @returns {{ dispose(): void }} an unsubscribe handle (clears subscriptions + timers).
 */
export function initHUD(state, bus) {
  // ---- DOM handles (resolved once; missing nodes degrade gracefully) -------
  const el = {
    cash:    document.getElementById('hud-cash'),
    day:     document.getElementById('hud-day'),
    clock:   document.getElementById('hud-clock'),
    weather: document.getElementById('hud-weather'),
    temp:    document.getElementById('hud-temp'),
    satFill: document.getElementById('hud-sat-fill'),
    popFill: document.getElementById('hud-pop-fill'),
    pitcher: document.getElementById('hud-pitcher'),
    ticker:  document.getElementById('hud-ticker'),
    speed1:  document.getElementById('speed-1'),
    speed2:  document.getElementById('speed-2'),
    speed4:  document.getElementById('speed-4'),
  };

  // Small helper: only touch a node if it actually exists in the DOM.
  const setText = (node, value) => { if (node) node.textContent = value; };
  const setWidth = (node, pct01) => {
    if (node) node.style.width = `${clampPct(pct01)}%`;
  };

  // ---- speed buttons -------------------------------------------------------
  // Each button writes state.speed and re-renders the .active highlight. The
  // sim reads state.speed live in BusinessDay.step, so no event is required.
  const speedButtons = [
    { node: el.speed1, speed: 1 },
    { node: el.speed2, speed: 2 },
    { node: el.speed4, speed: 4 },
  ];

  const renderSpeed = () => {
    for (const { node, speed } of speedButtons) {
      if (!node) continue;
      node.classList.toggle('active', state.speed === speed);
    }
  };

  const speedClickHandlers = [];
  for (const { node, speed } of speedButtons) {
    if (!node) continue;
    const handler = () => { state.speed = speed; renderSpeed(); };
    node.addEventListener('click', handler);
    speedClickHandlers.push({ node, handler });
  }
  renderSpeed();

  // ---- paint helpers -------------------------------------------------------
  const paintCash = (cash) => setText(el.cash, money(cash));
  const paintDay = (day) => setText(el.day, `Day ${day}`);
  const paintWeather = (w) => {
    if (!w) return;
    setText(el.weather, weatherGlyph(w.key));
    setText(el.temp, fmtTemp(w.temp));
  };
  const paintRep = (satisfaction, popularity) => {
    // Meters are 0..100; format.js works in 0..1, so normalize for the bars.
    setWidth(el.satFill, satisfaction / 100);
    setWidth(el.popFill, popularity / 100);
  };
  const paintClock = (payload) => {
    // TIME already carries a preformatted `clock` string, but fall back to
    // formatting `minutes` ourselves so the HUD never shows a blank clock.
    if (payload && typeof payload.clock === 'string') setText(el.clock, payload.clock);
    else if (payload && typeof payload.minutes === 'number') setText(el.clock, fmtClock(payload.minutes));
  };

  // ---- pitcher gauge -------------------------------------------------------
  // The always-on HUD readout of how many glasses are left in the open pitcher
  // ("Pitcher N/8" + a small fill bar). It's the cheapest visible win for the
  // pitcher-drain feature: unlike the MORNING-only side panel, this is on-screen
  // during OPEN so the player can watch it count 8→0→8 during a rush.
  //
  // Styled INLINE (HUD.js does not own styles/ui.css). The chip reuses the same
  // pill look as the other HUD stats; the bar mirrors the satisfaction/
  // popularity meters with a lemonade-yellow fill. Built once, then paintPitcher
  // only updates the label text + fill width.
  let pitcherCount = null; // <span> for "N/8"
  let pitcherFill = null;  // bar fill whose width tracks N/GLASSES_PER_PITCHER
  if (el.pitcher) {
    el.pitcher.style.cssText =
      'display:inline-flex;align-items:center;gap:8px;font-weight:700;' +
      'white-space:nowrap;padding:4px 12px;border-radius:999px;' +
      'background:rgba(255,225,77,0.18);box-shadow:inset 0 1px 2px rgba(90,62,27,0.18);';

    const label = document.createElement('span');
    label.textContent = 'Pitcher';
    label.style.cssText = 'font-size:0.66em;letter-spacing:0.04em;text-transform:uppercase;color:#8A6A3E;';

    pitcherCount = document.createElement('span');
    pitcherCount.style.cssText = 'min-width:2.4em;text-align:right;';

    const track = document.createElement('span');
    track.style.cssText =
      'position:relative;display:block;flex:none;width:54px;height:10px;' +
      'border-radius:10px;background:rgba(90,62,27,0.16);' +
      'box-shadow:inset 0 1px 2px rgba(90,62,27,0.22);overflow:hidden;';

    pitcherFill = document.createElement('span');
    pitcherFill.style.cssText =
      'position:absolute;inset:0 auto 0 0;width:100%;height:100%;' +
      'border-radius:10px;background:linear-gradient(180deg,#FFE98A,#FFD23F);' +
      'transition:width 0.25s ease;';
    track.appendChild(pitcherFill);

    el.pitcher.append(label, pitcherCount, track);
  }

  const paintPitcher = (pitcher) => {
    if (!pitcherCount || !pitcher) return;
    // Defensive: pitcher.glassesLeft is the sim's authoritative count; clamp the
    // display to [0, GLASSES_PER_PITCHER] so a stray value can't overflow the bar.
    const max = GLASSES_PER_PITCHER;
    let left = typeof pitcher.glassesLeft === 'number' ? pitcher.glassesLeft : 0;
    if (left < 0) left = 0;
    else if (left > max) left = max;
    pitcherCount.textContent = `${left}/${max}`;
    if (pitcherFill) pitcherFill.style.width = `${clampPct(left / max)}%`;
  };

  // ---- milestone ticker ----------------------------------------------------
  let tickerTimer = 0;
  const showTicker = (text) => {
    if (!el.ticker) return;
    el.ticker.textContent = text;
    el.ticker.classList.add('active');
    if (tickerTimer) clearTimeout(tickerTimer);
    tickerTimer = setTimeout(() => {
      el.ticker.classList.remove('active');
      el.ticker.textContent = '';
      tickerTimer = 0;
    }, TICKER_VISIBLE_MS);
  };

  // ---- initial paint from current state ------------------------------------
  // init() may fire DAY_START/CASH/etc. after this, but painting now means the
  // bar is never blank for a frame and works even if a subscription is missed.
  paintCash(state.cash);
  paintDay(state.day);
  paintWeather(state.weather);
  const rep0 = state.rep ? state.rep() : null;
  if (rep0) paintRep(rep0.satisfaction, rep0.popularity);
  setText(el.clock, fmtClock(0));
  paintPitcher(state.pitcher);

  // ---- bus subscriptions ---------------------------------------------------
  const unsubs = [
    bus.on(Events.CASH, (p) => paintCash(p.cash)),

    bus.on(Events.TIME, (p) => paintClock(p)),

    bus.on(Events.REPUTATION, (p) => paintRep(p.satisfaction, p.popularity)),

    bus.on(Events.DAY_START, (p) => {
      paintDay(p.day);
      paintWeather(p.weather);
      // A fresh morning sits at 09:00 (0 minutes elapsed) until OPEN ticks TIME.
      setText(el.clock, fmtClock(0));
      // DAY_START carries the live satisfaction/popularity for the active
      // location via state.rep(); repaint the meters so they reflect any
      // overnight reputation change before the next REPUTATION event.
      const rep = state.rep ? state.rep() : null;
      if (rep) paintRep(rep.satisfaction, rep.popularity);
    }),

    // Mirror the live cash so the bar can't drift on a sale, and repaint the
    // pitcher gauge so it counts down 8→0 as glasses sell and jumps back up on
    // each brew refill (INVENTORY fires after every serve and on init).
    bus.on(Events.INVENTORY, (p) => {
      paintCash(state.cash);
      if (p) paintPitcher(p.pitcher);
    }),

    bus.on(Events.MILESTONE, (p) => showTicker(p.text)),
  ];

  // ---- teardown ------------------------------------------------------------
  return {
    dispose() {
      for (const off of unsubs) off();
      for (const { node, handler } of speedClickHandlers) node.removeEventListener('click', handler);
      if (tickerTimer) { clearTimeout(tickerTimer); tickerTimer = 0; }
    },
  };
}

// Clamp a 0..1 fraction to a 0..100 percentage for CSS width.
function clampPct(x01) {
  const pct = x01 * 100;
  if (pct < 0) return 0;
  if (pct > 100) return 100;
  return pct;
}
