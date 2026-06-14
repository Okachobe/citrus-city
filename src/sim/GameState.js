// GameState.js — the single mutable game state object + its methods (CONTRACT §2).
// This is the authoritative model the whole game reads and writes; BusinessDay,
// the UI, and main.js all mutate THIS object (never their own copies). Every
// numeric constant comes from balance.js — nothing tunable is hardcoded here.
//
// Two invariants worth keeping in mind while reading:
//   * inv.lemons / inv.sugar are DERIVED sums of the FIFO batch arrays; whenever
//     a batch array changes we recompute them via syncInv(). inv.ice / inv.cups
//     are plain counters (no batching, no shelf life of their own).
//   * advanceDay() does the bare minimum (roll the calendar forward); spoilage
//     and reputation are applied at CLOSE by BusinessDay so the end-of-day report
//     can still show yesterday's losses.

import {
  GLASSES_PER_PITCHER,
  ICE_PER_GLASS,
  RECIPE,
  STORAGE_CAP,
  BULK_TIERS,
  AD_TIERS,
  LOCATIONS,
  LOCATION_BY_KEY,
  RELOCATE_REP_FLOOR,
  SERVE_BASE,
  BREW_TIME_BASE,
  BASE_PATIENCE,
  UPGRADE_BY_KEY,
  UPGRADE_RESALE,
  DEFAULT_DIFFICULTY,
  resolveDifficulty,
} from './balance.js';

import { costPerGlass as recipeCostPerGlass } from './recipe.js';
import { advanceForecast, rollNews } from './weather.js';

// Private clamp helper (the sim keeps no shared math util; recipe.js does the same).
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

export class GameState {
  // new GameState(rng) builds every documented field at its documented start
  // value. `rng` is the seeded mulberry32 PRNG (rng() plus .int/.range/.chance/.pick).
  // NOTE: today's weather/forecast/news are NOT rolled here — main.js calls
  // initWeather(state) right after construction to seed day 1.
  constructor(rng) {
    this.rng = rng;
    // Difficulty (player-selected at New Game; persisted). Drives startCash here
    // and a handful of multipliers read elsewhere via diff(). Defaults to Normal
    // so a freshly-constructed state plays exactly as the base tables specify.
    this.difficulty = DEFAULT_DIFFICULTY;
    this.cash = resolveDifficulty(this.difficulty).startCash;
    this.day = 1;
    this.phase = 'MORNING';
    this.timeOfDay = 0;
    this.speed = 1;

    // Inventory. lemons/sugar are derived sums of the batch arrays (see syncInv);
    // ice/cups are flat counters. The pitcher holds the currently-mixed glasses.
    this.inv = { lemons: 0, sugar: 0, ice: 0, cups: 0 };
    this.lemonBatches = []; // [{ qty, dayBought }] consumed oldest-first (FIFO)
    this.sugarBatches = [];
    this.pitcher = { glassesLeft: 0 }; // 0..GLASSES_PER_PITCHER

    // Storefront knobs.
    this.price = 1.0;
    this.recipe = { ...RECIPE.default }; // per-PITCHER amounts; copy so we don't alias the table
    this.adTier = AD_TIERS[0].key;       // 'ad0' (None)
    this.staff = { cashier: false, clown: false };

    // Progression / unlocks.
    this.upgrades = new Set();                       // Set<UPGRADE key>
    this.currentLocation = 'suburbs';
    this.unlockedLocations = new Set(['suburbs']);
    this.locationRep = {};                           // per-location { satisfaction, popularity }
    for (const loc of LOCATIONS) {
      this.locationRep[loc.key] = { satisfaction: 50, popularity: 50 };
    }

    // Weather/news — placeholder shapes so the object is valid before initWeather.
    this.weather = { key: 'SUNNY', temp: 25 }; // TODAY's true weather (overwritten by initWeather)
    this.forecastTrue = [];                    // next 2 REAL upcoming days, set by initWeather
    this.forecastShown = [];                   // 80%-accurate player-facing forecast
    this.news = null;                          // today's NEWS entry (set by initWeather/rollNews)

    // Per-day accumulators — zeroed each morning by resetToday().
    this.today = this._freshToday();

    // Win-condition bookkeeping.
    this.stadiumProfitableDays = 0;
    this.milestonesHit = new Set(); // Set<number> of MILESTONES.netWorth already announced
    this.won = false;
  }

  // Build a fully-zeroed today accumulator (also used by resetToday()).
  _freshToday() {
    return {
      served: 0,
      glassesMade: 0,
      revenue: 0,
      cogs: 0,
      lost: { OUT_OF_STOCK: 0, LINE_TOO_LONG: 0, TOO_PRICEY: 0, BAD_RECIPE: 0 },
      rent: 0,
      wages: 0,
      adSpend: 0,
      spoilage: { ice: 0, lemon: 0, sugar: 0, pitcher: 0 }, // dollar values, filled at close
      recipeScore: 0,      // constant for the day, set at open
      W: 0,                // willingness for the day, set at open
      satisfactionStart: 0, // rep snapshots for the report delta
      popularityStart: 0,
    };
  }

