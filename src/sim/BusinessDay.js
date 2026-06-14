// BusinessDay.js — the simulation core (CONTRACT §7). Owns the day lifecycle
// (MORNING -> OPEN -> REPORT) and the per-step simulation that turns the day's
// pure-math constants into customer arrivals, sales, and an end-of-day report.
//
// BusinessDay is the *only* sim-side emitter on the EventBus: every visual and
// UI reaction (cash pops, chalkboard, queue rigs, the report modal, milestone
// ticker, win screen) is driven by the Events it fires here. It never touches
// Three, never reads Math.random/Date.now (all randomness flows through
// state.rng), and never redefines a tunable — constants come from balance.js
// and the day's derived values from the pure modules.
//
// The economy/throughput model is intentionally split into pure helpers:
//   demand.js          — willingness, priceFactor, dayCurve, nDay (arrivals)
//   recipe.js          — recipeScore, costPerGlass
//   customerDecision.js— the ordered accept/reject gate pipeline
//   spoilage.js        — close-time inventory loss accounting
//   reputation.js      — close-time satisfaction/popularity easing
//   weather.js (via GameState.advanceDay) — the rolling forecast
// BusinessDay only orchestrates them; it holds the per-day constants once and
// feeds them into those helpers each step.

import {
  OPEN_MINUTES,
  OPEN_HOUR,
  DAY_REAL_SECONDS,
  ICE_PER_GLASS,
  ICE_MELT_BASE,
  SERVICE_TIME_BASE,
  STORM_WASHOUT_CHANCE,
  LOCATION_BY_KEY,
  AD_BY_KEY,
  STAFF,
  MILESTONES,
  LOCATIONS,
  REASON,
  extraUpgradePatience,
} from './balance.js';

import { Events } from './EventBus.js';

import { willingness, priceFactor, dayCurve, nDay } from './demand.js';
import { recipeScore } from './recipe.js';
import { decide } from './customerDecision.js';
import { applySpoilage } from './spoilage.js';
import { endOfDay } from './reputation.js';

// How many TIME events to emit per real second while OPEN. The contract asks for
// ~10/s so the HUD clock ticks smoothly without flooding the bus every step.
const TIME_EMITS_PER_SEC = 10;
const TIME_EMIT_INTERVAL = 1 / TIME_EMITS_PER_SEC; // real seconds between TIME emits

export class BusinessDay {
  // new BusinessDay(state, bus) — wraps the shared mutable GameState and the one
  // EventBus the whole game listens on. Holds no copy of state; everything is
  // read/written straight through `state`.
  constructor(state, bus) {
    this.state = state;
    this.bus = bus;

    // Per-day constants, (re)computed once in open() and constant until close.
    // Stored on the instance so _spawn/_serve read them without recomputing.
    this.W = 0;             // willingness-to-pay for the day
    this.recipeScore = 0;   // recipe quality for today's temperature (0.05..1)
    this.priceFactor = 0;   // logistic price acceptance at the posted price (0..1)
    this.raf = 0;           // recipe-accept factor = 0.4 + 0.6*recipeScore (0..1)
    this.nDay = 0;          // expected total customers across the open day

    // Per-day running sim state.
    this.queue = [];        // ids of customers waiting at the counter (FIFO)
    // Single-server service dwell (replaces the old abstract serveCredit budget,
    // 2026-06-14 desync pass). The front customer in `queue` is the one being
    // served; `serviceAccrued` is the in-game minutes of service they've banked
    // this day. When it reaches their serviceMinutes (= SERVICE_TIME_BASE/serveRate)
    // their sale completes and the events fire — at counter-arrival speed, not in
    // the spawn tick. This makes serve-rate upgrades/staff visibly speed the line.
    this.serviceAccrued = 0;
    this.brewTimer = 0;     // minutes left on an in-progress brew (0 = ready/none)
    this.brewing = false;   // true while a started brew has not yet finished mixing
    this.nextId = 0;        // monotonically increasing customer id

    // Storm wash-out bookkeeping.
    this.washoutPending = false; // a storm will close the stand at noon
    this.washout = false;        // did a wash-out actually fire today

    // Early-close bookkeeping — true when the day ended because the stand ran
    // out of materials (no further sale producible), distinct from a wash-out.
    this.closedEarly = false;

    // First-of-its-kind stockout tracking (STOCKOUT fires once per kind per day).
    this._stockoutSeen = { cups: false, ice: false, ingredients: false };

    // Throttle accumulator for TIME emits + closed guard.
    this._timeAccum = 0;
    this._closed = false;
  }

