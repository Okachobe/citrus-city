// main.js — the bootstrap + the ONE conductor that wires sim <-> world <-> ui
// (CONTRACT §10, Phase 4). This is the only file that imports both the engine /
// world (Three) side and the sim (EventBus + GameState + BusinessDay) side and
// stitches them together: it builds the renderer/scene/lights/world, constructs
// the deterministic sim, hands the EventBus to the UI, then subscribes the bus
// to drive the *world* (world modules never touch the bus — §6) and starts the
// fixed-step Loop.
//
// Wiring order follows CONTRACT §10 exactly:
//   1. canvas + renderer
//   2. scene / camera / controls / onResize
//   3. lights + palette
//   4. world (sky, street, stand, weatherFX, dayNight, customers, vfx) + sfx
//   5. seed the PRNG  (the ONLY place Date.now/Math.random are used — §0)
//   6. GameState + initWeather (seed day 1 weather/news)
//   7. EventBus + BusinessDay
//   8. controller == the BusinessDay instance
//   9. initUI(state, bus, controller)
//  10. subscribe the bus -> world methods
//  11. build the Loop (onFixed = businessDay.step, onFrame = per-frame visuals)
//  12. window resize -> renderer.setSize + onResize
//  13. businessDay.init() then loop.start()
//
// The whole sequence runs inside bootstrap(), wrapped in try/catch so any
// failure paints a visible on-page error overlay instead of dying silently in
// the console (a black canvas with nothing else is the worst failure mode for a
// no-build browser game).

import * as THREE from 'three';

// --- engine (Three plumbing) ---------------------------------------------
import { createRenderer } from './engine/Renderer.js';
import { createSceneEnv } from './engine/SceneEnv.js';
import { createLights } from './engine/Lights.js';
import { Loop } from './engine/Loop.js';
import { Palette } from './engine/Palette.js';

// --- world (driven by main via methods; never the bus) -------------------
import { Sky } from './world/Sky.js';
import { StreetScene } from './world/StreetScene.js';
import { LemonadeStand } from './world/LemonadeStand.js';
import { WeatherFX } from './world/Weather.js';
import { DayNightCycle } from './world/DayNightCycle.js';
import { Customers } from './world/Customers.js';
import { Traffic } from './world/Traffic.js';
import { VFX } from './world/VFX.js';
import { LOCATION_THEMES } from './world/locationThemes.js';

// --- audio ---------------------------------------------------------------
import { Sfx } from './audio/Sfx.js';
import { initAudioControls } from './audio/AudioControls.js';

// --- sim (the deterministic model + the day lifecycle) -------------------
import { mulberry32 } from './sim/rng.js';
import { GameState } from './sim/GameState.js';
import { BusinessDay } from './sim/BusinessDay.js';
import { initWeather } from './sim/weather.js';
import { EventBus, Events } from './sim/EventBus.js';
import { serializeState, applySave, isContinuable, SAVE_KEY } from './sim/persistence.js';
import { GLASSES_PER_PITCHER } from './sim/balance.js';

// --- ui (single entry point; self-subscribes to the bus) -----------------
import { initUI } from './ui/bindState.js';
import { SceneTransition } from './ui/SceneTransition.js';

// The fixed mid-morning sun position the diorama uses while the stand is NOT
// running (MORNING / REPORT) so the scene never sits in the dark between days.
// During OPEN we feed the live state.timeOfDay instead (CONTRACT §10.11/§6).
const IDLE_TIME_OF_DAY = 0.18;

// The weather keys the dev hook accepts (mirrors the WEATHER table in balance).
const DEV_WEATHER_KEYS = ['SUNNY_HOT', 'SUNNY', 'CLOUDY', 'RAIN', 'STORM'];

// localStorage flag the FTUE writes (guarded) on complete OR skip; main READS it
// at boot to decide whether to fire the first-run tour, and clears it on
// ?reset=1 / ?tutorial=1 (TUTORIAL_CONTRACT §1). Single source of truth here.
const TUTORIAL_DONE_KEY = 'lst.tutorialDone';

// One-shot guard so a failing autosave surfaces a warning EXACTLY ONCE per
// session (Issue #8) — never spam the player as every subsequent day-commit also
// fails. Module-level so it persists across writeSave calls within a page load.
let _saveFailureNotified = false;

