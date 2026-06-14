// weather.js — daily weather + 2-day forecast + news headline rolls.
// Pure-ish: every function draws ONLY from the PRNG it is handed (state.rng or a
// passed rng) — never Math.random — and mutates the passed `state` where noted.
// All weather tables, temperature bands, and news weights live in balance.js;
// we never redefine them here.

import { WEATHER, WEATHER_BY_KEY, NEWS } from './balance.js';

// How far a "shown" (player-facing) forecast may stray from the truth when it is
// inaccurate: the temperature is jittered by ±FORECAST_TEMP_JITTER degrees.
const FORECAST_ACCURACY = 0.80;   // 80% of forecast days are shown accurately
const FORECAST_TEMP_JITTER = 4;   // ± degrees of noise on an inaccurate forecast

// Roll a single day's TRUE weather: pick a WEATHER entry by its weight, then a
// uniform integer temperature inside that entry's [tempMin, tempMax] band.
export function rollWeatherDay(rng) {
  const w = rng.pick(WEATHER);                 // weighted by .weight (see rng.pick)
  return { key: w.key, temp: rng.int(w.tempMin, w.tempMax) };
}

// Seed day-1 weather state: today's true weather, the next two real upcoming
// days, the (80%-accurate) player-facing forecast, and today's news headline.
// Mutates `state`; uses state.rng exclusively.
export function initWeather(state) {
  const rng = state.rng;
  state.weather = rollWeatherDay(rng);
  state.forecastTrue = [rollWeatherDay(rng), rollWeatherDay(rng)];
  state.forecastShown = makeForecastShown(state.forecastTrue, rng);
  rollNews(state);
}

// Advance the rolling forecast one day forward: the front of forecastTrue
// becomes today's true weather, a freshly rolled day is appended to keep the
// look-ahead window at two days, and the shown forecast is regenerated.
// Called by GameState.advanceDay(); mutates `state`, uses state.rng.
export function advanceForecast(state) {
  const rng = state.rng;
  state.weather = state.forecastTrue.shift();
  state.forecastTrue.push(rollWeatherDay(rng));
  state.forecastShown = makeForecastShown(state.forecastTrue, rng);
}

// Build the DISPLAY-ONLY forecast from the true upcoming days. Each true day is
// shown accurately 80% of the time; otherwise the player sees a *different*
// random WEATHER key with its temperature jittered by ±FORECAST_TEMP_JITTER.
// Returns a fresh array of {key,temp}; never mutates forecastTrue.
export function makeForecastShown(forecastTrue, rng) {
  return forecastTrue.map((day) => {
    if (rng() < FORECAST_ACCURACY) {
      return { key: day.key, temp: day.temp };
    }
    // Inaccurate: show a weather key that is NOT the true one.
    const others = WEATHER.filter((w) => w.key !== day.key);
    const wrong = rng.pick(others);
    const jitter = rng.int(-FORECAST_TEMP_JITTER, FORECAST_TEMP_JITTER);
    return { key: wrong.key, temp: day.temp + jitter };
  });
}

// Roll today's news headline (weighted by NEWS.weight) and store it on state.
// On STORM days a *positive* headline is suppressed: its traffic boost is capped
// to 1.0 and its patience bonus to 0, so a thunderstorm can't be saved by a
// lucky festival/heatwave draw. Mutates `state`; uses state.rng.
export function rollNews(state) {
  const picked = state.rng.pick(NEWS);
  // Copy so we never mutate the shared NEWS table when suppressing.
  let news = { ...picked };
  if (state.weather && state.weather.key === 'STORM' && news.positive) {
    news.trafficMult = Math.min(news.trafficMult, 1.0);
    news.patienceBonus = Math.min(news.patienceBonus, 0);
  }
  state.news = news;
  return news;
}

// Re-exported for any consumer that wants the lookup without re-importing balance.
export { WEATHER_BY_KEY };