  // ---- public API ---------------------------------------------------------

  // init() — paint the very first MORNING. main.js calls this once at boot after
  // GameState + initWeather have seeded day 1. Emits the full snapshot of events
  // the UI/world need to draw the opening screen (weather sky, chalkboard price,
  // recipe readout, cash, inventory, reputation bars). Does NOT open the stand.
  init() {
    this._emitDayStart();
    this._emitWeather();
    this._emitPrice();
    this._emitRecipe(recipeScore(this.state.recipe, this.state.weather.temp));
    this._emitCash(0);
    this._emitInventory();
    this._emitReputation();
  }

  // open() — MORNING -> OPEN. Pay the day's fixed overheads (rent + wages + ad),
  // snapshot reputation for the report delta, compute & store the day's pure-math
  // constants, roll a possible storm wash-out, then flip to OPEN and announce it.
  //
  // Cash is validated here as a safety net (the UI also guards the OPEN button);
  // if the player somehow can't cover overheads we simply refuse to open.
  open() {
    const state = this.state;
    if (state.phase !== 'MORNING') return;

    const loc = LOCATION_BY_KEY[state.currentLocation];
    const adCost = AD_BY_KEY[state.adTier].cost;
    const wages =
      (state.staff.cashier ? STAFF.cashier.wage : 0) +
      (state.staff.clown ? STAFF.clown.wage : 0);
    // Difficulty scales rent (Easy cheaper, Hard pricier); wages/ad are flat.
    const rent = loc.rent * state.diff().rentMult;
    const overhead = rent + wages + adCost;

    // Safety net: refuse to open if overheads can't be covered (UI guards too).
    if (state.cash < overhead) return;

    // Record and deduct the day's fixed costs (one combined CASH delta).
    state.today.rent = rent;
    state.today.wages = wages;
    state.today.adSpend = adCost;
    state.cash -= overhead;
    this._emitCash(-overhead);

    // Snapshot reputation now so the report can show the day's delta.
    const rep = state.rep();
    state.today.satisfactionStart = rep.satisfaction;
    state.today.popularityStart = rep.popularity;

    // Per-day constants — computed ONCE here, constant until close (CONTRACT §7).
    this.W = willingness(state, state.weather);
    this.recipeScore = recipeScore(state.recipe, state.weather.temp);
    this.priceFactor = priceFactor(state.price, this.W);
    this.raf = 0.4 + 0.6 * this.recipeScore;
    this.nDay = nDay(state, state.weather);

    // Mirror the day-constant fields onto today.* (used by reputation/report).
    state.today.W = this.W;
    state.today.recipeScore = this.recipeScore;

    // Storm wash-out: a small chance a thunderstorm shuts the stand at noon.
    this.washoutPending =
      state.weather.key === 'STORM' && state.rng() < STORM_WASHOUT_CHANCE;
    this.washout = false;
    this.closedEarly = false;

    // Reset the per-day running sim state.
    this.queue = [];
    this.serviceAccrued = 0;
    this.brewTimer = 0;
    this.brewing = false;
    this.nextId = 0;
    this._stockoutSeen = { cups: false, ice: false, ingredients: false };
    this._timeAccum = 0;
    this._closed = false;

    state.timeOfDay = 0;
    state.phase = 'OPEN';

    this.bus.emit(Events.OPEN, {});
    // Re-announce the recipe with the locked-in score so the UI can show it.
    this._emitRecipe(this.recipeScore);
  }