// notifySaveFailed() — surface a localStorage write failure to the player ONCE
// (Issue #8). Non-fatal by construction: it only paints a small inline-styled DOM
// banner (no dependency on ui.css / index.html / HUD, which other agents own) and
// is itself fully guarded so it can never throw back into the autosave path. A
// one-time console.warn accompanies it for developers. Subsequent failures in the
// same session are swallowed silently (the banner already told the player).
function notifySaveFailed() {
  if (_saveFailureNotified) return;
  _saveFailureNotified = true;

  // eslint-disable-next-line no-console
  console.warn('[main] autosave failed (localStorage blocked/full) — progress may not be kept this session.');

  try {
    if (typeof document === 'undefined' || !(document.body || document.documentElement)) return;
    const banner = document.createElement('div');
    banner.id = 'save-warning';
    banner.setAttribute('role', 'alert');
    banner.textContent = 'Save failed — your progress may not be kept. Storage is full or blocked.';
    banner.style.cssText = [
      'position:fixed', 'left:50%', 'top:14px', 'transform:translateX(-50%)',
      'z-index:9998', 'max-width:90vw',
      'padding:10px 16px', 'box-sizing:border-box',
      'background:#D94A3D', 'color:#FFF7E6',          // §9 danger / cream
      'font:14px/1.4 system-ui,Segoe UI,sans-serif', 'font-weight:600',
      'border-radius:12px', 'box-shadow:0 6px 20px rgba(0,0,0,0.35)',
      'cursor:pointer', 'pointer-events:auto',
    ].join(';');
    // Click to dismiss; also auto-dismiss after ~8s so it doesn't sit forever.
    const remove = () => { try { banner.remove(); } catch (_) { /* already gone */ } };
    banner.addEventListener('click', remove);
    setTimeout(remove, 8000);
    (document.body || document.documentElement).append(banner);
  } catch (_) {
    // DOM unavailable or insertion failed — the console.warn above still stands;
    // never let the notice itself break a run.
  }
}

// applyResetDevHook() — testing-only hard wipe of the saved game from the page
// URL. Reads `?reset=1` and, if present, removes the persistence SAVE_KEY from
// localStorage. Called at boot BEFORE the save is read (§12.2) so a reset run
// behaves exactly like a brand-new player (no continue modal). Fully guarded:
// a malformed URL or blocked storage must never break boot. Idempotent.
function applyResetDevHook() {
  try {
    const params = new URLSearchParams(location.search);
    if (params.get('reset') !== '1') return;
    try {
      localStorage.removeItem(SAVE_KEY);
      // ?reset=1 also clears the FTUE flag so onboarding replays on the reset
      // run, exactly like a brand-new player (TUTORIAL_CONTRACT §1). Same guarded
      // store; a blocked/absent localStorage just means nothing to wipe.
      localStorage.removeItem(TUTORIAL_DONE_KEY);
    } catch (_) {
      // storage blocked — nothing to wipe; a fresh run proceeds either way
    }
  } catch (_) {
    // A malformed location/search must never break boot — silently ignore.
  }
}

// resolveTutorialDone() — read the persisted FTUE flag at boot and apply the URL
// overrides (TUTORIAL_CONTRACT §1). Returns whether the first-run tour should be
// SUPPRESSED (true = already done / force-suppressed):
//   - base: `lst.tutorialDone === '1'` in localStorage
//   - `?tutorial=0` force-suppress (puppeteer tools) → treat as done
//   - `?tutorial=1` force-replay → clear the flag + treat as NOT done
// (`?reset=1` clears the flag separately in applyResetDevHook, run first.)
// Fully guarded: a blocked store or malformed URL collapses to `false` (show the
// tour) without ever throwing in bootstrap.
function resolveTutorialDone() {
  let done = false;
  try {
    done = localStorage.getItem(TUTORIAL_DONE_KEY) === '1';
  } catch (_) {
    // storage blocked — treat as a fresh player (tour eligible)
  }

  try {
    const params = new URLSearchParams(location.search);
    const t = params.get('tutorial');
    if (t === '0') {
      // Force-suppress: behave as if onboarding already ran (no persistence
      // write — this is a transient test/tool override, not a real completion).
      done = true;
    } else if (t === '1') {
      // Force-replay: wipe the flag so the tour fires now AND on the next plain
      // reload until it is completed/skipped again.
      done = false;
      try {
        localStorage.removeItem(TUTORIAL_DONE_KEY);
      } catch (_) {
        // storage blocked — the in-memory `done=false` still replays this run
      }
    }
  } catch (_) {
    // A malformed location/search must never break boot — keep the base flag.
  }

  return done;
}

