// balance-probe.mjs — deep economic instrumentation of the live sim, used to
// drive balance decisions. Pure Node, imports the real sim modules (same as
// headless.mjs) so every number reflects exactly what the game does today.
//
// Run: node tools/balance-probe.mjs
//
// Sections:
//   1) ICE economics — where 500 ice actually goes on a hot vs cool day.
//   2) Per-location steady-state profit (near-optimal play, weather-averaged).
//   3) Progression timeline — a "smart greedy" player from day 1: net worth
//      ramp, days-to-unlock, days-to-win, across many seeds.
//   4) Losability — a careless player + bad-weather streaks: do they decline?
//   5) Upgrade & staff & ad ROI — marginal profit/day and payback days.

import { mulberry32 } from '../src/sim/rng.js';
import { GameState } from '../src/sim/GameState.js';
import { BusinessDay } from '../src/sim/BusinessDay.js';
import { EventBus, Events } from '../src/sim/EventBus.js';
import { initWeather } from '../src/sim/weather.js';
import { FIXED_DT, DAY_REAL_SECONDS,
  WEATHER, WEATHER_BY_KEY, LOCATIONS, LOCATION_BY_KEY, AD_TIERS, AD_BY_KEY,
  STAFF, UPGRADES, UPGRADE_BY_KEY, ICE_PER_GLASS, GLASSES_PER_PITCHER,
  BULK_TIERS, WIN_NET_WORTH, STADIUM_WIN_DAYS, ICE_MELT_BASE } from '../src/sim/balance.js';
import { recipeScore, idealIce, costPerGlass } from '../src/sim/recipe.js';
import { willingness, priceFactor, nDay } from '../src/sim/demand.js';

const f = (n, d = 2) => (Number(n) || 0).toFixed(d);
const cToF = (c) => Math.round(c * 9 / 5 + 32);
const DIFF = process.env.DIFF || 'normal'; // 'easy' | 'normal' | 'hard'
console.log(`\n==================== DIFFICULTY: ${DIFF.toUpperCase()} ====================`);

// ---- generic day runner with optional per-served instrumentation ----------
function runDay(state, { onServed } = {}) {
  const bus = new EventBus();
  let report = null;
  bus.on(Events.DAY_END, (e) => { report = e.report ?? e; });
  if (onServed) bus.on(Events.CUSTOMER_SERVED, onServed);
  const bd = new BusinessDay(state, bus);
  state.speed = 1;
  bd.open();
  const maxSteps = Math.ceil(DAY_REAL_SECONDS / FIXED_DT) + 800;
  let steps = 0;
  while (state.phase === 'OPEN' && steps++ < maxSteps) bd.step(FIXED_DT);
  return { report, bd };
}

function fresh(seed, mutate) {
  const s = new GameState(mulberry32(seed));
  s.setDifficulty(DIFF); // sets difficulty + startCash; scenario mutate may override cash after
  initWeather(s);
  if (mutate) mutate(s);
  return s;
}

// near-optimal recipe for a temp: lemons/sugar at ideal, ice at idealIce(temp)
function bestRecipe(temp) {
  return { lemons: 7, sugar: 4, ice: idealIce(temp) };
}

// crude price optimizer: scan prices, return the one maximizing expected
// served*margin under the day's willingness (ignores throughput/stock limits —
// it's a planning heuristic, the sim still applies real constraints).
function bestPrice(state) {
  const W = willingness(state, state.weather);
  const cost = costPerGlass(bestRecipe(state.weather.temp));
  let best = 0.5, bestVal = -Infinity;
  for (let p = 0.4; p <= 6; p += 0.05) {
    const accept = priceFactor(p, W);
    const val = accept * (p - cost);
    if (val > bestVal) { bestVal = val; best = p; }
  }
  return Math.round(best * 20) / 20;
}

