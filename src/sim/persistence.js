// persistence.js — PURE save/continue model (CONTRACT §12.1).
//
// This module knows how to (a) flatten a GameState into a JSON-safe snapshot of
// ONLY the player's persistent progress, and (b) pour such a snapshot back into a
// freshly-constructed GameState. The actual localStorage I/O lives in main.js;
// this file is deliberately headless so the round-trip can be unit-tested in
// Node (serialize -> JSON -> parse -> applySave).
//
// HARD RULES (same as the rest of src/sim/*):
//   * No `window` / `localStorage` / `Date` / `Math.random` — main.js owns the
//     storage side; the rng is reseeded fresh on load, never persisted.
//   * Import ONLY from balance.js, and only the two key-validation tables we use
//     to defensively drop unknown upgrade/location keys on load.
//
// What we persist vs. drop (see §12.1):
//   PERSIST  — calendar/cash/storefront knobs, full inventory (cups roll over and
//              lemon/sugar batches age by dayBought, so stock is genuine progress),
//              progression Sets, per-location reputation, and the rolled weather/
//              forecast/news so the restored morning paints identically.
//   DROP     — `rng` (reseeded; only affects weather >=3 days out, invisible to the
//              player because the restored forecastTrue already supplies the next
//              two days), `today` accumulators, `timeOfDay`, and `speed`.

import { UPGRADE_BY_KEY, LOCATION_BY_KEY, WEATHER_BY_KEY, AD_BY_KEY, resolveDifficulty } from './balance.js';

// SAVE_VERSION — bump whenever the snapshot SHAPE changes. applySave refuses any
// snapshot whose `v` does not match exactly, so an old/foreign save is ignored
// rather than misread. v3 adds `difficulty`.
export const SAVE_VERSION = 3;

// SAVE_KEY — the single localStorage key (main.js reads/writes it). Centralised
// here so the conductor and any test agree on one string.
export const SAVE_KEY = 'lst.save';

// --- tiny local helpers (no shared util module in the sim) ------------------

// Deep-copy a {key,temp} weather/forecast cell into a fresh object (or null/
// undefined through untouched). Keeps applySave/serializeState from aliasing the
// shared state or the parsed snapshot.
const copyWeatherCell = (c) => (c && typeof c === 'object' ? { key: c.key, temp: c.temp } : c);

// Deep-copy an array of FIFO batches ([{qty,dayBought}]) into brand-new objects.
// Non-arrays collapse to an empty array so a corrupt field never crashes a load.
const copyBatches = (arr) =>
  Array.isArray(arr) ? arr.map((b) => ({ qty: b.qty, dayBought: b.dayBought })) : [];

// True iff `n` is an actual finite number (rejects NaN, strings, null, etc.).
// Used by applySave's required-field validation.
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

// serializeState(state) -> snapshot
//
// Return a JSON-safe plain object containing EXACTLY the §12.1 schema. Every
// nested object/array is deep-copied (never aliasing `state`), Sets are converted
// to arrays, and the function never throws — it only ever reads off `state`.
export function serializeState(state) {
  return {
    v: SAVE_VERSION,
    phase: state.phase, // 'MORNING' | 'REPORT' at the two day-commit points

    // Calendar + storefront knobs.
    difficulty: state.difficulty,
    day: state.day,
    cash: state.cash,
    price: state.price,
    recipe: { lemons: state.recipe.lemons, sugar: state.recipe.sugar, ice: state.recipe.ice },
    adTier: state.adTier,
    staff: { cashier: state.staff.cashier, clown: state.staff.clown },

    // Inventory carries across days (cups roll over; ingredients age by dayBought).
    inv: {
      lemons: state.inv.lemons,
      sugar: state.inv.sugar,
      ice: state.inv.ice,
      cups: state.inv.cups,
    },
    lemonBatches: copyBatches(state.lemonBatches),
    sugarBatches: copyBatches(state.sugarBatches),
    pitcher: { glassesLeft: state.pitcher.glassesLeft },

    // Progression / unlocks (Sets -> arrays).
    upgrades: [...state.upgrades],
    currentLocation: state.currentLocation,
    unlockedLocations: [...state.unlockedLocations],

    // Per-location reputation: deep-copy each {satisfaction,popularity} cell.
    locationRep: Object.fromEntries(
      Object.entries(state.locationRep).map(([key, rep]) => [
        key,
        { satisfaction: rep.satisfaction, popularity: rep.popularity },
      ]),
    ),

    // Today's rolled weather + the 2-day look-ahead + display forecast + news.
    weather: copyWeatherCell(state.weather),
    forecastTrue: Array.isArray(state.forecastTrue) ? state.forecastTrue.map(copyWeatherCell) : [],
    forecastShown: Array.isArray(state.forecastShown)
      ? state.forecastShown.map(copyWeatherCell)
      : [],
    news: state.news ? { ...state.news } : null, // news is a plain copy of a NEWS entry

    // Win-condition bookkeeping (milestonesHit Set<number> -> array).
    stadiumProfitableDays: state.stadiumProfitableDays,
    milestonesHit: [...state.milestonesHit],
    won: state.won,
  };
}