// applyWeatherDevHook(state) — testing-only override of day-1 weather from the
// page URL. Reads `?weather=KEY` (one of DEV_WEATHER_KEYS, case-insensitive)
// and optional `&temp=NN`, and mutates state.weather BEFORE the first WEATHER
// event is emitted (see call site at §13). Does nothing if the param is absent
// or invalid, so normal play is completely unaffected. Guarded behind a single
// URLSearchParams read; never throws.
function applyWeatherDevHook(state) {
  try {
    const params = new URLSearchParams(location.search);
    const raw = params.get('weather');
    if (!raw) return;
    const key = raw.toUpperCase();
    if (!DEV_WEATHER_KEYS.includes(key)) return;

    state.weather.key = key;

    // Optional temperature override; otherwise keep the rolled temp.
    const tempRaw = params.get('temp');
    if (tempRaw !== null) {
      const temp = parseInt(tempRaw, 10);
      if (Number.isFinite(temp)) state.weather.temp = temp;
    }
  } catch (_) {
    // A malformed location/search must never break boot — silently ignore.
  }
}

// readDifficultyDevHook() — optional `?difficulty=easy|normal|hard` URL override
// that SKIPS the difficulty picker and starts a fresh game directly on that mode.
// Used by the headless/smoke tools (and handy for quick manual testing) so an
// automated run never stalls on the modal scrim. Returns a valid key or null.
// Fully guarded: a malformed/blocked location collapses to null. Never throws.
function readDifficultyDevHook() {
  try {
    const v = new URLSearchParams(location.search).get('difficulty');
    if (!v) return null;
    const key = v.toLowerCase();
    return key === 'easy' || key === 'normal' || key === 'hard' ? key : null;
  } catch (_) {
    return null;
  }
}

