// SceneTransition.js — a "moving-day" curtain flourish for live relocations.
//
// When the player relocates the stand WHILE the diorama is live, popping the
// new skyline/road/traffic in instantly reads as a glitch. This module fades a
// single fullscreen overlay to opaque (~a quick moving-day curtain), invokes a
// caller-supplied swapFn() at the DARKEST point — that's where main.js does the
// actual scene re-theming (StreetScene rebuild + Traffic.setTheme +
// DayNightCycle tint + Customers palette + welcome toast) — then fades the
// curtain back out to reveal the new location.
//
// DESIGN / CONSTRAINTS
//   • UI/engine layer, NOT src/world. It only owns one DOM <div> overlay; it
//     touches NO Three scene, NO camera (SceneEnv's fixed-camera contract is
//     untouched), NO sim/balance, NO EventBus. main.js drives it by calling
//     play().
//   • ZERO per-frame cost. The fade is a pure CSS opacity transition; we listen
//     for `transitionend` (with a timeout safety net) — there is no
//     requestAnimationFrame loop and nothing runs while idle.
//   • Pooled DOM: the overlay element + handlers are created ONCE in the
//     constructor and reused. play() only toggles classes/opacity.
//   • Safe to call repeatedly: a fresh play() while one is mid-flight cancels
//     the in-flight sequence cleanly (no double-swap, latest call wins) and
//     restarts from the current opacity.
//   • Respects prefers-reduced-motion: collapses to an instant swap (swapFn run
//     synchronously, no visible fade) so motion-sensitive players are unaffected.
//
// PUBLIC API
//   const transition = new SceneTransition({ host, color, fadeMs });
//     host   : optional Element to append the overlay to (default document.body)
//     color  : optional CSS color for the curtain (default warm cream-dark)
//     fadeMs : optional one-way fade duration in ms (default 240; clamped 120..600)
//   transition.play(swapFn) -> Promise<void>
//     Fades to opaque, runs swapFn() exactly once at peak opacity, fades back.
//     Returns a Promise that resolves after the curtain is fully clear again
//     (or immediately after the swap under reduced-motion). swapFn errors are
//     swallowed (logged once) so a bad swap can never strand an opaque curtain.
//   transition.destroy()
//     Cancels any in-flight play and removes the overlay (for teardown/tests).

// One-way fade duration default + clamp. A relocation flourish wants to be
// quick (a beat, not a scene wipe): ~200-300ms each way reads as an event
// without stalling play.
const DEFAULT_FADE_MS = 240;
const MIN_FADE_MS = 120;
const MAX_FADE_MS = 600;

// Safety-net slack added to the CSS duration before we force-resolve a fade in
// case `transitionend` never fires (display:none mid-transition, reduced GPU,
// background tab). Keeps the curtain from ever getting stuck.
const TRANSITION_SAFETY_SLACK_MS = 80;

// Default curtain color: a deep warm tone that matches the game's cream/lemon
// theme (rather than a flat black) so the moving-day beat feels in-world.
const DEFAULT_CURTAIN_COLOR = '#1B2A4A';

// matchMedia('(prefers-reduced-motion: reduce)') guarded once per play() — same
// shape as Spotlight.js so behavior is consistent across the UI.
function prefersReducedMotion() {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch (_) {
    return false;
  }
}

export class SceneTransition {
  constructor(opts = {}) {
    const {
      host = (typeof document !== 'undefined' ? document.body : null),
      color = DEFAULT_CURTAIN_COLOR,
      fadeMs = DEFAULT_FADE_MS,
    } = opts;

    // Clamp the fade to the sane flourish band; coerce a bad number to default.
    const ms = Number(fadeMs);
    this._fadeMs = Number.isFinite(ms)
      ? Math.max(MIN_FADE_MS, Math.min(MAX_FADE_MS, ms))
      : DEFAULT_FADE_MS;

    // Per-run token: every play() bumps this so a stale transitionend / timeout
    // from a cancelled run is ignored (latest call wins). Also lets destroy()
    // invalidate everything in flight.
    this._runId = 0;

    // Bookkeeping for the active run so a restart/destroy can tear it down.
    this._timer = null;          // safety-net setTimeout handle
    this._onEnd = null;          // bound transitionend listener (per phase)
    this._settle = null;         // resolve() of the current play() promise

    // ---- the single, reused overlay element ------------------------------
    // Built once; play() only flips opacity + pointer-events. Inline styles so
    // it needs no ui.css rule (mirrors main.js's self-contained banners). It
    // sits above the canvas (z0) and the UI overlay (z10) but BELOW modals
    // (z20) and the tutorial (z40) — a relocation only happens from the live
    // diorama, never over a modal/tutorial, and we never want to hide those.
    this._el = null;
    if (host && typeof document !== 'undefined') {
      const el = document.createElement('div');
      el.id = 'scene-transition';
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = [
        'position:fixed', 'inset:0',
        'z-index:15',                 // above HUD/side-panel (z10), below modals (z20)
        `background:${color}`,
        'opacity:0',
        'pointer-events:none',        // never steal clicks while clear
        'will-change:opacity',
        `transition:opacity ${this._fadeMs}ms ease`,
      ].join(';');
      this._el = el;
      try {
        host.appendChild(el);
      } catch (_) {
        // host detached / DOM unavailable — play() degrades to instant swap.
        this._el = null;
      }
    }
  }