  // step(dtRealSeconds) — one fixed sim step from Loop. No-op unless OPEN. Maps
  // real wall-clock time (scaled by speed) onto the in-game day, melts ice,
  // spawns Poisson arrivals shaped by dayCurve, services the queue, ticks the
  // clock, and closes at the storm wash-out (noon) or the end of the day.
  step(dtRealSeconds) {
    const state = this.state;
    if (state.phase !== 'OPEN' || this._closed) return;

    const d = state.derived();

    // Fraction of the open day advanced this step, and the in-game minutes that
    // implies. dt is wall-clock seconds; speed compresses the day; DAY_REAL_SECONDS
    // is the 1x wall-clock length of the whole open day.
    const dTime = (dtRealSeconds * state.speed) / DAY_REAL_SECONDS;
    const dMin = dTime * OPEN_MINUTES;
    state.timeOfDay = Math.min(1, state.timeOfDay + dTime);

    // --- ICE MELT (during the day) -----------------------------------------
    // Warmer-than-10°C air melts serving ice over time; Ice-O-Matic negates it.
    if (!d.noIceMelt) {
      const meltRate =
        ICE_MELT_BASE * state.diff().meltMult * Math.max(0, (state.weather.temp - 10) / 10);
      state.inv.ice = Math.max(0, state.inv.ice - meltRate * dMin);
    }

    // --- BREW TICK ---------------------------------------------------------
    // The brew timer ticks down here every step (independent of serving) so a
    // started brew genuinely stalls for `brewTime` minutes. The pitcher was
    // already filled by brewPitcher() when the brew STARTED (in _serve), but
    // `brewing` keeps it un-servable until the timer elapses (see _serve for the
    // single-source description of the scheme).
    if (this.brewing) {
      this.brewTimer = Math.max(0, this.brewTimer - dMin);
      if (this.brewTimer === 0) this.brewing = false; // pitcher is now servable
    }

    // --- ARRIVALS (Poisson, shaped by the intraday curve) ------------------
    // arrivalRate is per real-second @1x; dayCurve (mean 1 over the day) shapes
    // the lunch-rush bell. `expected` is the mean number of arrivals this step;
    // we draw deterministic whole arrivals plus a fractional Bernoulli tail. The
    // loop always terminates: `expected` strictly decreases by 1 each pass.
    const arrivalRate = (this.nDay / DAY_REAL_SECONDS) * dayCurve(state.timeOfDay);
    let expected = arrivalRate * dtRealSeconds * state.speed;
    while (expected > 0) {
      if (expected >= 1 || state.rng() < expected) this._spawn(d);
      expected -= 1;
    }

    // --- SERVING -----------------------------------------------------------
    // Single-server service dwell: bank this step's in-game minutes against the
    // front customer's service and complete as many sales as the accrued time
    // allows (see _serve for the full scheme).
    this._serve(d, dMin);

    // --- CLOCK (throttled to ~10 emits/real-second) ------------------------
    this._timeAccum += dtRealSeconds;
    if (this._timeAccum >= TIME_EMIT_INTERVAL) {
      this._timeAccum = 0;
      this._emitTime();
    }

    // --- DAY END / STORM WASHOUT -------------------------------------------
    // A pending wash-out shuts the stand at noon (timeOfDay 0.5); otherwise the
    // day closes when the clock runs out. Either way _close handles the rest
    // (spoilage of the open pitcher + leftover ice is counted in close).
    // The wash-out is evaluated FIRST and returns, so a storm-cut day is never
    // mislabelled as an early sell-out (closedEarly stays material-only).
    if (this.washoutPending && state.timeOfDay >= 0.5) {
      this.washout = true;
      this._close();
      return;
    }

    // --- EARLY CLOSE (out of materials) ------------------------------------
    // If no further sale is producible right now, there's nothing left to do
    // but watch the clock — so close the day early instead of running dead time
    // to 18:00. A partially-stocked stand naturally sells through first (the
    // helper stays true while the pitcher has glasses or a brew is in flight);
    // opening with zero stock closes immediately.
    if (!this._closed && !this._canStillSell()) {
      this.closedEarly = true;
      this._close();
      return;
    }

    if (state.timeOfDay >= 1) {
      this._close();
    }
  }

  // startNewDay() — REPORT -> MORNING. Roll the calendar forward (GameState owns
  // the weather/news/forecast advance + accumulator reset) then repaint the new
  // morning. Does NOT auto-open — the player sets up and presses OPEN.
  startNewDay() {
    const state = this.state;
    if (state.phase !== 'REPORT') return;

    state.advanceDay(); // day++, advanceForecast, rollNews, resetToday, MORNING

    this._emitDayStart();
    this._emitWeather();
    this._emitPrice();
    this._emitRecipe(recipeScore(state.recipe, state.weather.temp));
    this._emitCash(0);
    this._emitInventory();
  }

