// demand.js — pure demand math (CONTRACT §4). Side-effect free; depends only
// on balance.js. Given the day's weather + the player's state, these functions
// produce the willingness-to-pay, price acceptance, intraday arrival shape and
// the expected customer count for the day. No Three imports, no Math.random.

import {
  WEATHER_BY_KEY,
  LOCATION_BY_KEY,
  AD_BY_KEY,
  PRICE_ELASTICITY_K,
} from './balance.js';

// small local clamp (kept private; balance.js exposes no helpers)
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

// ---- traffic / appeal factors ------------------------------------------

// Warmer days draw more thirsty foot traffic; clamped so extremes stay sane.
export function tempFactor(t) {
  return clamp(0.4 + 0.035 * (t - 12), 0.4, 1.6);
}

// A stand's popularity (0..100) gently scales how many passers-by stop in.
export function popularityFactor(p) {
  return 0.6 + 0.008 * p;
}

// ---- willingness-to-pay multipliers ------------------------------------

// Hotter weather makes people pay more per glass (clamped both ends).
export function wtpTempMult(t) {
  return clamp(0.6 + 0.02 * (t - 15), 0.5, 1.4);
}

// Weather mood multiplier on price tolerance, straight from the WEATHER table.
export function wtpWeatherMult(key) {
  return WEATHER_BY_KEY[key].wtpMult;
}

// W — the crowd's willingness-to-pay for the day: location base price level
// scaled by today's weather mood, temperature, and the difficulty's wtp multiplier.
export function willingness(state, weather) {
  const diffWtp = state.diff ? state.diff().wtpMult : 1;
  return (
    LOCATION_BY_KEY[state.currentLocation].wtpBase *
    wtpWeatherMult(weather.key) *
    wtpTempMult(weather.temp) *
    diffWtp
  );
}

// Logistic price acceptance: fraction of buyers willing to pay price P given
// willingness W. P==W -> 0.5; steepness from PRICE_ELASTICITY_K.
export function priceFactor(P, W) {
  return 1 / (1 + Math.exp(PRICE_ELASTICITY_K * (P - W)));
}

// ---- intraday arrival shape --------------------------------------------

// Raw (un-normalized) bell-shaped arrival curve peaking at midday (tau=0.5).
// Floor of 0.6 keeps mornings/evenings non-empty; the bump adds the lunch rush.
const rawDayCurve = (tau) => 0.6 + 1.2 * Math.exp(-(((tau - 0.5) / 0.22) ** 2));

// Numerically integrate the raw curve over [0,1] (composite trapezoid) so that
// dayCurve's MEAN across the open day is exactly 1. With mean==1, the daily
// total `nDay` is preserved no matter how arrivals are time-shaped: NORM = 1/mean.
function computeNorm() {
  const N = 4096; // dense enough that the trapezoid error is negligible here
  let sum = 0;
  for (let i = 0; i <= N; i++) {
    const tau = i / N;
    const w = i === 0 || i === N ? 0.5 : 1; // trapezoid end weights
    sum += w * rawDayCurve(tau);
  }
  const mean = sum / N; // integral over [0,1]; since the span is 1, integral == mean
  return 1 / mean;
}

// Normalization constant computed once at module load (raw curve is constant).
export const DAY_CURVE_NORM = computeNorm();

// Normalized arrival-rate multiplier at fraction-of-day tau∈[0,1]; mean == 1.
export function dayCurve(tau) {
  return DAY_CURVE_NORM * rawDayCurve(tau);
}

// ---- expected customers for the day ------------------------------------

// nDay — total expected customers across the whole open day, folding in
// location pull, weather, temperature, news, advertising, popularity and the
// hot-day canopy appeal bonus. BusinessDay turns this into a per-step Poisson
// arrival rate via dayCurve().
export function nDay(state, weather) {
  const loc = LOCATION_BY_KEY[state.currentLocation];
  const rep = state.rep();
  const diffDemand = state.diff ? state.diff().demandMult : 1;
  return (
    loc.baseTraffic *
    WEATHER_BY_KEY[weather.key].trafficMult *
    tempFactor(weather.temp) *
    (state.news?.trafficMult ?? 1) *
    AD_BY_KEY[state.adTier].adFactor *
    popularityFactor(rep.popularity) *
    (weather.key === 'SUNNY_HOT' ? state.derived().hotTempFactorMult : 1) *
    diffDemand
  );
}