  // --- reputation / derived ------------------------------------------------

  // rep() — the active location's {satisfaction, popularity} (live, mutable).
  rep() {
    return this.locationRep[this.currentLocation];
  }

  // diff() — the resolved DIFFICULTY entry (multipliers/overrides). Always returns
  // a valid entry (falls back to Normal) so consumers can read fields unguarded.
  diff() {
    return resolveDifficulty(this.difficulty);
  }

  // setDifficulty(key) — choose the difficulty for a FRESH game. Sets the mode and
  // re-seeds starting cash from that mode. Intended to be called at New Game (day 1,
  // before play); it deliberately resets cash, so do NOT call it mid-run. Unknown
  // keys fall back to the default mode.
  setDifficulty(key) {
    this.difficulty = resolveDifficulty(key).key;
    this.cash = resolveDifficulty(this.difficulty).startCash;
  }

  // has(key) — does the player own this upgrade?
  has(key) {
    return this.upgrades.has(key);
  }

  // locationPatienceBonus — the active location's static patience bonus.
  get locationPatienceBonus() {
    return LOCATION_BY_KEY[this.currentLocation].patienceBonus;
  }

  // derived() — recompute the effective stats implied by upgrades/staff/news.
  // Cheap and intentionally recomputed on every call (no caching) so callers
  // never read stale values after a purchase or relocation.
  derived() {
    const serveTimeMult = this.has('take2') ? 0.5 : this.has('register') ? 0.6 : 1;
    const brewTimeMult = this.has('take2')
      ? 0.2
      : this.has('juicer2')
      ? 0.4
      : this.has('juicer1')
      ? 0.7
      : 1;
    const storageMult = this.has('standLemon') ? 6 : this.has('standClassic') ? 3 : 1;
    const serveRateAdd = this.has('standLemon') ? 1.25 : this.has('standClassic') ? 0.75 : 0;
    const cashierMult = this.staff.cashier ? 1.5 : 1;

    const serveRate = (SERVE_BASE / serveTimeMult) * cashierMult + serveRateAdd; // glasses/min
    const brewTime = BREW_TIME_BASE * brewTimeMult; // minutes

    const canopy = this.has('canopy');
    const standBonus = this.has('standClassic') || this.has('standLemon') ? 1 : 0;
    const patience = Math.max(
      1,
      BASE_PATIENCE +
        this.locationPatienceBonus +
        (canopy ? 1 : 0) +
        standBonus +
        (this.staff.clown ? 1 : 0) +
        (this.news?.patienceBonus || 0),
    );

    const noIceMelt = this.has('iceomatic');
    const noSpoil = this.has('fridge');
    const hotTempFactorMult = canopy ? 1.1 : 1.0;

    return {
      serveTimeMult,
      brewTimeMult,
      storageMult,
      serveRateAdd,
      cashierMult,
      serveRate,
      brewTime,
      patience,
      noIceMelt,
      noSpoil,
      hotTempFactorMult,
      // Effective storage cap for an ingredient key, scaled by the stand upgrade.
      storageCap: (key) => STORAGE_CAP[key] * storageMult,
    };
  }

  // costPerGlass() — variable cost to pour one glass of the current recipe.
  costPerGlass() {
    return recipeCostPerGlass(this.recipe);
  }

  // --- brewing / serving / inventory --------------------------------------

  // canBrewPitcher() — are there enough raw ingredients to mix a fresh pitcher?
  canBrewPitcher() {
    return (
      this.inv.lemons >= this.recipe.lemons &&
      this.inv.sugar >= this.recipe.sugar &&
      this.inv.ice >= this.recipe.ice
    );
  }

  // brewPitcher() — consume one pitcher's worth of ingredients and fill the
  // pitcher. lemons/sugar are drawn FIFO (oldest batch first); ice is a flat
  // counter. Caller guarantees canBrewPitcher() first. Recomputes inv sums.
  brewPitcher() {
    this._consumeBatches(this.lemonBatches, this.recipe.lemons);
    this._consumeBatches(this.sugarBatches, this.recipe.sugar);
    this.inv.ice -= this.recipe.ice;
    this.pitcher.glassesLeft = GLASSES_PER_PITCHER;
    this.today.glassesMade += GLASSES_PER_PITCHER;
    this.syncInv();
  }

  // Draw `amount` units out of a FIFO batch array, oldest first, dropping any
  // batch that hits zero. Mutates the array in place.
  _consumeBatches(batches, amount) {
    let need = amount;
    while (need > 0 && batches.length > 0) {
      const batch = batches[0];
      if (batch.qty > need) {
        batch.qty -= need;
        need = 0;
      } else {
        need -= batch.qty;
        batches.shift();
      }
    }
  }

  // serveGlass() — pour a single glass from the pitcher. Precondition (asserted
  // by the caller): pitcher.glassesLeft > 0 && inv.cups >= 1 && inv.ice >= ICE_PER_GLASS.
  serveGlass() {
    this.inv.cups -= 1;
    this.inv.ice -= ICE_PER_GLASS;
    this.pitcher.glassesLeft -= 1;
  }