// Stock up to cover an expected number of glasses G (with a little slack), at
// the cheapest per-unit bulk tier, without exceeding cash. ice is bought to
// EXACTLY what's needed (over-buy is punished by overnight dump). A competent
// player never over-commits cash: G is clamped to what (cash - reserve) can
// actually buy, so an under-funded morning stocks a smaller-but-balanced day
// instead of blowing the whole bankroll on lemons and opening with no cups.
function stockFor(state, G, { iceSlack = 1.0, reserve = 3 } = {}) {
  const perGlass = costPerGlass(state.recipe);
  const affordable = Math.max(0, Math.floor((state.cash - reserve) / (perGlass * 1.2)));
  G = Math.max(0, Math.min(G, affordable));
  const r = state.recipe;
  const pitchers = Math.ceil(G / GLASSES_PER_PITCHER);
  const needLemon = pitchers * r.lemons;
  const needSugar = pitchers * r.sugar;
  const needIce = Math.ceil((pitchers * r.ice + G * ICE_PER_GLASS) * iceSlack);
  const needCup = G;
  // Buy cheap essentials FIRST (cups, then ice) so a tight budget never leaves
  // the stand unable to serve — a balanced partial stock beats a pile of lemons
  // and no cups. Lemons/sugar last, with whatever budget remains.
  buyUpTo(state, 'cup', 'cups', needCup);
  buyUpTo(state, 'ice', 'ice', needIce);
  buyUpTo(state, 'sugar', 'sugar', needSugar);
  buyUpTo(state, 'lemon', 'lemons', needLemon);
}
function buyUpTo(state, bulkKey, invKey, target) {
  // Buy toward `target` like a competent player: when the remaining need is
  // small, use the smallest tier that covers it (avoid gross overshoot that
  // wastes cash); when the need is large, use the cheapest-per-unit affordable
  // tier for bulk efficiency. Stops on can't-afford or storage cap.
  const tiers = BULK_TIERS[bulkKey];
  let guard = 0;
  while ((state.inv[invKey] ?? 0) < target && guard++ < 400) {
    const need = target - (state.inv[invKey] ?? 0);
    // candidate tiers we can afford
    const affordable = tiers.map((t, i) => ({ ...t, i })).filter((t) => t.price <= state.cash);
    if (affordable.length === 0) break;
    let pick;
    // smallest tier that covers the remaining need, if any is affordable
    const covers = affordable.filter((t) => t.qty >= need).sort((a, b) => a.qty - b.qty);
    if (covers.length) {
      pick = covers[0].i;
    } else {
      // need exceeds every affordable tier: take the cheapest-per-unit affordable
      pick = affordable.sort((a, b) => a.price / a.qty - b.price / b.qty)[0].i;
    }
    const res = state.buyBulk(bulkKey, pick);
    if (!res.ok) break; // cap reached or unexpected refusal
  }
}

// expected glasses we can hope to SELL in a day = min(demand, throughput cap)
function expectedSellable(state) {
  const d = state.derived();
  const W = willingness(state, state.weather);
  const accept = priceFactor(state.price, W) * (0.4 + 0.6 * recipeScore(state.recipe, state.weather.temp));
  const demand = nDay(state, state.weather) * accept;
  const throughput = d.serveRate * 540; // glasses/min * open minutes (upper bound)
  return Math.min(demand, throughput);
}