// applySave(state, snapshot) -> boolean
//
// Pour `snapshot` into a freshly-constructed GameState. Returns FALSE and mutates
// NOTHING if the snapshot is falsy, the version does not match, or any required
// field is missing/wrong-typed (we validate BEFORE writing anything, so a reject
// leaves the fresh state pristine). On success every persistent field is restored
// — with defensive filtering of unknown upgrade/location keys and a currentLocation
// fallback — and the day lifecycle fields (today/timeOfDay/speed/phase) are reset
// to a clean MORNING/REPORT entry point. Returns TRUE.
export function applySave(state, snapshot) {
  const s = snapshot;

  // --- guard clauses: validate everything up front, mutate nothing on failure.
  if (!s) return false;
  if (s.v !== SAVE_VERSION) return false;
  if (s.phase !== 'MORNING' && s.phase !== 'REPORT') return false;

  // Required scalars must be real numbers / right types.
  if (!isNum(s.day) || !isNum(s.cash) || !isNum(s.price)) return false;
  if (!isNum(s.stadiumProfitableDays)) return false;
  if (typeof s.adTier !== 'string' || !(s.adTier in AD_BY_KEY)) return false;
  if (typeof s.currentLocation !== 'string') return false;
  if (typeof s.won !== 'boolean') return false;

  // Required nested objects must be present and shaped.
  if (!s.recipe || typeof s.recipe !== 'object') return false;
  if (!isNum(s.recipe.lemons) || !isNum(s.recipe.sugar) || !isNum(s.recipe.ice)) return false;
  if (!s.staff || typeof s.staff !== 'object') return false;
  if (!s.inv || typeof s.inv !== 'object') return false;
  if (!isNum(s.inv.lemons) || !isNum(s.inv.sugar) || !isNum(s.inv.ice) || !isNum(s.inv.cups)) {
    return false;
  }
  if (!s.pitcher || typeof s.pitcher !== 'object' || !isNum(s.pitcher.glassesLeft)) return false;
  if (!s.locationRep || typeof s.locationRep !== 'object') return false;

  // Required arrays.
  if (!Array.isArray(s.lemonBatches) || !Array.isArray(s.sugarBatches)) return false;
  if (!Array.isArray(s.upgrades) || !Array.isArray(s.unlockedLocations)) return false;
  if (!Array.isArray(s.milestonesHit)) return false;

  // Required weather block.
  if (
    !s.weather ||
    typeof s.weather !== 'object' ||
    typeof s.weather.key !== 'string' ||
    !(s.weather.key in WEATHER_BY_KEY)
  ) {
    return false;
  }
  if (!Array.isArray(s.forecastTrue) || s.forecastTrue.length < 2) return false;
  for (const cell of s.forecastTrue) {
    if (!cell || typeof cell !== 'object' || typeof cell.key !== 'string') return false;
  }

  // --- past validation: it is now safe to overwrite `state`. ---------------

  // Calendar + storefront knobs. difficulty is coerced through resolveDifficulty
  // so a missing/unknown key from an older or hand-edited save lands on the default
  // mode rather than breaking the multipliers.
  state.difficulty = resolveDifficulty(s.difficulty).key;
  state.day = s.day;
  state.cash = s.cash;
  state.price = s.price;
  state.recipe = { lemons: s.recipe.lemons, sugar: s.recipe.sugar, ice: s.recipe.ice };
  state.adTier = s.adTier;
  state.staff = { cashier: !!s.staff.cashier, clown: !!s.staff.clown };

  // Inventory (deep-copy batches so we never alias the parsed snapshot). inv
  // lemons/sugar are re-derived from the batches by syncInv() below; ice/cups are
  // restored directly here.
  state.inv = { lemons: s.inv.lemons, sugar: s.inv.sugar, ice: s.inv.ice, cups: s.inv.cups };
  state.lemonBatches = copyBatches(s.lemonBatches);
  state.sugarBatches = copyBatches(s.sugarBatches);
  state.pitcher = { glassesLeft: s.pitcher.glassesLeft };

  // Progression Sets, rebuilt and FILTERED to keys that still exist in the
  // current balance tables (defensively drop any renamed/removed key).
  state.upgrades = new Set(s.upgrades.filter((k) => k in UPGRADE_BY_KEY));
  state.unlockedLocations = new Set(s.unlockedLocations.filter((k) => k in LOCATION_BY_KEY));

  // Per-location reputation: deep-copy each cell into a fresh object.
  state.locationRep = {};
  for (const [key, rep] of Object.entries(s.locationRep)) {
    if (rep && typeof rep === 'object') {
      state.locationRep[key] = { satisfaction: rep.satisfaction, popularity: rep.popularity };
    }
  }

  // Active location: it MUST be unlocked. If the saved currentLocation is not in
  // the (filtered) unlocked set, fall back to 'suburbs' and make sure suburbs is
  // unlocked so the game always has a valid home base.
  if (state.unlockedLocations.has(s.currentLocation)) {
    state.currentLocation = s.currentLocation;
  } else {
    state.currentLocation = 'suburbs';
    state.unlockedLocations.add('suburbs');
  }
  // Guarantee a reputation cell exists for the active location.
  if (!state.locationRep[state.currentLocation]) {
    state.locationRep[state.currentLocation] = { satisfaction: 50, popularity: 50 };
  }

  // Weather / forecast / news (deep-copied; arrays defensively coerced).
  state.weather = copyWeatherCell(s.weather);
  state.forecastTrue = Array.isArray(s.forecastTrue) ? s.forecastTrue.map(copyWeatherCell) : [];
  state.forecastShown = Array.isArray(s.forecastShown) ? s.forecastShown.map(copyWeatherCell) : [];
  state.news = s.news ? { ...s.news } : null;

  // Win-condition bookkeeping (milestonesHit rebuilt as Set<number>, keeping only
  // real numbers so a corrupt entry can't poison the milestone checks).
  state.stadiumProfitableDays = s.stadiumProfitableDays;
  state.milestonesHit = new Set(s.milestonesHit.filter(isNum));
  state.won = s.won;

  // Re-derive inv.lemons / inv.sugar from the restored batch arrays (authoritative).
  state.syncInv();

  // Reset the day-lifecycle fields that are intentionally NOT persisted: start the
  // clock at the top of the (restored) phase, normal speed, fresh accumulators.
  state.timeOfDay = 0;
  state.speed = 1;
  state.resetToday();
  state.phase = s.phase; // 'MORNING' (re-enter that morning) or 'REPORT' (advance next)

  return true;
}

// isContinuable(snapshot) -> boolean
//
// Is this snapshot worth offering a "Continue" button for? Per §12.1: it must be
// a valid current-version save that represents AT LEAST one completed day — either
// the player closed on the end-of-day REPORT screen, or they have advanced past
// day 1. A brand-new day-1 MORNING (nothing accomplished yet) is NOT continuable,
// so a first-run player never sees the modal.
export function isContinuable(snapshot) {
  return (
    !!snapshot &&
    snapshot.v === SAVE_VERSION &&
    (snapshot.phase === 'REPORT' || snapshot.day > 1)
  );
}