  // ---- private: arrivals --------------------------------------------------

  // _spawn(d) — a prospective customer appears and runs the decision pipeline.
  // We do a *preliminary* stock check (a glass is producible now if we have a
  // cup, serving ice, and either a poured glass, a brew in progress, or the
  // ingredients to start one) and pick the missing-stock reason for VFX. The
  // ordered gates (stock -> line -> price -> recipe) live in customerDecision.
  _spawn(d) {
    const state = this.state;
    const id = this.nextId++;
    this.bus.emit(Events.CUSTOMER_SPAWN, { id });

    // Preliminary "can a glass be produced right now?" check + stock reason.
    // hasStock reuses the single-source-of-truth helper (_canStillSell); the
    // per-kind flags below just drive the missing-stock reason for VFX/toasts.
    const haveCup = state.inv.cups >= 1;
    const haveServeIce = state.inv.ice >= ICE_PER_GLASS;
    const hasStock = this._canStillSell();

    let stockReason = null;
    if (!hasStock) {
      // Report the most "informative" missing kind for the toast/feedback bubble.
      if (!haveCup) stockReason = 'cups';
      else if (!haveServeIce) stockReason = 'ice';
      else stockReason = 'ingredients';
    }

    // Effective max line length = derived().patience (location/canopy/stand/clown/
    // news) PLUS any line-capacity upgrade derived() doesn't already fold in (the
    // `queuerope` lever — see balance.extraUpgradePatience). This is the Option-B
    // purchasable line-length lever; the default stays ~3–4 and each relevant
    // upgrade raises the cap. Gate 2 of decide() rejects LINE_TOO_LONG once the
    // waiting queue meets this cap.
    const patience = d.patience + extraUpgradePatience(state.upgrades);

    const result = decide({
      hasStock,
      stockReason,
      queueLength: this.queue.length,
      patience,
      priceFactor: this.priceFactor,
      raf: this.raf,
      rng: state.rng,
    });

    if (result.accept) {
      this.queue.push(id);
      return;
    }

    // Rejected: tally the reason and announce the balk (+ first-of-kind stockout).
    state.today.lost[result.reason] += 1;
    this.bus.emit(Events.CUSTOMER_REJECTED, { id, reason: result.reason });
    if (result.reason === REASON.OUT_OF_STOCK && stockReason) {
      this._maybeStockout(stockReason);
    }
  }

  // ---- private: serving ---------------------------------------------------