// =====================================================================
console.log('\n############ 1) ICE ECONOMICS ############');
console.log(`ICE_PER_GLASS=${ICE_PER_GLASS} (serving)  recipe.ice default=4 (mix, /${GLASSES_PER_PITCHER} glasses)  ICE_MELT_BASE=${ICE_MELT_BASE}`);
for (const scen of [
  { label: 'HOT day  (Downtown, Sunny&Hot 34C/93F)', loc: 'downtown', key: 'SUNNY_HOT', temp: 34, price: 2.2 },
  { label: 'COOL day (Downtown, Cloudy 15C/59F)',    loc: 'downtown', key: 'CLOUDY',    temp: 15, price: 1.6 },
]) {
  const s = fresh(42, (st) => {
    st.unlockedLocations.add('downtown'); st.currentLocation = 'downtown';
    st.weather = { key: scen.key, temp: scen.temp };
    st.news = { key: 'quiet', text: '', trafficMult: 1, patienceBonus: 0, positive: false };
    st.setRecipe(bestRecipe(scen.temp));
    st.setPrice(scen.price);
    st.cash = 10000;
    st.inv.ice = 500; st.inv.cups = 5000;
    st.lemonBatches = [{ qty: 99999, dayBought: 1 }]; st.sugarBatches = [{ qty: 99999, dayBought: 1 }]; st.syncInv();
  });
  const iceStart = s.inv.ice;
  let served = 0;
  const { report } = runDay(s, { onServed: () => { served++; } });
  const meltRate = ICE_MELT_BASE * Math.max(0, (scen.temp - 10) / 10);
  const melted = meltRate * 540;
  const servingIce = served * ICE_PER_GLASS;
  const dumped = report.spoilage.ice / 0.010; // cubes (UNIT_COST.ice=0.010)
  console.log(`\n  ${scen.label}`);
  console.log(`    recipe ice/pitcher=${s.recipe.ice}  idealIce=${idealIce(scen.temp)}  price=$${scen.price}`);
  console.log(`    served=${served} glasses  (demand was not the binding limit if stock huge)`);
  console.log(`    serving ice used ~= ${f(servingIce,0)}   melt over full day ~= ${f(melted,0)}   leftover DUMPED at close = ${f(dumped,0)}`);
  console.log(`    => 500 ice would cover ~${Math.floor(500 / (ICE_PER_GLASS + s.recipe.ice / GLASSES_PER_PITCHER))} glasses of *serving+mix*, before melt`);
}

// =====================================================================
console.log('\n\n############ 2) PER-LOCATION STEADY-STATE PROFIT (near-optimal, weather-averaged) ############');
for (const loc of LOCATIONS) {
  let sum = 0, n = 0, neg = 0;
  const perWeather = {};
  for (const w of WEATHER) {
    let wp = 0, wn = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const temp = Math.round((w.tempMin + w.tempMax) / 2);
      const s = fresh(seed * 31 + 7, (st) => {
        st.unlockedLocations.add(loc.key); st.currentLocation = loc.key;
        st.weather = { key: w.key, temp };
        st.news = { key: 'quiet', text: '', trafficMult: 1, patienceBonus: 0, positive: false };
        st.rep().satisfaction = 70; st.rep().popularity = 70; // established stand
        st.setRecipe(bestRecipe(temp));
        st.setPrice(0); // set after we know recipe
        st.cash = 5000;
      });
      s.setPrice(bestPrice(s));
      // hire a cashier downtown+ (throughput) ; ad tier scales with location
      if (loc.key !== 'suburbs') s.setStaff('cashier', true);
      s.setAd(loc.key === 'suburbs' ? 'ad1' : loc.key === 'downtown' ? 'ad2' : 'ad3');
      const G = Math.ceil(expectedSellable(s) * 1.05);
      stockFor(s, G);
      const { report } = runDay(s);
      sum += report.profit; n++; wp += report.profit; wn++;
      if (report.profit < 0) neg++;
    }
    perWeather[w.key] = wp / wn;
  }
  const rentLine = `rent $${LOCATION_BY_KEY[loc.key].rent}/day, traffic ${loc.baseTraffic}`;
  console.log(`\n  ${loc.label.padEnd(10)} (${rentLine})`);
  console.log(`    avg profit/day = $${f(sum / n)}   (loss days: ${neg}/${n})`);
  console.log('    by weather: ' + WEATHER.map(w => `${w.key}=$${f(perWeather[w.key],1)}`).join('  '));
}