  // syncInv() — recompute the derived lemon/sugar totals from their batch arrays.
  syncInv() {
    this.inv.lemons = this.lemonBatches.reduce((sum, b) => sum + b.qty, 0);
    this.inv.sugar = this.sugarBatches.reduce((sum, b) => sum + b.qty, 0);
  }

  // buyBulk(key, tierIndex) — purchase a bulk tier of an ingredient.
  //   key       ∈ {'lemon','sugar','ice','cup'}
  //   tierIndex   indexes BULK_TIERS[key]
  // Returns {ok:false,reason:'cash'} if unaffordable, {ok:false,reason:'cap'} if
  // it would exceed the (upgrade-scaled) storage cap, else {ok:true} after
  // deducting cash and adding stock. lemon/sugar push a dated FIFO batch then
  // resync; ice/cup bump their flat counters.
  buyBulk(key, tierIndex) {
    const tier = BULK_TIERS[key][tierIndex];
    if (this.cash < tier.price) return { ok: false, reason: 'cash' };

    const d = this.derived();
    // Current on-hand for the cap check (ingredient key 'cup' caps inv.cups).
    const onHand =
      key === 'lemon'
        ? this.inv.lemons
        : key === 'sugar'
        ? this.inv.sugar
        : key === 'ice'
        ? this.inv.ice
        : this.inv.cups;
    if (onHand + tier.qty > d.storageCap(key)) return { ok: false, reason: 'cap' };

    this.cash -= tier.price;
    if (key === 'lemon') {
      this.lemonBatches.push({ qty: tier.qty, dayBought: this.day });
      this.syncInv();
    } else if (key === 'sugar') {
      this.sugarBatches.push({ qty: tier.qty, dayBought: this.day });
      this.syncInv();
    } else if (key === 'ice') {
      this.inv.ice += tier.qty;
    } else {
      this.inv.cups += tier.qty;
    }
    return { ok: true };
  }

  // --- plain setters -------------------------------------------------------

  // setPrice(p) — set the per-glass price (never negative).
  setPrice(p) {
    this.price = Math.max(0, p);
  }

  // setRecipe({lemons,sugar,ice}) — set the per-pitcher mix, each axis clamped to
  // its RECIPE min/max. Missing fields keep the current value.
  setRecipe({ lemons, sugar, ice } = {}) {
    if (lemons !== undefined) this.recipe.lemons = clamp(lemons, RECIPE.lemonMin, RECIPE.lemonMax);
    if (sugar !== undefined) this.recipe.sugar = clamp(sugar, RECIPE.sugarMin, RECIPE.sugarMax);
    if (ice !== undefined) this.recipe.ice = clamp(ice, RECIPE.iceMin, RECIPE.iceMax);
  }

  // setAd(key) — choose the advertising tier (an AD_TIERS key).
  setAd(key) {
    this.adTier = key;
  }

  // setStaff(role, bool) — hire/fire a staff member; role ∈ {'cashier','clown'}.
  setStaff(role, bool) {
    this.staff[role] = !!bool;
  }

  // --- upgrades / relocation ----------------------------------------------

  // buyUpgrade(key) — purchase an upgrade. No-op {ok:false} if already owned or
  // unaffordable; otherwise deducts the cost and records ownership.
  buyUpgrade(key) {
    if (this.has(key)) return { ok: false };
    const upgrade = UPGRADE_BY_KEY[key];
    if (this.cash < upgrade.cost) return { ok: false };
    this.cash -= upgrade.cost;
    this.upgrades.add(key);
    return { ok: true };
  }

  // relocate(key) — move the stand to another location. Reputation at the new
  // location resets to RELOCATE_REP_FLOOR (you're starting fresh there). No cash
  // cost up front; rent is charged daily at open.
  relocate(key) {
    this.currentLocation = key;
    this.locationRep[key] = {
      satisfaction: RELOCATE_REP_FLOOR,
      popularity: RELOCATE_REP_FLOOR,
    };
  }

  // netWorth() — cash plus the resale value of owned upgrades.
  netWorth() {
    let upgradeValue = 0;
    for (const key of this.upgrades) upgradeValue += UPGRADE_BY_KEY[key].cost;
    return this.cash + UPGRADE_RESALE * upgradeValue;
  }

  // --- day lifecycle -------------------------------------------------------

  // resetToday() — zero every per-day accumulator (lost + spoilage maps too).
  resetToday() {
    this.today = this._freshToday();
  }

  // advanceDay() — roll the calendar forward by exactly one day. This ONLY moves
  // the clock: bump the day counter, advance the rolling weather forecast, roll
  // new news, clear today's accumulators, and reset to a fresh MORNING.
  // Spoilage & reputation are applied at CLOSE (BusinessDay), NOT here, so the
  // end-of-day report can still display yesterday's losses.
  advanceDay() {
    this.day += 1;
    advanceForecast(this);
    rollNews(this);
    this.resetToday();
    this.timeOfDay = 0;
    this.phase = 'MORNING';
  }
}
