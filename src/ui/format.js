// format.js — tiny pure display formatters for the DOM UI (HUD, side panel,
// modals). Display-only: these never mutate state and never touch the sim.
// All numeric conventions (the 09:00 open hour, the weather glyph table) are
// imported from balance.js so the UI stays in lock-step with the simulation.

import { OPEN_HOUR, WEATHER_BY_KEY } from '../sim/balance.js';

// money(1.234) -> "$1.23". Always two decimals; negatives render as "-$1.23".
export function money(n) {
  const v = Number(n) || 0;
  const sign = v < 0 ? '-' : '';
  return `${sign}$${Math.abs(v).toFixed(2)}`;
}

// dollarsSigned(1.2) -> "+$1.20", dollarsSigned(-3) -> "-$3.00", 0 -> "$0.00".
// Used for cash deltas / profit lines where the sign carries meaning.
export function dollarsSigned(n) {
  const v = Number(n) || 0;
  if (v > 0) return `+$${v.toFixed(2)}`;
  if (v < 0) return `-$${Math.abs(v).toFixed(2)}`;
  return '$0.00';
}

// pct(0.57) -> "57%". Input is a 0..1 fraction; rounded to a whole percent.
export function pct(x01) {
  return `${Math.round((Number(x01) || 0) * 100)}%`;
}

// temp(26) -> "79°F". The sim stores temperature in CELSIUS; the UI shows it in
// FAHRENHEIT for display only (player preference). Conversion lives here so every
// widget that calls temp() (HUD, forecast, report) is consistent and the sim math
// never has to change. Rounded to a whole degree.
export function temp(c) {
  const f = (Number(c) || 0) * 9 / 5 + 32;
  return `${Math.round(f)}°F`;
}

// clock(75) -> "10:15". Maps elapsed in-game minutes onto the wall clock,
// starting at OPEN_HOUR:00 (09:00). Hours wrap mod 24 for safety; minutes are
// zero-padded to two digits.
export function clock(minutes) {
  const total = OPEN_HOUR * 60 + Math.floor(Number(minutes) || 0);
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// weatherGlyph('SUNNY_HOT') -> '☀️'. Looks up the canonical emoji from the
// WEATHER table in balance.js; unknown keys fall back to a neutral glyph.
export function weatherGlyph(key) {
  return WEATHER_BY_KEY[key]?.glyph ?? '❓';
}