// =====================================================================
console.log('\n\n############ 3) PROGRESSION — smart-greedy player from Day 1 ############');
function smartGreedy(seed, maxDays = 120) {
  const s = fresh(seed);
  const bus = new EventBus();
  const bd = new BusinessDay(s, bus);
  const unlockDay = {}; let winDay = null;
  // A weather buffer that scales with rent: never spend the bankroll down past
  // what it takes to absorb a couple of bad-weather days at the current venue.
  const order = ['suburbs', 'downtown', 'oldsquare', 'stadium'];
  for (let day = 0; day < maxDays && !winDay; day++) {
    const loc0 = LOCATION_BY_KEY[s.currentLocation];
    const buffer = 80 + loc0.rent * 4;

    // Relocate UP at most one tier at a time, and only when net worth clearly
    // clears the next tier's gate with room to eat the rep-rebuild days. A real
    // player commits to a move; they don't thrash back and forth.
    const idx = order.indexOf(s.currentLocation);
    const nextKey = order[idx + 1];
    if (nextKey) {
      const next = LOCATION_BY_KEY[nextKey];
      if (s.unlockedLocations.has(nextKey) && s.cash > buffer + next.rent * 6) {
        s.relocate(nextKey);
      }
    }

    // Buy upgrades in priority order (stand upgrades first — they lift the real
    // ceiling — then throughput/quality), always keeping the weather buffer.
    const wishlist = ['standClassic','register','juicer2','iceomatic','fridge','canopy','standLemon','take2'];
    for (const key of wishlist) {
      if (!s.has(key) && s.cash - UPGRADE_BY_KEY[key].cost > buffer) s.buyUpgrade(key);
    }

    // recipe + price + staff + ad
    s.setRecipe(bestRecipe(s.weather.temp));
    s.setPrice(bestPrice(s));
    const loc = s.currentLocation;
    // Hire a cashier only at busy venues before a big stand serve-bonus exists.
    s.setStaff('cashier', (loc === 'downtown' || loc === 'oldsquare') && !s.has('standLemon'));
    s.setStaff('clown', loc === 'stadium' || loc === 'oldsquare'); // patience for big lines
    // Don't pour money into advertising a washout: skip ads (and the cashier) on
    // low-traffic rain/storm days — a competent player reads the forecast.
    const badWx = s.weather.key === 'RAIN' || s.weather.key === 'STORM';
    if (badWx) { s.setStaff('cashier', false); s.setStaff('clown', false); s.setAd('ad0'); }
    else s.setAd(loc === 'suburbs' ? 'ad1' : loc === 'downtown' ? 'ad2' : loc === 'oldsquare' ? 'ad3' : 'ad4');

    // Stock the expected day (expectedSellable already prevents over-buying);
    // keep only a tiny cash reserve — the weather buffer above gates the big,
    // optional spends (upgrades / relocation), not the daily stock you need to
    // earn at all.
    const G = Math.ceil(expectedSellable(s) * 1.05);
    const cashBeforeStock = s.cash;
    // Reserve enough to actually OPEN: open() refuses (and silently wastes the
    // day) if cash can't cover rent+wages+ad. A competent player always keeps
    // that much back.
    const overhead = LOCATION_BY_KEY[loc].rent * s.diff().rentMult +
      (s.staff.cashier ? STAFF.cashier.wage : 0) + (s.staff.clown ? STAFF.clown.wage : 0) +
      AD_BY_KEY[s.adTier].cost;
    stockFor(s, G, { reserve: overhead + 5 });

    // run the day
    const cashAfterStock = s.cash; // cash once the morning's buys are done, before sales
    state_run(bd, s);

    const nw = s.netWorth();
    if (process.env.TRACE && seed === Number(process.env.TRACE)) {
      const t = s.today;
      const spoil = t.spoilage.ice + t.spoilage.lemon + t.spoilage.sugar + t.spoilage.pitcher;
      console.log(`    d${String(s.day).padStart(3)} ${s.currentLocation.padEnd(9)} ${s.weather.key.padEnd(10)} ${String(s.weather.temp).padStart(2)}C  cash $${f(s.cash,0).padStart(6)} nw $${f(nw,0).padStart(6)}  | sold ${String(t.served).padStart(3)} rev $${f(t.revenue,0).padStart(4)} stockSpend $${f(cashBeforeStock - cashAfterStock,0).padStart(4)} cogs $${f(t.cogs,0)} spoil $${f(spoil,0)} ad $${f(t.adSpend,0)}`);
    }
    for (const l of LOCATIONS) if (nw >= l.unlockNetWorth && !(l.key in unlockDay)) unlockDay[l.key] = s.day;
    if (s.won) winDay = s.day;
    if (s.phase === 'REPORT' && day < maxDays - 1) bd.startNewDay();
    // bankruptcy check: can't afford to meaningfully restock
    if (s.cash < 5) { return { bankrupt: true, day: s.day, netWorth: nw, unlockDay, winDay }; }
  }
  return { bankrupt: false, day: s.day, netWorth: s.netWorth(), unlockDay, winDay };
}
function state_run(bd, s) {
  bd.open();
  const maxSteps = Math.ceil(DAY_REAL_SECONDS / FIXED_DT) + 800;
  let steps = 0;
  while (s.phase === 'OPEN' && steps++ < maxSteps) bd.step(FIXED_DT);
}
{
  const results = [];
  for (let seed = 1; seed <= 12; seed++) results.push(smartGreedy(seed));
  const wins = results.filter(r => r.winDay);
  const bankrupts = results.filter(r => r.bankrupt);
  const avg = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : NaN;
  console.log(`  seeds=${results.length}  wins=${wins.length}  bankrupts=${bankrupts.length}`);
  console.log(`  days to WIN ($${WIN_NET_WORTH} + ${STADIUM_WIN_DAYS} stadium days): ` +
    (wins.length ? `min=${Math.min(...wins.map(w=>w.winDay))} avg=${f(avg(wins.map(w=>w.winDay)),0)} max=${Math.max(...wins.map(w=>w.winDay))}` : 'NONE within 120 days'));
  for (const key of ['downtown','oldsquare','stadium']) {
    const ds = results.map(r => r.unlockDay[key]).filter(Boolean);
    console.log(`  unlock ${key.padEnd(9)}: ` + (ds.length ? `avg day ${f(avg(ds),0)} (min ${Math.min(...ds)}, max ${Math.max(...ds)})` : 'never'));
  }
  console.log(`  net worth at day ${results[0].day} (seed1): $${f(results[0].netWorth)}`);
}

