// Loop.js — fixed-step render loop driver (CONTRACT §5).
//
// Decouples the simulation from the display: the sim advances in deterministic
// FIXED_DT increments (so step results are independent of frame rate / device),
// while rendering and frame-rate-dependent visuals advance with the real frame
// delta. A bounded accumulator carries leftover time between frames.
//
//   each rAF:
//     acc += min(realDt, ACCUMULATOR_CLAMP)   // clamp guards against tab-stall spirals
//     while (acc >= FIXED_DT) { onFixed(FIXED_DT); acc -= FIXED_DT }
//     onFrame(realDt)
//     renderer.render(scene, camera)
//
// Timing uses performance.now(); the loop pauses (no stepping, last frame kept
// on screen) while document.hidden so a backgrounded tab does not pile up
// simulation time. No three import is needed here — we only call into the
// renderer/scene/camera the caller hands us.

import { FIXED_DT } from '../sim/balance.js';

// Largest real delta we ever feed the accumulator in a single frame. If the tab
// was paused/janked for longer than this we drop the surplus rather than running
// a huge catch-up burst of fixed steps ("spiral of death").
const ACCUMULATOR_CLAMP = 0.1; // seconds

export class Loop {
  // { renderer, scene, camera, onFixed, onFrame }
  //   renderer : THREE.WebGLRenderer (has .render(scene, camera))
  //   scene    : THREE.Scene
  //   camera   : THREE.Camera
  //   onFixed(dt) : called 0..N times per frame with dt === FIXED_DT (sim step)
  //   onFrame(realDt) : called once per frame with the real (wall-clock) delta
  constructor({ renderer, scene, camera, onFixed, onFrame }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.onFixed = onFixed || (() => {});
    this.onFrame = onFrame || (() => {});

    this._running = false;
    this._rafId = 0;
    this._acc = 0;          // unconsumed real time waiting for fixed steps (seconds)
    this._lastMs = 0;       // performance.now() timestamp of the previous frame

    // Bound once so add/remove of the rAF callback and the visibility handler
    // refer to a stable function identity.
    this._tick = this._tick.bind(this);
    this._onVisibility = this._onVisibility.bind(this);
  }

  // Begin (or resume) the loop. Idempotent: a second call while running is a no-op.
  start() {
    if (this._running) return;
    this._running = true;
    this._lastMs = performance.now();
    this._acc = 0; // discard any stale accumulated time from a prior pause
    document.addEventListener('visibilitychange', this._onVisibility);
    this._rafId = requestAnimationFrame(this._tick);
  }

  // Stop the loop entirely and detach listeners. The last rendered frame stays
  // on screen. Idempotent.
  stop() {
    if (!this._running) return;
    this._running = false;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    document.removeEventListener('visibilitychange', this._onVisibility);
  }

  // When the tab becomes visible again we reset the clock so the time spent
  // hidden is not interpreted as one enormous frame delta.
  _onVisibility() {
    if (!document.hidden) {
      this._lastMs = performance.now();
      this._acc = 0;
    }
  }

  _tick() {
    if (!this._running) return;
    // Re-arm immediately so the loop keeps running even if a callback throws.
    this._rafId = requestAnimationFrame(this._tick);

    const now = performance.now();
    const realDt = (now - this._lastMs) / 1000; // ms -> seconds
    this._lastMs = now;

    // Paused: keep the last frame, advance no time. (We still re-armed the rAF
    // above so we notice when the tab comes back; the visibility handler resets
    // the timestamp, but resetting _lastMs here also keeps realDt sane.)
    if (document.hidden) return;

    // Fixed-step simulation: feed clamped real time into the accumulator, then
    // drain it in exact FIXED_DT chunks.
    this._acc += Math.min(realDt, ACCUMULATOR_CLAMP);
    while (this._acc >= FIXED_DT) {
      this.onFixed(FIXED_DT);
      this._acc -= FIXED_DT;
    }

    // Per-frame (frame-rate-dependent) update, then draw.
    this.onFrame(realDt);
    this.renderer.render(this.scene, this.camera);
  }
}
