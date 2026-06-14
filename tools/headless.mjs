// headless.mjs — Node verification of the SIM layer (no Three.js needed).
// Run: node tools/headless.mjs
// It (1) checks the modules load & conform to CONTRACT, (2) re-derives the
// spec's Day-1 solvability, and (3) confirms price has an INTERIOR optimum.
//
// The whole sim is pure JS, so this is the real acceptance test for balance.

import { mulberry32 } from '../src/sim/rng.js';
import { GameState } from '../src/sim/GameState.js';
import { BusinessDay } from '../src/sim/BusinessDay.js';
import { EventBus, Events } from '../src/sim/EventBus.js';
import { initWeather } from '../src/sim/weather.js';
import { FIXED_DT, DAY_REAL_SECONDS } from '../src/sim/balance.js';
// [iter2] persistence is PURE (no window/localStorage), so the save round-trip
// is exercised right here in Node alongside the economy checks.
import { serializeState, applySave, isContinuable, SAVE_VERSION } from '../src/sim/persistence.js';

let failures = 0;
function check(name, cond, detail = '') {
  const ok = !!cond;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

// Drive a single day to completion headlessly; returns the DAY_END report.
function runDay(state, { seed = 12345 } = {}) {
  const bus = new EventBus();
  let report = null;
  bus.on(Events.DAY_END, (e) => { report = e.report ?? e; });
  const bd = new BusinessDay(state, bus);
  state.speed = 1;
  bd.open();
  const maxSteps = Math.ceil(DAY_REAL_SECONDS / FIXED_DT) + 600; // safety margin
  let steps = 0;
  while (state.phase === 'OPEN' && steps++ < maxSteps) bd.step(FIXED_DT);
  return { report, bd, steps };
}

function freshState(seed, mutate) {
  const state = new GameState(mulberry32(seed));
  initWeather(state);
  // deterministic conditions: Suburbs, sunny, 26C, an ordinary news day
  state.weather = { key: 'SUNNY', temp: 26 };
  state.news = { key: 'quiet', text: 'A quiet, ordinary day in town.', trafficMult: 1.0, patienceBonus: 0, positive: false };
  state.currentLocation = 'suburbs';
  if (mutate) mutate(state);
  return state;
}

console.log('\n=== module load & contract conformance ===');
try {
  const s = freshState(1);
  check('GameState constructs with expected fields',
    s.cash != null && s.inv && s.recipe && s.locationRep && s.locationRep.suburbs &&
    typeof s.derived === 'function' && typeof s.advanceDay === 'function' &&
    typeof s.buyBulk === 'function' && typeof s.netWorth === 'function');
  const d = s.derived();
  check('derived() returns serveRate/brewTime/patience',
    d && d.serveRate > 0 && d.brewTime > 0 && d.patience >= 1,
    `serveRate=${d.serveRate?.toFixed?.(2)} brewTime=${d.brewTime} patience=${d.patience}`);
  check('rep() both stocks start at 50', s.rep().satisfaction === 50 && s.rep().popularity === 50);
} catch (err) {
  check('sim modules import & GameState basic API', false, String(err && err.stack || err));
}

console.log('\n=== Day-1 solvability (Suburbs, Sunny 26C, Flyers) ===');
try {
  const state = freshState(777, (s) => {
    s.setRecipe({ lemons: 7, sugar: 4, ice: 4 });
    s.setPrice(0.90);
    s.setAd('ad1'); // Flyers $3
    s.buyBulk('lemon', 1); // 24 @ $7.20
    s.buyBulk('sugar', 0); // 12 @ $4.80
    s.buyBulk('ice', 1);   // 200 @ $3.00
    s.buyBulk('cup', 0);   // 75 @ $1.00
  });
  const cashBefore = state.cash;
  check('Day-1 restock leaves a small buffer (>=0)', cashBefore >= 0, `cash after buying = $${cashBefore.toFixed(2)}`);
  const { report } = runDay(state);
  check('Day-1 produced an end-of-day report', !!report);
  if (report) {
    console.log(`      sold=${report.served} revenue=$${report.revenue?.toFixed(2)} profit=$${report.profit?.toFixed(2)} sat=${report.satisfaction?.toFixed?.(1)}`);
    check('Day-1 sold a sensible number of glasses (12..40)', report.served >= 12 && report.served <= 40, `served=${report.served}`);
    check('Day-1 is profitable (accounting profit > 0)', report.profit > 0, `profit=$${report.profit?.toFixed(2)}`);
    check('Day-1 satisfaction rose above start (perfect recipe + fair price)', report.satisfaction > 50, `sat=${report.satisfaction?.toFixed?.(1)}`);
  }
} catch (err) {
  check('Day-1 simulation ran', false, String(err && err.stack || err));
}

console.log('\n=== price sweep: interior optimum (unconstrained stock & throughput) ===');
try {
  const prices = [0.40, 0.60, 0.80, 0.90, 1.00, 1.20, 1.50, 2.00];
  const profits = [];
  for (const p of prices) {
    const state = freshState(424242, (s) => {
      // remove stock + throughput + melt constraints so only price->demand matters.
      // NOTE: no cashier — its $20/day wage is a real cost; base throughput already
      // covers this demand, so adding it would just distort the profit magnitude.
      s.upgrades.add('iceomatic'); s.upgrades.add('take2'); s.upgrades.add('standLemon'); s.upgrades.add('register');
      s.lemonBatches = [{ qty: 999999, dayBought: 1 }];
      s.sugarBatches = [{ qty: 999999, dayBought: 1 }];
      s.syncInv();
      s.inv.ice = 999999; s.inv.cups = 999999;
      s.setRecipe({ lemons: 7, sugar: 4, ice: 4 });
      s.setAd('ad0');
      s.setPrice(p);
    });
    const { report } = runDay(state);
    profits.push(report ? report.profit : NaN);
    console.log(`      P=$${p.toFixed(2)}  sold=${report?.served}  profit=$${report?.profit?.toFixed(2)}`);
  }
  let best = 0;
  for (let i = 1; i < profits.length; i++) if (profits[i] > profits[best]) best = i;
  check('optimum is INTERIOR (not the cheapest, not the priciest)', best > 0 && best < prices.length - 1, `best price=$${prices[best].toFixed(2)}`);
  check('optimum profit clearly beats the bargain price', profits[best] > profits[0] * 1.5, `peak=$${profits[best]?.toFixed(2)} vs $0.40=$${profits[0]?.toFixed(2)}`);
  check('optimum profit clearly beats the gouge price', profits[best] > profits[profits.length - 1] * 1.5, `peak=$${profits[best]?.toFixed(2)} vs $2.00=$${profits[profits.length - 1]?.toFixed(2)}`);
} catch (err) {
  check('price sweep ran', false, String(err && err.stack || err));
}

console.log('\n=== multi-day stability (10 days of reasonable play) ===');
function openAndRun(bd, state) {
  bd.open();
  const maxSteps = Math.ceil(DAY_REAL_SECONDS / FIXED_DT) + 600;
  let steps = 0;
  while (state.phase === 'OPEN' && steps++ < maxSteps) bd.step(FIXED_DT);
}
try {
  const state = freshState(9001, (s) => { s.setRecipe({ lemons: 7, sugar: 4, ice: 4 }); s.setPrice(0.90); });
  const bus = new EventBus();
  const bd = new BusinessDay(state, bus);
  state.speed = 1;
  for (let day = 0; day < 10; day++) {
    // simple heuristic restock each morning (recipe ideal ice tracks temperature)
    while (state.cash > 8 && state.inv.sugar < 40) if (!state.buyBulk('sugar', 1).ok) break;
    while (state.cash > 8 && state.inv.lemons < 60) if (!state.buyBulk('lemon', 1).ok) break;
    while (state.cash > 5 && state.inv.ice < 250) if (!state.buyBulk('ice', 1).ok) break;
    while (state.cash > 4 && state.inv.cups < 200) if (!state.buyBulk('cup', 1).ok) break;
    openAndRun(bd, state);
    if (day < 9) bd.startNewDay();
  }
  check('survived 10 days without crashing & ended with positive cash', state.cash > 0,
    `day=${state.day} cash=$${state.cash.toFixed(2)} netWorth=$${state.netWorth().toFixed(2)}`);
} catch (err) {
  check('multi-day run', false, String(err && err.stack || err));
}

console.log('\n=== difficulty (Easy / Normal / Hard) ===');
try {
  // setDifficulty seeds starting cash from the mode. Easy gives the most runway;
  // Hard's start is deliberately NOT the lowest (a coin-flip day-1 death isn't
  // fun) — its difficulty comes from the ongoing demand/willingness/rent/melt
  // multipliers, which ARE strictly ordered easy > normal > hard.
  const e = new GameState(mulberry32(5)); e.setDifficulty('easy');
  const n = new GameState(mulberry32(5)); n.setDifficulty('normal');
  const h = new GameState(mulberry32(5)); h.setDifficulty('hard');
  check('Easy starts with the most cash', e.cash > n.cash && e.cash > h.cash,
    `easy=$${e.cash} normal=$${n.cash} hard=$${h.cash}`);
  check('difficulty multipliers ordered easy > normal > hard',
    e.diff().demandMult > n.diff().demandMult && n.diff().demandMult > h.diff().demandMult &&
    e.diff().wtpMult > n.diff().wtpMult && n.diff().wtpMult >= h.diff().wtpMult &&
    e.diff().rentMult < n.diff().rentMult && n.diff().rentMult < h.diff().rentMult);
  check('unknown difficulty falls back to a valid mode',
    (() => { const s = new GameState(mulberry32(1)); s.setDifficulty('bogus'); return s.diff() && s.cash > 0; })());

  // Same fixed scenario should be more profitable on Easy than on Hard (demand +,
  // willingness +, rent -). Stock realistically (no over-bought ice to dump) and
  // pick a sensible price so the difficulty deltas, not artifacts, dominate.
  function profitUnder(diffKey) {
    const s = freshState(31337, (st) => {
      st.setDifficulty(diffKey);
      st.unlockedLocations.add('downtown'); st.currentLocation = 'downtown';
      st.rep().satisfaction = 70; st.rep().popularity = 70;
      st.setRecipe({ lemons: 7, sugar: 4, ice: 4 }); st.setPrice(1.6);
      st.cash = 5000; // remove the cash constraint so we isolate demand/rent
      st.lemonBatches = [{ qty: 400, dayBought: 1 }]; st.sugarBatches = [{ qty: 240, dayBought: 1 }]; st.syncInv();
      st.inv.ice = 400; st.inv.cups = 400;
    });
    return runDay(s).report.profit;
  }
  const pe = profitUnder('easy'), ph = profitUnder('hard');
  check('Easy day out-earns Hard day on the same scenario', pe > ph, `easy=$${pe.toFixed(2)} hard=$${ph.toFixed(2)}`);
} catch (err) {
  check('difficulty checks ran', false, String(err && err.stack || err));
}

console.log('\n=== save round-trip (serialize -> JSON -> parse -> applySave) ===');
try {
  // Build a heavily-mutated state so the round-trip touches EVERY persistent field.
  // (Pure Node — no browser, no localStorage; persistence.js is headless by design.)
  const orig = new GameState(mulberry32(424242));
  initWeather(orig); // seed today's weather/forecast/news so those fields are non-trivial

  // Broadly mutate the storefront, inventory, progression and bookkeeping.
  orig.buyBulk('lemon', 1); // dated FIFO batch
  orig.buyBulk('sugar', 0);
  orig.buyBulk('ice', 1);
  orig.buyBulk('cup', 0);
  orig.setRecipe({ lemons: 8, sugar: 3, ice: 5 });
  orig.setPrice(1.25);
  orig.setAd('ad2');
  orig.setStaff('cashier', true);
  orig.setStaff('clown', true);
  orig.cash += 1000; // top up so the two upgrade purchases below actually succeed
  orig.buyUpgrade('juicer1');
  orig.buyUpgrade('canopy');
  orig.pitcher.glassesLeft = 5; // pitcher carries across days (persisted)

  // Unlock a location, THEN relocate (relocate does NOT auto-unlock — see
  // GameState.relocate: it only sets currentLocation + resets that loc's rep).
  orig.unlockedLocations.add('downtown');
  orig.relocate('downtown');
  // Make the active location's rep distinct from the 20-floor so equality is meaningful.
  orig.rep().satisfaction = 63;
  orig.rep().popularity = 47;

  orig.stadiumProfitableDays = 3;
  orig.milestonesHit.add(300);
  orig.milestonesHit.add(1500);
  orig.won = true;
  orig.day = 7;
  orig.phase = 'REPORT';
  orig.difficulty = 'hard'; // set directly (not setDifficulty) so the cash above is preserved

  // serialize -> JSON string -> parse -> applySave into a FRESH state.
  const snapshot = JSON.parse(JSON.stringify(serializeState(orig)));
  const restored = new GameState(mulberry32(1)); // different seed: rng is intentionally NOT persisted
  const applied = applySave(restored, snapshot);
  check('applySave accepts a valid snapshot', applied === true);

  // --- assert deep equality of EVERY persistent field --------------------
  check('round-trip: cash', restored.cash === orig.cash, `${restored.cash} vs ${orig.cash}`);
  check('round-trip: difficulty', restored.difficulty === orig.difficulty, `${restored.difficulty} vs ${orig.difficulty}`);
  check('round-trip: day', restored.day === orig.day, `${restored.day} vs ${orig.day}`);
  check('round-trip: price', restored.price === orig.price, `${restored.price} vs ${orig.price}`);
  check('round-trip: phase', restored.phase === orig.phase, `${restored.phase} vs ${orig.phase}`);
  check('round-trip: won', restored.won === orig.won);
  check('round-trip: adTier', restored.adTier === orig.adTier, `${restored.adTier} vs ${orig.adTier}`);
  check('round-trip: stadiumProfitableDays',
    restored.stadiumProfitableDays === orig.stadiumProfitableDays);

  const sameObj = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check('round-trip: recipe', sameObj(restored.recipe, orig.recipe),
    `${JSON.stringify(restored.recipe)} vs ${JSON.stringify(orig.recipe)}`);
  check('round-trip: staff', sameObj(restored.staff, orig.staff),
    `${JSON.stringify(restored.staff)} vs ${JSON.stringify(orig.staff)}`);
  check('round-trip: inv', sameObj(restored.inv, orig.inv),
    `${JSON.stringify(restored.inv)} vs ${JSON.stringify(orig.inv)}`);
  check('round-trip: lemonBatches', sameObj(restored.lemonBatches, orig.lemonBatches),
    `${JSON.stringify(restored.lemonBatches)} vs ${JSON.stringify(orig.lemonBatches)}`);
  check('round-trip: sugarBatches', sameObj(restored.sugarBatches, orig.sugarBatches),
    `${JSON.stringify(restored.sugarBatches)} vs ${JSON.stringify(orig.sugarBatches)}`);
  check('round-trip: pitcher', sameObj(restored.pitcher, orig.pitcher),
    `${JSON.stringify(restored.pitcher)} vs ${JSON.stringify(orig.pitcher)}`);

  // Sets compared as sorted arrays.
  const sameSet = (a, b) => sameObj([...a].sort(), [...b].sort());
  check('round-trip: upgrades (Set)', sameSet(restored.upgrades, orig.upgrades),
    `${JSON.stringify([...restored.upgrades])} vs ${JSON.stringify([...orig.upgrades])}`);
  check('round-trip: unlockedLocations (Set)',
    sameSet(restored.unlockedLocations, orig.unlockedLocations),
    `${JSON.stringify([...restored.unlockedLocations])} vs ${JSON.stringify([...orig.unlockedLocations])}`);
  check('round-trip: milestonesHit (Set<number>)',
    sameSet(restored.milestonesHit, orig.milestonesHit),
    `${JSON.stringify([...restored.milestonesHit])} vs ${JSON.stringify([...orig.milestonesHit])}`);

  check('round-trip: currentLocation', restored.currentLocation === orig.currentLocation,
    `${restored.currentLocation} vs ${orig.currentLocation}`);
  check('round-trip: locationRep', sameObj(restored.locationRep, orig.locationRep),
    `${JSON.stringify(restored.locationRep)} vs ${JSON.stringify(orig.locationRep)}`);

  check('round-trip: weather', sameObj(restored.weather, orig.weather),
    `${JSON.stringify(restored.weather)} vs ${JSON.stringify(orig.weather)}`);
  check('round-trip: forecastTrue', sameObj(restored.forecastTrue, orig.forecastTrue));
  check('round-trip: forecastShown', sameObj(restored.forecastShown, orig.forecastShown));
  check('round-trip: news', sameObj(restored.news, orig.news),
    `${JSON.stringify(restored.news)} vs ${JSON.stringify(orig.news)}`);

  // --- isContinuable semantics ------------------------------------------
  // The REPORT snapshot above represents a finished day -> continuable.
  check('isContinuable true for a REPORT snapshot', isContinuable(snapshot) === true);

  // A day>1 MORNING snapshot is also continuable (at least one day done).
  const dayN = new GameState(mulberry32(2));
  initWeather(dayN);
  dayN.day = 4;
  dayN.phase = 'MORNING';
  check('isContinuable true for a day>1 MORNING snapshot',
    isContinuable(serializeState(dayN)) === true);

  // A brand-new day-1 MORNING snapshot is NOT continuable (first-run player).
  const fresh = new GameState(mulberry32(3));
  initWeather(fresh);
  const freshSnap = serializeState(fresh);
  check('isContinuable false for a fresh day-1 MORNING snapshot',
    isContinuable(freshSnap) === false, `day=${freshSnap.day} phase=${freshSnap.phase}`);

  // --- applySave rejection paths (must return false AND mutate nothing) --
  // Version mismatch: clone the valid snapshot with a bumped version.
  const badVersion = { ...JSON.parse(JSON.stringify(freshSnap)), v: SAVE_VERSION + 1 };
  const target = new GameState(mulberry32(99));
  const cashBefore = target.cash;
  const dayBefore = target.day;
  const okVer = applySave(target, badVersion);
  check('applySave rejects a version-mismatched snapshot (returns false)', okVer === false);
  check('applySave did not mutate on version mismatch',
    target.cash === cashBefore && target.day === dayBefore);

  // Null snapshot: returns false, no mutation.
  const okNull = applySave(target, null);
  check('applySave rejects a null snapshot (returns false)', okNull === false);
  check('applySave did not mutate on null',
    target.cash === cashBefore && target.day === dayBefore);
} catch (err) {
  check('save round-trip ran', false, String(err && err.stack || err));
}

console.log(`\n${failures === 0 ? '✅ ALL CHECKS PASSED' : `❌ ${failures} CHECK(S) FAILED`}\n`);
process.exit(failures === 0 ? 0 : 1);