  // _serve(d, dMin) — advance the single-server counter by `dMin` in-game minutes
  // and complete every sale that fits in the accrued service time. The serving +
  // brew-stall scheme (documented once here, one scheme):
  //
  //   SERVICE DWELL (the throughput limiter; replaces the old serveCredit budget):
  //   * Only the FRONT customer (queue[0]) is "at the counter" being served.
  //     Each glass takes `serviceMinutes = SERVICE_TIME_BASE / d.serveRate`
  //     in-game minutes. We bank this step's `dMin` into `serviceAccrued`, then
  //     spend it one whole glass at a time: while serviceAccrued >= serviceMinutes
  //     AND the front customer is servable, complete a sale and subtract one
  //     serviceMinutes. So a sale fires only after the front customer has been
  //     served long enough — at counter-arrival speed, NOT in the spawn tick —
  //     and a faster serveRate (Cashier/Register/stand) shortens the dwell and
  //     visibly speeds the line. At SERVICE_TIME_BASE=1.0 the per-day glass
  //     ceiling (OPEN_MINUTES/serviceMinutes = OPEN_MINUTES*serveRate) exactly
  //     matches the retired serveCredit cap, so the economy is unchanged.
  //   * serviceMinutes recomputes from d.serveRate each step, so mid-day serve-
  //     rate changes (e.g. a brew freeing the counter) take effect immediately.
  //
  //   BREW STALL:
  //   * The pitcher holds GLASSES_PER_PITCHER poured glasses. When it empties we
  //     must mix a fresh one, which takes `d.brewTime` in-game minutes.
  //   * brewTimer counts down those minutes in step() every frame, regardless of
  //     serving; `brewing` is true for the whole interval. While `brewing`, the
  //     pitcher (already filled at brew start) is treated as NOT yet servable.
  //   * _serve only ever STARTS a brew: when the pitcher is empty, no brew is in
  //     progress, and canBrewPitcher() is true, we call state.brewPitcher() to
  //     consume the ingredients and fill the pitcher, set brewTimer = d.brewTime,
  //     flag `brewing`, and BREAK. Serving resumes once step() zeroes the timer.
  //   * If the pitcher is empty AND no brew can be started (out of ingredients),
  //     the front-of-line customer gives up: shift them and reject OUT_OF_STOCK.
  //     This shift guarantees the loop terminates (no infinite spin).
  _serve(d, dMin) {
    const state = this.state;

    // In-game minutes one glass takes the front customer at the current serve
    // rate. Guard against a zero/negative rate (never happens — SERVE_BASE>0).
    const serviceMinutes = SERVICE_TIME_BASE / Math.max(1e-6, d.serveRate);

    // Bank this step's service time. The front customer keeps accruing while the
    // counter is otherwise idle (no glass / mid-brew); the accrual is spent below
    // and capped so it can't bank more than one glass of "spare" time during a
    // stall (otherwise a long brew would let several sales fire in one instant).
    this.serviceAccrued += dMin;

    while (this.queue.length > 0) {
      // A brew in progress blocks all serving until step() finishes it; even if
      // the pitcher already holds glasses, they're "not poured yet".
      if (this.brewing) break;

      if (state.pitcher.glassesLeft === 0) {
        if (state.canBrewPitcher()) {
          // START a brew: consume ingredients + fill the pitcher now, but gate
          // it behind brewTimer/brewing so it isn't servable until the mix is
          // done (step() ticks brewTimer down and clears `brewing` at 0).
          state.brewPitcher();      // consumes ingredients, fills pitcher, bumps glassesMade
          this.brewTimer = d.brewTime;
          this.brewing = true;
          this._emitInventory();    // ingredients dropped into a (mixing) pitcher
          break;                    // stall: resume after the brew finishes
        }
        // Out of ingredients entirely — the waiting customer leaves. They give up
        // immediately (no service dwell consumed): shift + reject OUT_OF_STOCK.
        const id = this.queue.shift();
        state.today.lost[REASON.OUT_OF_STOCK] += 1;
        this.bus.emit(Events.CUSTOMER_REJECTED, { id, reason: REASON.OUT_OF_STOCK });
        this._maybeStockout('ingredients');
        continue;
      }

      // Pitcher has poured glasses — but we still need a cup and serving ice.
      if (state.inv.cups < 1 || state.inv.ice < ICE_PER_GLASS) {
        const id = this.queue.shift();
        state.today.lost[REASON.OUT_OF_STOCK] += 1;
        this.bus.emit(Events.CUSTOMER_REJECTED, { id, reason: REASON.OUT_OF_STOCK });
        this._maybeStockout(state.inv.cups < 1 ? 'cups' : 'ice');
        continue;
      }

      // Servable front customer: have we banked enough service time for a glass?
      if (this.serviceAccrued < serviceMinutes) break; // still being served — wait
      this.serviceAccrued -= serviceMinutes;

      // Sell one glass.
      state.serveGlass();
      const price = state.price;
      const cost = state.costPerGlass();
      state.cash += price;
      state.today.served += 1;
      state.today.revenue += price;
      state.today.cogs += cost;
      const id = this.queue.shift();

      const profit = price - cost;
      // Emitted at SERVICE COMPLETION (counter-arrival time), not the spawn tick.
      this.bus.emit(Events.CUSTOMER_SERVED, { id, price, profit, recipeScore: this.recipeScore });
      this.bus.emit(Events.SALE, { price, profit });
      this._emitCash(price);
      this._emitInventory();
    }

    // Don't let idle/stalled time bank past a single glass: when the counter
    // can't serve (empty queue, mid-brew, or out of cups/ice with the loop
    // broken), cap the accrual so service resumes promptly but never "owes" a
    // burst of instant sales. This preserves the one-customer-at-a-time cadence
    // and keeps total throughput equal to the old serveCredit ceiling.
    if (this.serviceAccrued > serviceMinutes) this.serviceAccrued = serviceMinutes;
  }