// bootstrap() — run the entire §10 wiring sequence. Returns the assembled
// handles (mostly for debugging in the console); throws on any failure so the
// outer try/catch can surface it on-screen.
function bootstrap() {
  // --- 1. canvas + renderer ----------------------------------------------
  const canvas = document.getElementById('app-canvas');
  if (!canvas) {
    throw new Error('#app-canvas not found — index.html canvas element missing.');
  }
  const renderer = createRenderer(canvas);

  // --- 2. scene / camera / constrained orbit controls / resize helper ----
  const { scene, camera, controls, onResize } = createSceneEnv(renderer);

  // --- 3. lights + shared material/geometry cache ------------------------
  const lights = createLights(scene);
  const palette = new Palette();

  // --- 4. world objects + procedural audio -------------------------------
  // Each world class adds its own meshes to `scene` in its constructor.
  const sky = new Sky(scene);
  const street = new StreetScene(scene, palette);
  const stand = new LemonadeStand(scene, palette);
  // WeatherFX takes an optional `{ onFlash }` callback fired at each STORM
  // lightning pulse (§12.5); we layer a procedural thunder rumble on top of the
  // visual flash. `sfx` is constructed just below, so the closure (rather than
  // a direct reference) defers the lookup until a flash actually fires.
  const weatherFX = new WeatherFX(scene, palette, lights, { onFlash: () => sfx.thunder() });
  const dayNight = new DayNightCycle(lights, sky);
  const vfx = new VFX(scene, palette, { anchor: stand.servicePoint });
  // Customers fires onServed at the moment a rig plays its served beat AT THE
  // COUNTER (Issue #1, mirrors WeatherFX.onFlash). We route the +$ coin pop +
  // ka-ching + pour through it so the audiovisual sale lands at the kiosk, not
  // when the customer first walks on. `coinAnchor`/`vfx`/`sfx` are defined just
  // below / above; the closure defers the lookup until a serve actually fires.
  const customers = new Customers(scene, palette, {
    servicePoint: stand.servicePoint,
    queueDir: stand.queueDir,
    onServed: () => {
      vfx.coinPop(coinAnchor);
      sfx.sale();
      sfx.pour();
    },
  });
  const sfx = new Sfx();

  // Traffic — the moving vehicle layer that brings the (static) road in front of
  // the stand to life (Issues #3/#4). Bus-free + pooled like the other world
  // modules; it pulls its road coords from StreetScene's exported LAYOUT and
  // signals a rare celebrity sighting via the injected onCelebrity(kind, label)
  // callback (mirrors WeatherFX.onFlash / Customers.onServed cross-module wiring).
  // We turn that into a VFX.toast banner + the themed Sfx cue — Traffic itself
  // makes NO toast/sound calls, staying cosmetic and bus-free. The callback now
  // takes THREE args: (kind, label, soundKey). `label` drives the toast; the
  // per-location roster supplies `soundKey` (a zero-arg Sfx method name), and we
  // dispatch it by name with a safe fallback to celebChime() if the cue is
  // missing (so audio keeps working before the new cues land). `kind` is the id
  // string ('pizzaRocket'/'iceCreamTruck'/… or the running-gag 'lostTouristVan').
  const traffic = new Traffic(scene, palette, {
    onCelebrity: (kind, label, soundKey) => {
      void kind;
      vfx.toast(label);
      if (soundKey && typeof sfx[soundKey] === 'function') sfx[soundKey]();
      else sfx.celebChime();
    },
  });

  // The world position coin "+$" pops fire from: just above the service point
  // where a glass is handed over. Cloned once so we never allocate per sale.
  const coinAnchor = stand.servicePoint.clone();
  coinAnchor.y += 1.4;

  // The moving-day curtain (a pure DOM overlay; bus-free, no sim/world deps).
  // Built ONCE. Only the LIVE relocate handler (§10 LOCATION below) wraps its
  // scene swap in sceneTransition.play(swapFn) so the re-theme lands at peak
  // opacity; boot/load/new-day applies are INSTANT (no transition).
  const sceneTransition = new SceneTransition();

  // --- 5. seed the PRNG --------------------------------------------------
  // The ONLY sanctioned use of Date.now()/Math.random() in the whole game
  // (CONTRACT §0): mixing them gives a fresh seed per page load while keeping
  // the sim itself fully deterministic from `state.rng` onward.
  const seed = (Date.now() ^ (Math.random() * 1e9)) >>> 0;
  const rng = mulberry32(seed);

  // --- 6. GameState + seed day 1 weather/news ----------------------------
  const state = new GameState(rng);
  initWeather(state); // sets state.weather / forecastTrue / forecastShown / news

  // --- 7. EventBus + the day lifecycle / sim core ------------------------
  const bus = new EventBus();
  const businessDay = new BusinessDay(state, bus);

  // --- 8. controller for the UI (just the BusinessDay: .open()/.startNewDay())
  const controller = businessDay;

  // --- 9. UI (HUD / SidePanel / Modals self-subscribe to the bus) --------
  // initUI returns { showStartModal } (§12.7) — the boot decision (§13) uses it
  // to offer Continue / New Game when a continuable save exists.
  const ui = initUI(state, bus, controller);

  // --- 10. subscribe the bus -> WORLD methods ----------------------------
  // World modules are cosmetic and do not import the bus (CONTRACT §6); main is
  // the sole bridge that translates sim Events into world/audio method calls.

  // LOCATION re-theme: the ONE bus->world bridge that re-skins the whole diorama
  // for the active venue. main.js owns feeding each world module its theme slice
  // (StreetScene rebuild, Traffic roster, DayNight sky tint, Customers ped
  // palette); the world modules stay bus-free/pooled/read-only and only react to
  // these method calls. applyLocation is the single, idempotent apply path:
  //   • DAY_START (boot / load / new morning) calls it DIRECTLY — instant, no fade.
  //   • LOCATION (a LIVE in-game relocate from the shop) wraps it in the
  //     moving-day curtain so the swap lands at peak opacity, then shows the
  //     per-location welcome toast.
  // A cached _lastLocationKey makes a repeat of the same key a no-op (so a no-op
  // relocate never fades, and a same-location DAY_START never re-rebuilds).
  let _lastLocationKey = null;
  const applyLocation = (key) => {
    if (key === _lastLocationKey) return;
    _lastLocationKey = key;
    // StreetScene rebuilds the diorama (ground/road/sidewalk/skyline/props/
    // landmarks); the others swap rosters/tints/palettes with no rebuild.
    street.setLocation(key);
    traffic.setLocation(key);
    dayNight.setLocation(LOCATION_THEMES[key]?.skyTint);
    customers.setAmbientLocation?.(key);
  };

  // DAY_START fires on boot, on resume, and at every new morning — the INSTANT
  // (no-transition) apply path. The payload's `location` is the active LOCATIONS
  // key (BusinessDay emits state.currentLocation), the same key LOCATION_THEMES
  // is indexed by.
  bus.on(Events.DAY_START, ({ location }) => applyLocation(location));

  // LOCATION fires only on a LIVE in-game relocate (Modals' "Move here", after
  // state.relocate()). Wrap the swap in the moving-day curtain: fade to opaque,
  // do the re-theme at peak inside swapFn, fade back. The change-guard inside
  // applyLocation keeps a no-op key from rebuilding — but we also guard the fade
  // itself so re-selecting the current venue never triggers a pointless curtain.
  bus.on(Events.LOCATION, ({ location }) => {
    if (location === _lastLocationKey) return; // no fade for a no-op relocate
    sceneTransition.play(() => {
      applyLocation(location);
      // Per-location arrival toast (generic + funny; no trademarks). Guarded so
      // an unknown key / absent toast simply shows nothing.
      const welcome = LOCATION_THEMES[location]?.welcomeToast;
      if (welcome) vfx.toast(welcome);
    });
  });

  // WEATHER: paint the sky/light look + rain particles and (re)cue the rain
  // ambience. DayNightCycle is the single owner of the sky/light weather look
  // (it blends the day arc toward overcast and dims the rig); weatherFX owns the
  // rain Points + clouds + STORM lightning; Sky.setWeather is a harmless no-op
  // kept for API parity (see Sky.setWeather / DayNightCycle.setWeather).
  bus.on(Events.WEATHER, ({ weather }) => {
    const key = weather.key;
    dayNight.setWeather(key);
    sky.setWeather(key);
    weatherFX.setWeather(key);
    sfx.setRain(key === 'RAIN' || key === 'STORM');
  });

  // PRICE: redraw the chalkboard.
  bus.on(Events.PRICE, ({ price }) => {
    stand.setPrice(price);
  });

  // Customer lifecycle: spawn -> queue rig; served/rejected -> exit animation;
  // leave -> walk off. Customers is the source of truth for visuals only.
  //
  // NOTE (Issue #1): the +$ coin pop / ka-ching / pour are NO LONGER fired here
  // off CUSTOMER_SERVED / SALE — those bus events arrive at sim-serve time, which
  // is ~the moment the rig reaches the counter under the new service-time model
  // but still slightly ahead of the rig's on-screen served beat. Instead they
  // fire from the Customers onServed callback (constructor above), the instant
  // the rig plays its served beat AT THE COUNTER, so the audiovisual sale lands
  // at the kiosk. The cash/HUD numeric tick stays immediate (CASH handler in the
  // UI) — the ledger updates the moment the sim records the sale; only the
  // celebratory coin/sound are deferred to the rig's counter beat.
  bus.on(Events.CUSTOMER_SPAWN, ({ id }) => customers.spawn(id));
  bus.on(Events.CUSTOMER_SERVED, ({ id }) => customers.serve(id));
  bus.on(Events.CUSTOMER_REJECTED, ({ id, reason }) => customers.reject(id, reason));
  bus.on(Events.CUSTOMER_LEAVE, ({ id }) => customers.leave(id));

  // INVENTORY -> drain the 3D pitcher (Issue #6; method built by GROUP D). Fires
  // after every serve and on init; setPitcherFill takes a 0..1 fraction.
  bus.on(Events.INVENTORY, ({ pitcher }) => {
    stand.setPitcherFill(pitcher.glassesLeft / GLASSES_PER_PITCHER);
  });

  // STOCKOUT: surface a warning toast above the stand the first time each kind
  // runs out (the sim throttles to one STOCKOUT per kind per day).
  bus.on(Events.STOCKOUT, ({ what }) => {
    const label =
      what === 'cups' ? 'Out of cups!'
      : what === 'ice' ? 'Out of ice!'
      : 'Out of ingredients!';
    vfx.toast(label);
  });

  // First user gesture unlocks Web Audio (browsers block sound until then). We
  // resume on any pointer/key interaction; `once`-style self-removal keeps it
  // from re-registering work after the context is live.
  const unlockAudio = () => {
    sfx.resume();
    window.removeEventListener('pointerdown', unlockAudio);
    window.removeEventListener('keydown', unlockAudio);
  };
  window.addEventListener('pointerdown', unlockAudio);
  window.addEventListener('keydown', unlockAudio);

  // AUTOSAVE (§12.2): serialize the persistent slice of state to localStorage at
  // the two day-commit points. Guarded so blocked/full storage never breaks a
  // run — a failed write just means this session won't be resumable. persistence
  // (src/sim/*) stays pure; main.js owns the localStorage I/O.
  const writeSave = () => {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(serializeState(state)));
    } catch (_) {
      // storage blocked/full — the WRITE is still non-fatal (we never rethrow),
      // but surface it to the player ONCE per session so a silently-lost run is
      // no longer invisible (Issue #8). notifySaveFailed is self-guarded.
      notifySaveFailed();
    }
  };
  bus.on(Events.DAY_START, writeSave);
  bus.on(Events.DAY_END, writeSave);

  // Audio prefs + mute button glue (§12.4). Loads the saved {muted,volume},
  // applies it to sfx, and wires #btn-mute. A quiet no-op if the button is
  // absent. Must run once after `sfx` exists.
  initAudioControls(sfx);

  // New audio cues (§12.5): map sim Events to the extended Sfx layer. All cues
  // are fail-silent and built on throwaway nodes. NOTE the dual-purpose events:
  // DAY_START / DAY_END also drive writeSave above — both handlers fire.
  bus.on(Events.CUSTOMER_REJECTED, ({ reason }) => sfx.reject(reason)); // throttled balk blip
  bus.on(Events.PURCHASE, () => sfx.purchase());                        // spend/commit confirm
  bus.on(Events.DENIED, () => sfx.error());                            // refused-action buzz
  bus.on(Events.MILESTONE, () => sfx.milestone());                     // net-worth fanfare
  bus.on(Events.WIN, () => sfx.win());                                 // win screen fanfare
  bus.on(Events.DAY_START, () => sfx.dayChime());                      // gentle morning bell
  bus.on(Events.OPEN, () => sfx.openCue());                            // upbeat "open!" blip
  bus.on(Events.DAY_END, () => sfx.dayEnd());                          // soft closing cue

  // --- 11. the fixed-step render loop ------------------------------------
  // onFixed advances the deterministic sim one FIXED_DT step; onFrame advances
  // every frame-rate-dependent visual then the contract-ordered sky/controls.
  const loop = new Loop({
    renderer,
    scene,
    camera,
    // Sim step: BusinessDay no-ops unless phase==='OPEN', so this is cheap when
    // the stand is closed.
    onFixed: (dt) => businessDay.step(dt),
    onFrame: (dt) => {
      // Speed-scaled world clock (Issue #2): while OPEN, the crowd must move at
      // the same 1x/2x/4x cadence the sim does, so feed customers a dt scaled by
      // state.speed. Outside OPEN (MORNING/REPORT) speed is meaningless, so use
      // raw dt. This is READ-ONLY on state — we never write state.speed.
      const simDt = state.phase === 'OPEN' ? dt * state.speed : dt;

      // Day/night: during OPEN follow the live clock; otherwise hold a pleasant
      // mid-morning so MORNING/REPORT screens stay sunlit (CONTRACT §10.11).
      dayNight.update(state.phase === 'OPEN' ? state.timeOfDay : IDLE_TIME_OF_DAY);

      // Weather drift/rain + STORM lightning. Scaled with the sim clock too so
      // clouds/rain/lightning keep pace with the sped-up day (consistent feel;
      // weatherFX is purely cosmetic and reads no sim state). NOTE the order:
      // dayNight.update overwrites sun/ambient intensity each frame, then
      // weatherFX layers its additive lightning flash on top (Weather.js docs
      // this dependency).
      weatherFX.update(simDt);

      // Liveliness (0..1) — a READ-ONLY street-busyness hint that scales ambient
      // pedestrian density (Customers) and vehicle cadence/speed (Traffic). Derived
      // from `businessDay.nDay`, the sim's already-computed expected total customers
      // for the day (set in BusinessDay._open via demand.nDay(); it folds in the
      // location baseTraffic × weather trafficMult × news × ad upgrades — the single
      // source of truth for "how busy is today"). We NEVER write state here. 400 is a
      // world-side presentation normalization divisor (kept inline, NOT in balance.js):
      // a sleepy/rainy day (~tens) reads sparse; a busy downtown/stadium sunny day
      // (hundreds) reads packed. Outside OPEN, nDay is 0 → liveliness 0 → ambient peds
      // thin to none and traffic relaxes to its calmest cadence (the quiet-between-days
      // look). `|| 0` also covers nDay ever being undefined, harmlessly.
      const liveliness = Math.max(0, Math.min(1, (businessDay.nDay || 0) / 400));

      // Crowd rigs: feed the speed-scaled dt AND the speed so the rigs can shorten
      // their react/dwell beats and raise the dt clamp at 2x/4x (Issue #2), plus the
      // read-only liveliness so ambient peds scale with the day (Issue #6). vfx
      // (coin pops) ride the same scaled clock so a 4x sale burst doesn't pile up
      // coins that linger at 1x speed. The vendor idle scales too for consistency.
      customers.update(simDt, state.phase === 'OPEN' ? state.speed : 1, liveliness);
      // Traffic keeps animating during MORNING/REPORT too (the diorama stays alive),
      // exactly like weatherFX/vfx/stand; passing speed raises its dt clamp at 4x and
      // liveliness gently scales spawn cadence + vehicle speed (Issues #3/#4).
      traffic.update(simDt, state.phase === 'OPEN' ? state.speed : 1, liveliness);
      stand.update(simDt); // gentle vendor idle so the stand looks staffed
      vfx.update(simDt);

      // Sky has no per-frame animation of its own (DayNightCycle drives it via
      // setSky above); just keep the damped controls integrating each frame —
      // controls stay on REAL dt (camera feel is independent of game speed).
      controls.update();
    },
  });

  // --- 12. window resize -> renderer + camera frustum --------------------
  // Re-apply the device-pixel-ratio-capped size and let SceneEnv recompute the
  // ortho frustum from the new aspect so the diorama never distorts.
  const handleResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    onResize(w, h);
  };
  window.addEventListener('resize', handleResize);

  // --- 13. save-aware boot (CONTRACT §12.2) ------------------------------
  // Start the render loop FIRST so the lit (empty) diorama is already animating
  // behind any Continue/New Game modal — the screen is never black while the
  // player decides.
  loop.start();

  // ?reset=1 hard-wipes the save (and the FTUE flag) BEFORE we read either, so a
  // reset run is indistinguishable from a brand-new player (no continue modal,
  // tour replays). Guarded.
  applyResetDevHook();

  // Read the FTUE flag (after the reset hook, so ?reset=1 has already cleared it)
  // and apply ?tutorial=0/1 overrides. Captured here, BEFORE startFresh is
  // defined, so the gate closure below sees a stable value (TUTORIAL_CONTRACT
  // §1/§8). `true` ⇒ suppress the first-run tour.
  const tutorialDone = resolveTutorialDone();

  // Read the snapshot from localStorage (guarded JSON.parse). A blocked store,
  // missing key, or corrupt JSON all collapse to `snap = null` → fresh start.
  let snap = null;
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw) snap = JSON.parse(raw);
  } catch (_) {
    // storage blocked or corrupt JSON — treat as no save (fresh run)
  }

  // startFresh() — the unchanged first-run experience. Re-roll day-1 weather/
  // news, apply the ?weather/&temp dev hook (so it still wins over the roll),
  // then init() paints the opening MORNING (DAY_START + WEATHER + PRICE + RECIPE
  // + CASH + INVENTORY + REPUTATION) before any sim step runs. NOTE: initWeather
  // already ran at §6; re-rolling here is harmless and keeps the fresh path
  // self-contained for the New Game button below.
  const startFresh = (difficulty) => {
    // Apply the chosen difficulty BEFORE anything paints: setDifficulty re-seeds
    // starting cash for the mode, and init() below emits that cash to the HUD.
    // Omitted (no-arg) keeps the GameState default (Normal) for the fallback path.
    if (difficulty) state.setDifficulty(difficulty);
    initWeather(state);
    applyWeatherDevHook(state);
    businessDay.init();

    // First-run FTUE gate (TUTORIAL_CONTRACT §8 owner A). Fire AFTER init() — it
    // emits the DAY_START/INVENTORY that populate the side panel, so the tour's
    // first spotlight (on the recipe/restock controls) lands on a painted UI, not
    // an empty one. Only on a genuine fresh Day-1 morning and when the flag isn't
    // set / suppressed. `ui` is in scope (assigned at the initUI call in step 9);
    // the guard keeps boot defensive if the UI failed to expose the launcher.
    // The tutorial is guide-only and read-only on the bus — no gameplay events,
    // no balance change. New Game does NOT replay (the flag persists) — intended.
    if (!tutorialDone && state.day === 1 && ui && typeof ui.startTutorial === 'function') {
      ui.startTutorial();
    }
  };

  // resume() — pour the snapshot into `state`, then paint the right morning.
  // If applySave rejects the snapshot (version mismatch / corrupt), fall back to
  // a fresh game. A REPORT snapshot (player closed on the end-of-day report)
  // advances into the NEXT morning via startNewDay() so the finished day is
  // never lost or replayed; a MORNING snapshot re-enters that morning via init().
  const resume = () => {
    if (!applySave(state, snap)) { startFresh(); return; }
    if (state.phase === 'REPORT') businessDay.startNewDay();
    else businessDay.init();
  };

  // chooseDifficultyThenStart() — a fresh game first asks which difficulty (Easy/
  // Normal/Hard), then starts on the chosen mode. A `?difficulty=` URL hook (or a
  // missing picker) skips straight to startFresh so automated tools never stall.
  const chooseDifficultyThenStart = () => {
    const forced = readDifficultyDevHook();
    if (forced) { startFresh(forced); return; }
    if (ui && typeof ui.showDifficultyModal === 'function') {
      ui.showDifficultyModal({ onPick: (key) => startFresh(key) });
    } else {
      startFresh();
    }
  };

  // Boot decision: a returning player with a continuable save (≥1 completed day)
  // sees the Continue / New Game modal — Continue keeps their saved difficulty,
  // New Game wipes the save and re-opens the difficulty picker. A brand-new
  // player goes straight to the difficulty picker, then the first-run tour.
  if (snap && isContinuable(snap) && ui && typeof ui.showStartModal === 'function') {
    ui.showStartModal({
      snapshot: snap,
      onContinue: resume,
      onNewGame: () => {
        try { localStorage.removeItem(SAVE_KEY); } catch (_) { /* storage blocked */ }
        chooseDifficultyThenStart();
      },
    });
  } else {
    chooseDifficultyThenStart();
  }

  return {
    renderer, scene, camera, controls,
    lights, palette,
    sky, street, stand, weatherFX, dayNight, customers, traffic, vfx, sfx,
    sceneTransition,
    state, bus, businessDay, controller, loop,
  };
}