  // play(swapFn) — run the moving-day flourish. Resolves when the curtain is
  // clear again. swapFn is invoked exactly once at peak opacity. Safe to call
  // again before a prior play() finishes (the prior run is cancelled cleanly).
  play(swapFn) {
    const swap = typeof swapFn === 'function' ? swapFn : null;

    // Cancel any in-flight run: invalidate its token, clear its timer/listener,
    // and resolve its promise so a caller awaiting it is never left hanging.
    this._cancelActive();

    const runId = ++this._runId;

    // No overlay (DOM unavailable) OR reduced-motion → instant swap, no fade.
    // This keeps motion-sensitive players (and headless tools) on the exact
    // same visual outcome minus the curtain, and adds zero cost.
    if (!this._el || prefersReducedMotion()) {
      this._runSwap(swap);
      return Promise.resolve();
    }

    const el = this._el;

    return new Promise((resolve) => {
      this._settle = resolve;

      // Phase 1: fade IN to opaque. At transitionend (or safety timeout) we run
      // the swap at peak darkness, then kick Phase 2.
      const onFadedIn = () => {
        if (runId !== this._runId) return; // a newer play() superseded us
        this._clearPhase();
        this._runSwap(swap);
        this._fadeOut(runId);
      };

      this._beginPhase(el, onFadedIn);
      el.style.pointerEvents = 'auto'; // block clicks on the swapping scene
      // Force a reflow so the opacity change animates from 0 even if we just
      // reset it in a cancel (otherwise the browser may batch 0->1 with no
      // transition). Reading offsetWidth is the standard flush.
      void el.offsetWidth;
      el.style.opacity = '1';
    });
  }

  // ---- phase 2: fade OUT back to transparent ------------------------------
  _fadeOut(runId) {
    const el = this._el;
    if (!el || runId !== this._runId) return;

    const onFadedOut = () => {
      if (runId !== this._runId) return;
      this._clearPhase();
      el.style.pointerEvents = 'none';
      const done = this._settle;
      this._settle = null;
      if (done) done();
    };

    this._beginPhase(el, onFadedOut);
    void el.offsetWidth;
    el.style.opacity = '0';
  }

  // ---- shared phase helpers -----------------------------------------------
  // Attach a one-shot transitionend listener + a safety-net timeout so a fade
  // always completes even if transitionend is dropped (tab switch, etc.).
  _beginPhase(el, onComplete) {
    this._clearPhase();

    const handler = (e) => {
      // Ignore bubbled transitions from children (we only animate `opacity` on
      // the overlay itself).
      if (e && e.target !== el) return;
      if (e && e.propertyName && e.propertyName !== 'opacity') return;
      onComplete();
    };
    this._onEnd = handler;
    try {
      el.addEventListener('transitionend', handler);
    } catch (_) {
      // listener unsupported — the timeout below still drives completion.
    }

    this._timer = setTimeout(onComplete, this._fadeMs + TRANSITION_SAFETY_SLACK_MS);
  }

  // Detach the current phase's listener + timer (idempotent).
  _clearPhase() {
    if (this._timer != null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._onEnd && this._el) {
      try {
        this._el.removeEventListener('transitionend', this._onEnd);
      } catch (_) { /* already detached */ }
    }
    this._onEnd = null;
  }

  // Run the caller's swap exactly once, swallowing errors so a bad swap can
  // never strand an opaque curtain (we still log once for developers).
  _runSwap(swap) {
    if (!swap) return;
    try {
      swap();
    } catch (err) {
      try {
        // eslint-disable-next-line no-console
        console.error('[SceneTransition] swapFn threw during relocation:', err);
      } catch (_) { /* console unavailable */ }
    }
  }

  // Tear down whatever run is active: stop its phase, snap the curtain clear,
  // and resolve its pending promise so awaiters never hang.
  _cancelActive() {
    this._clearPhase();
    if (this._el) {
      // Snap to clear without animating (the new run, if any, re-forces a
      // reflow before fading from 0).
      this._el.style.transition = 'none';
      this._el.style.opacity = '0';
      this._el.style.pointerEvents = 'none';
      void this._el.offsetWidth;
      this._el.style.transition = `opacity ${this._fadeMs}ms ease`;
    }
    const settle = this._settle;
    this._settle = null;
    if (settle) settle();
  }

  // destroy() — cancel any run and remove the overlay (teardown/tests). Idempotent.
  destroy() {
    this._runId++;          // invalidate everything in flight
    this._cancelActive();
    if (this._el) {
      try { this._el.remove(); } catch (_) { /* already gone */ }
      this._el = null;
    }
  }
}