  // ---- private: close -----------------------------------------------------

  // _close() — finalize the day exactly once. Apply spoilage (open pitcher +
  // leftover ice/ingredients, honoring Ice-O-Matic/Mr. Fridge), ease reputation,
  // assemble the full report (CONTRACT §7), emit REPUTATION + DAY_END, flip to
  // REPORT, then run milestone / location-unlock / win / stadium-day checks.
  _close() {
    const state = this.state;
    if (this._closed) return;
    this._closed = true;

    // Flush any customers still queued at close: they walk away as LINE_TOO_LONG
    // so they're counted in the report (lostTotal) and reputation (servedFrac),
    // and main.js's CUSTOMER_REJECTED handler frees their world rigs.
    while (this.queue.length > 0) {
      const id = this.queue.shift();
      this.state.today.lost[REASON.LINE_TOO_LONG] += 1;
      this.bus.emit(Events.CUSTOMER_REJECTED, { id, reason: REASON.LINE_TOO_LONG });
    }

    // Spoilage first so the report can show what perished (fills today.spoilage).
    // On a wash-out the open pitcher + remaining ice are dumped here too.
    applySpoilage(state);

    // Ease reputation toward today's target, then announce the new bars.
    endOfDay(state, state.today.W);
    this._emitReputation();
    this._emitInventory(); // spoilage cleared ice/ingredients/pitcher

    // --- assemble the report ----------------------------------------------
    const t = state.today;
    const loc = LOCATION_BY_KEY[state.currentLocation];
    const sp = t.spoilage;
    const spoilageTotal = sp.ice + sp.lemon + sp.sugar + sp.pitcher;
    const lostTotal =
      t.lost.OUT_OF_STOCK + t.lost.LINE_TOO_LONG + t.lost.TOO_PRICEY + t.lost.BAD_RECIPE;
    const profit = t.revenue - t.cogs - t.rent - t.wages - t.adSpend - spoilageTotal;

    const rep = state.rep();
    const netWorth = state.netWorth();

    const report = {
      day: state.day,
      location: loc.label,
      weather: { ...state.weather },
      news: state.news ? state.news.text : '',
      served: t.served,
      glassesMade: t.glassesMade,
      revenue: t.revenue,
      cogs: t.cogs,
      rent: t.rent,
      wages: t.wages,
      adSpend: t.adSpend,
      spoilageTotal,
      spoilage: { ...sp },
      profit,
      lost: { ...t.lost },
      lostTotal,
      satisfaction: rep.satisfaction,
      popularity: rep.popularity,
      dSatisfaction: rep.satisfaction - t.satisfactionStart,
      dPopularity: rep.popularity - t.popularityStart,
      forecastAccuracyNote: this._forecastAccuracyNote(),
      netWorth,
      washout: this.washout,
      closedEarly: this.closedEarly,
    };

    state.phase = 'REPORT';

    // --- progression: milestones, unlocks, stadium days, win --------------
    // These STATE MUTATIONS must run BEFORE the DAY_END emit: autosave is wired
    // to DAY_END and emit() is synchronous, so progression flipped after the
    // emit would be lost on quit. We mutate here, collect the user-facing
    // notifications into locals, and fire them AFTER the emit so UI/audio
    // ordering is unchanged.
    const milestoneTexts = [];
    // Milestones announce once each when crossed (tracked in milestonesHit).
    for (const m of MILESTONES) {
      if (!state.milestonesHit.has(m.netWorth) && netWorth >= m.netWorth) {
        state.milestonesHit.add(m.netWorth);
        milestoneTexts.push(m.text);
      }
    }

    // Unlock any locations whose net-worth gate is now satisfied.
    for (const l of LOCATIONS) {
      if (netWorth >= l.unlockNetWorth) state.unlockedLocations.add(l.key);
    }

    // Stadium grind toward the win: count profitable days run at the Stadium.
    if (state.currentLocation === 'stadium' && profit > 0) {
      state.stadiumProfitableDays += 1;
    }

    // Win condition: enough net worth AND enough profitable stadium days. Both
    // bars come from the active difficulty (Easy is lower, Hard higher).
    const diff = state.diff();
    let fireWin = false;
    if (
      !state.won &&
      netWorth >= diff.winNetWorth &&
      state.stadiumProfitableDays >= diff.stadiumWinDays
    ) {
      state.won = true;
      fireWin = true;
    }

    this.bus.emit(Events.DAY_END, { report });

    // --- notifications (post-save): announce milestones / win after DAY_END --
    for (const text of milestoneTexts) {
      this.bus.emit(Events.MILESTONE, { text });
    }
    if (fireWin) {
      this.bus.emit(Events.WIN, { netWorth, day: state.day });
    }
  }