// =====================================================================
console.log('\n\n############ 4) LOSABILITY — careless player & bad weather ############');
{
  // careless: over-buys ice to 500 daily, mediocre recipe, slightly high price, no ads
  function careless(seed, maxDays = 20) {
    const s = fresh(seed);
    const bus = new EventBus(); const bd = new BusinessDay(s, bus);
    let minCash = s.cash;
    for (let day = 0; day < maxDays; day++) {
      s.setRecipe({ lemons: 7, sugar: 4, ice: 4 }); // fixed, ignores temp
      s.setPrice(2.0); // greedy
      buyUpTo(s, 'lemon', 'lemons', 60); buyUpTo(s, 'sugar', 'sugar', 40);
      buyUpTo(s, 'ice', 'ice', 500); buyUpTo(s, 'cup', 'cups', 200); // over-buy ice
      state_run(bd, s);
      minCash = Math.min(minCash, s.cash);
      if (s.cash < 5) return { broke: true, day: s.day, netWorth: s.netWorth() };
      if (day < maxDays - 1) bd.startNewDay();
    }
    return { broke: false, day: s.day, netWorth: s.netWorth(), minCash };
  }
  let broke = 0; const ends = [];
  for (let seed = 1; seed <= 12; seed++) { const r = careless(seed); if (r.broke) broke++; ends.push(r.netWorth); }
  console.log(`  careless player (over-buys 500 ice/day, ignores temp, price $2.00, no ads):`);
  console.log(`    went broke: ${broke}/12   end net worth: ${ends.map(e=>'$'+f(e,0)).join(' ')}`);
}

