// _verify_earlyclose.mjs — throwaway verification of the EARLY-CLOSE fix.
//
// Constructs a fresh GameState (modeled after tools/headless.mjs), gives it a
// SMALL amount of stock (enough for only a few glasses), sets a fair price so
// customers buy, then opens the day and steps the sim with a fixed dt until it
// flips to REPORT. Asserts the day closed EARLY (timeOfDay < 1) and that the
// emitted DAY_END report carries closedEarly === true.
//
// Run: node tools/_verify_earlyclose.mjs

import { mulberry32 } from '../src/sim/rng.js';
import { GameState } from '../src/sim/GameState.js';
import { BusinessDay } from '../src/sim/BusinessDay.js';
import { EventBus, Events } from '../src/sim/EventBus.js';
import { initWeather } from '../src/sim/weather.js';
import { FIXED_DT, DAY_REAL_SECONDS } from '../src/sim/balance.js';

let failures = 0;
function check(name, cond, detail = '') {
  const ok = !!cond;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

// Build a deterministic fresh state on a busy-but-ordinary sunny suburb day.
const state = new GameState(mulberry32(2024));
initWeather(state);
state.weather = { key: 'SUNNY', temp: 26 };
state.news = { key: 'quiet', text: 'A quiet, ordinary day in town.', trafficMult: 1.0, patienceBonus: 0, positive: false };
state.currentLocation = 'suburbs';

// Perfect recipe at today's temp + a low/fair price so customers actually buy.
state.setRecipe({ lemons: 7, sugar: 4, ice: 4 });
state.setPrice(0.75);
state.setAd('ad0');

// Give it only a SMALL amount of stock: enough for a few glasses, then it MUST
// run out well before the clock ends. We set the batch arrays / inv directly so
// the cap is unambiguous: one pitcher's worth of ingredients (8 glasses) but we
// deliberately cap cups + ice low so the stand sells out fast.
//   recipe per pitcher: 7 lemons, 4 sugar, 4 ice  -> one brew = 8 glasses
//   per glass also burns ICE_PER_GLASS (2) ice + 1 cup
// Stock for ~6 glasses: enough lemons/sugar for one brew, ice for the brew +
// only ~6 serves, and only 6 cups.
state.lemonBatches = [{ qty: 7, dayBought: state.day }];
state.sugarBatches = [{ qty: 4, dayBought: state.day }];
state.syncInv();
state.inv.ice = 4 + 2 * 6;  // brew ice (4) + serving ice for 6 glasses
state.inv.cups = 6;         // hard cap: only 6 cups -> at most 6 glasses
state.pitcher.glassesLeft = 0;

const cupsAtOpen = state.inv.cups;

// Wire the bus to capture the DAY_END report.
const bus = new EventBus();
let report = null;
bus.on(Events.DAY_END, (e) => { report = e.report ?? e; });

const bd = new BusinessDay(state, bus);
state.speed = 1;
bd.open();
check('phase is OPEN after open()', state.phase === 'OPEN', `phase=${state.phase}`);

// Step until the day finishes. Safety cap = a full day plus margin.
const maxSteps = Math.ceil(DAY_REAL_SECONDS / FIXED_DT) + 600;
let steps = 0;
while (state.phase === 'OPEN' && steps++ < maxSteps) bd.step(FIXED_DT);

const closeTime = state.timeOfDay;

console.log(`\n  timeOfDay at close = ${closeTime.toFixed(4)}  (1.0 == full day ran out)`);
console.log(`  steps taken        = ${steps} / cap ${maxSteps}`);
if (report) {
  console.log(`  report.served=${report.served}  closedEarly=${report.closedEarly}  washout=${report.washout}`);
}

check('day reached REPORT phase', state.phase === 'REPORT', `phase=${state.phase}`);
check('a DAY_END report was emitted', !!report);
check('day closed EARLY (timeOfDay < 1)', closeTime < 1, `timeOfDay=${closeTime.toFixed(4)}`);
check('report.closedEarly === true', report && report.closedEarly === true, `closedEarly=${report && report.closedEarly}`);
check('it was NOT mislabeled as a storm washout', report && report.washout === false, `washout=${report && report.washout}`);
check('the stand actually sold out its limited stock (served <= cup cap)',
  report && report.served > 0 && report.served <= cupsAtOpen,
  `served=${report && report.served} cupCap=${cupsAtOpen}`);

// Machine-readable line for the harness to parse.
console.log(`\nRESULT closedEarly=${report && report.closedEarly} timeOfDay=${closeTime.toFixed(4)} served=${report && report.served}`);
console.log(`\n${failures === 0 ? 'ALL EARLY-CLOSE CHECKS PASSED' : `${failures} EARLY-CLOSE CHECK(S) FAILED`}\n`);
process.exit(failures === 0 ? 0 : 1);