// showError(err) — paint a readable, dismissible error card over the page so a
// boot failure is visible to a human running the file over http:// (rather than
// only ending up in devtools). Built with inline styles so it does not depend
// on ui.css having loaded. Never throws itself.
function showError(err) {
  // Always log the raw error for developers.
  // eslint-disable-next-line no-console
  console.error('[main] bootstrap failed:', err);

  try {
    const overlay = document.createElement('div');
    overlay.id = 'boot-error';
    overlay.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:9999',
      'display:flex', 'align-items:center', 'justify-content:center',
      'padding:24px', 'box-sizing:border-box',
      'background:rgba(27,42,74,0.92)', 'color:#FFF7E6',
      'font:16px/1.5 system-ui,Segoe UI,sans-serif',
    ].join(';');

    const card = document.createElement('div');
    card.style.cssText = [
      'max-width:640px', 'width:100%',
      'background:#2E2E2E', 'border:3px solid #D94A3D', 'border-radius:14px',
      'padding:20px 24px', 'box-shadow:0 12px 40px rgba(0,0,0,0.5)',
    ].join(';');

    const title = document.createElement('h1');
    title.textContent = 'Citrus City failed to start';
    title.style.cssText = 'margin:0 0 8px;font-size:20px;color:#FFD23F;';

    const hint = document.createElement('p');
    hint.textContent =
      'Open the browser console for the full stack trace. Make sure the folder ' +
      'is served over http:// (e.g. `npx serve`) — opening index.html via file:// ' +
      'breaks ES-module imports and the CDN import map.';
    hint.style.cssText = 'margin:0 0 12px;font-size:14px;opacity:0.85;';

    const pre = document.createElement('pre');
    pre.textContent = (err && (err.stack || err.message)) || String(err);
    pre.style.cssText = [
      'margin:0', 'white-space:pre-wrap', 'word-break:break-word',
      'font:13px/1.4 ui-monospace,Consolas,monospace',
      'color:#FBF3E0', 'background:rgba(0,0,0,0.35)',
      'border-radius:8px', 'padding:12px', 'max-height:40vh', 'overflow:auto',
    ].join(';');

    card.append(title, hint, pre);
    overlay.append(card);
    (document.body || document.documentElement).append(overlay);
  } catch (_) {
    // If even the overlay fails (no DOM yet), the console.error above stands.
  }
}

// Kick off once the DOM skeleton is parsed. The module script is at the end of
// <body>, so the elements generally already exist; we still guard on
// readyState so a misordered include can't race the lookup of #app-canvas.
function start() {
  try {
    bootstrap();
  } catch (err) {
    showError(err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}