  // ---- private: helpers ---------------------------------------------------

  // _canStillSell() — is ANY further sale producible right now? A glass needs a
  // cup, serving ice, and a source of liquid: either poured glasses in the
  // pitcher, a brew already in progress (it'll become servable), or enough
  // ingredients to start a fresh brew. This is the single source of truth for
  // both the per-customer stock gate in _spawn and the early-close check in
  // step(); when it goes false the stand can do nothing but run the clock down.
  _canStillSell() {
    const state = this.state;
    return (
      state.inv.cups >= 1 &&
      state.inv.ice >= ICE_PER_GLASS &&
      (state.pitcher.glassesLeft > 0 || this.brewing || state.canBrewPitcher())
    );
  }

  // Emit STOCKOUT the first time a given kind runs out this day (one toast/kind).
  _maybeStockout(what) {
    if (!this._stockoutSeen[what]) {
      this._stockoutSeen[what] = true;
      this.bus.emit(Events.STOCKOUT, { what });
    }
  }

  // A short human-readable note comparing yesterday's shown forecast vs. today's
  // true weather — surfaced in the report so the player learns the forecast is
  // only ~80% accurate. forecastShown was generated for the *upcoming* days, so
  // the entry that pointed at "today" has already been consumed; we therefore
  // report on the next shown day's reliability instead, which is what the player
  // is currently looking at on the side panel.
  _forecastAccuracyNote() {
    const shown = this.state.forecastShown;
    if (!shown || shown.length === 0) return 'No forecast available.';
    const next = shown[0];
    const fahrenheit = Math.round(next.temp * 9 / 5 + 32); // display in °F (sim stores °C)
    return `Tomorrow's forecast shows ${next.key} (~${fahrenheit}°F) — forecasts are about 80% accurate.`;
  }

  // ---- private: event emit helpers ---------------------------------------

  _emitDayStart() {
    const state = this.state;
    this.bus.emit(Events.DAY_START, {
      day: state.day,
      weather: { ...state.weather },
      forecast: state.forecastShown.map((f) => ({ ...f })),
      news: state.news,
      location: state.currentLocation,
      state,
    });
  }

  _emitWeather() {
    this.bus.emit(Events.WEATHER, { weather: { ...this.state.weather } });
  }

  _emitPrice() {
    this.bus.emit(Events.PRICE, { price: this.state.price });
  }

  _emitRecipe(score) {
    this.bus.emit(Events.RECIPE, { recipe: { ...this.state.recipe }, recipeScore: score });
  }

  _emitCash(delta) {
    this.bus.emit(Events.CASH, { cash: this.state.cash, delta });
  }

  _emitInventory() {
    this.bus.emit(Events.INVENTORY, {
      inv: { ...this.state.inv },
      pitcher: { ...this.state.pitcher },
    });
  }

  _emitReputation() {
    const rep = this.state.rep();
    this.bus.emit(Events.REPUTATION, {
      satisfaction: rep.satisfaction,
      popularity: rep.popularity,
    });
  }

  // TIME — current clock derived from timeOfDay. minutes = fraction * OPEN_MINUTES;
  // clock string is OPEN_HOUR:00 + minutes (mirrors ui/format.clock's convention,
  // using OPEN_HOUR from balance so the sim and UI never drift).
  _emitTime() {
    const state = this.state;
    const minutes = state.timeOfDay * OPEN_MINUTES;
    const total = OPEN_HOUR * 60 + Math.floor(minutes);
    const h = Math.floor(total / 60) % 24;
    const m = total % 60;
    const clock = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    this.bus.emit(Events.TIME, { timeOfDay: state.timeOfDay, minutes, clock });
  }
}