// =====================================================================
console.log('\n\n############ 5) UPGRADE / STAFF / AD ROI (marginal profit-per-day & payback) ############');
function profitWith(loc, temp, key, mutate, baseMutate) {
  let sum = 0, n = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const s = fresh(seed * 17 + 3, (st) => {
      st.unlockedLocations.add(loc); st.currentLocation = loc;
      st.weather = { key: WEATHER_BY_KEY[guessWeatherForTemp(temp)].key, temp };
      st.news = { key: 'quiet', text: '', trafficMult: 1, patienceBonus: 0, positive: false };
      st.rep().satisfaction = 70; st.rep().popularity = 70;
      st.setRecipe(bestRecipe(temp)); st.cash = 5000;
      if (baseMutate) baseMutate(st); // context shared by baseline AND the tested item
    });
    s.setPrice(bestPrice(s));
    if (mutate) mutate(s);
    const G = Math.ceil(expectedSellable(s) * 1.1);
    stockFor(s, G, { reserve: 0 }); // cash-rich context: stock the full expected day
    const { report } = runDay(s);
    sum += report.profit; n++;
  }
  return sum / n;
}
function guessWeatherForTemp(temp) {
  let best = WEATHER[0];
  for (const w of WEATHER) if (temp >= w.tempMin && temp <= w.tempMax) best = w;
  return best.key;
}
// Two contexts: (a) the storage-capped mid-game (no stand upgrade) where the
// stand upgrade should dominate, and (b) the post-stand-upgrade Stadium where
// storage no longer binds, so throughput (cashier/register/juicer) and demand
// (ads) finally become the constraint and should pay off.
function roiPanel(title, loc, temp, baseMutate, items) {
  const base = profitWith(loc, temp, 'base', null, baseMutate);
  console.log(`\n  ${title}\n  baseline: $${f(base)}/day`);
  for (const [label, mut, cost, kind] of items) {
    const p = profitWith(loc, temp, label, mut, baseMutate);
    const delta = p - base;
    let verdict;
    if (kind === 'one-time') verdict = delta > 0 ? `${f(cost / delta, 1)} days payback` : 'NEVER pays back';
    else verdict = delta > 0 ? `WORTH IT (net +$${f(delta)}/day after cost)` : `not worth it here (net $${f(delta)}/day)`;
    console.log(`    ${label.padEnd(28)} -> $${f(p)}/day  (Δ ${delta>=0?'+':''}$${f(delta)})  ${verdict}`);
  }
}
roiPanel('(a) Mid-game @ Downtown 33C, base storage (no stand upgrade)', 'downtown', 33, null, [
  ['Ad: Newspaper $8', (s) => s.setAd('ad2'), 8, 'cost/day'],
  ['Cashier $20', (s) => s.setStaff('cashier', true), 20, 'wage/day'],
  ['Upgrade: standClassic $449.99', (s) => s.upgrades.add('standClassic'), 449.99, 'one-time'],
  ['Upgrade: Register $249.99', (s) => s.upgrades.add('register'), 249.99, 'one-time'],
]);
roiPanel('(b) Endgame @ Stadium 33C, Lemon Stand owned (storage ample)', 'stadium', 33,
  (s) => { s.upgrades.add('standLemon'); }, [
  ['Cashier $20', (s) => s.setStaff('cashier', true), 20, 'wage/day'],
  ['Clown $15', (s) => s.setStaff('clown', true), 15, 'wage/day'],
  ['Cashier+Clown $35', (s) => { s.setStaff('cashier', true); s.setStaff('clown', true); }, 35, 'wage/day'],
  ['Ad: Newspaper $8', (s) => s.setAd('ad2'), 8, 'cost/day'],
  ['Ad: Radio+Social $25', (s) => s.setAd('ad4'), 25, 'cost/day'],
  ['Upgrade: Register $249.99', (s) => s.upgrades.add('register'), 249.99, 'one-time'],
  ['Upgrade: Juicer2 $149.99', (s) => s.upgrades.add('juicer2'), 149.99, 'one-time'],
  ['Upgrade: Take2 $1599.99', (s) => s.upgrades.add('take2'), 1599.99, 'one-time'],
]);
console.log('');
