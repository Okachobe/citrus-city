// Sfx.js — procedural sound effects via the Web Audio API (CONTRACT §1, §10).
//
// All sound in this game is synthesized at runtime: there are NO audio assets
// (the contract forbids external image/audio/font URLs). Every sound here is
// built from oscillators / noise buffers + gain envelopes, so the whole audio
// layer ships as a few hundred bytes of code and nothing to download.
//
// Lifecycle: a browser will not let an AudioContext make sound until the page
// has had a real user gesture. So we create the context lazily on the first
// call to resume()/sale()/pour()/setRain() and (re)resume() it whenever it is
// suspended. main.js wires resume() to the first click/keypress.
//
// Robustness: audio is a nice-to-have, never load-bearing. Some environments
// block Web Audio entirely (no AudioContext, autoplay policy, an exception
// mid-synthesis). EVERY public method is guarded so a failure degrades to
// silence and never throws into the game loop or the event handlers in main.js.
//
// Depends on nothing (no three, no sim) — it is a leaf module driven by main's
// bus subscriptions: SALE/CUSTOMER_SERVED -> sale(), pour cue -> pour(),
// WEATHER (RAIN/STORM) -> setRain(true|false).

export class Sfx {
  constructor() {
    // The AudioContext is created lazily so we never trip autoplay policy at
    // import time. Null until the first user gesture reaches _ensure().
    this._ctx = null;
    // A master gain everything routes through, so we have one place to set the
    // overall volume (and to keep effects from clipping when several stack).
    this._master = null;
    // `false` once we discover audio is unavailable, so we stop retrying.
    this._available = true;

    // Rain ambience is a long-lived graph (looping noise -> filter -> gain) we
    // build once and fade in/out, rather than recreating per toggle. Held here.
    this._rain = null;       // { src, gain, filter } when running, else null
    this._rainOn = false;    // desired state, honored even if ctx not ready yet

    // Cache the looping noise buffer; generating brown noise is a touch of work
    // and the buffer is immutable, so we build it once on demand.
    this._noiseLoopBuf = null;

    // Master volume/mute layer (CONTRACT §12.3). `_volume` is the player's level
    // (0..1); default 0.6 to preserve the original loudness baked into _ensure().
    // `_muted` overrides it to silence. The effective master gain everything is
    // scaled by is `_muted ? 0 : _volume`. Setters apply immediately when the
    // ctx exists (ramped to avoid clicks) and otherwise just store the value so
    // it takes effect when the context is first created.
    this._volume = 0.6;
    this._muted = false;

    // reject() is fired on every balked customer and gets spammy at 4× speed, so
    // it self-throttles: we remember the last time it played (performance.now(),
    // ms) and ignore calls that arrive within _rejectGapMs of it.
    this._lastRejectMs = -1e9;
    this._rejectGapMs = 220;
  }

  // resume() — create (if needed) and resume the AudioContext. Safe to call
  // repeatedly; main.js calls it on the first user gesture and may call it again
  // on later gestures. Returns nothing; never throws.
  resume() {
    const ctx = this._ensure();
    if (!ctx) return;
    // resume() returns a promise; swallow rejection (some browsers reject if the
    // context is already running or was closed).
    if (ctx.state === 'suspended') {
      try { ctx.resume().catch(() => {}); } catch (_) { /* ignore */ }
    }
    // If rain was requested before the context existed, start it now.
    if (this._rainOn && !this._rain) this._startRain();
  }

  // sale() — a short, bright "ka-ching": two quick metallic blips (a square +
  // a detuned saw an octave up) with a fast pluck envelope. Reads like a cash
  // register / coin chime. Each call builds throwaway nodes that auto-stop.
  sale() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;

      // A coin "ding" is two close pitches struck in quick succession. We use a
      // mostly-fifth interval (≈ G6 then a higher partial) for that till-bell
      // ring. Each note: osc -> per-note gain (pluck envelope) -> master.
      const ding = (freq, start, dur, type, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0 + start);
        // Pluck envelope: instant attack, quick exponential-ish decay done with
        // linear ramps (cheap, and the contract specifically calls for
        // linearRampToValueAtTime). Start from ~0 to avoid a click.
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.005);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };

      // "ka" — short lower blip; "ching" — brighter, longer ring a fifth+ up.
      ding(988, 0.0, 0.10, 'square', 0.22);  // B5-ish
      ding(1480, 0.06, 0.22, 'sawtooth', 0.18); // ~F#6 overtone for the shimmer
    } catch (_) {
      // Any synthesis hiccup: fail silent.
    }
  }

  // pour() — a soft white-noise burst pushed through a lowpass to read like
  // liquid being poured (a breathy "shhhh" that swells then tails off).
  pour() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 0.45;

      const src = ctx.createBufferSource();
      src.buffer = this._makeNoiseBuffer(ctx, dur, false); // white, short, one-shot

      // Lowpass tames the harsh top end so it sounds wet, not hissy. We sweep
      // the cutoff down a little over the pour for a "settling" feel.
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1400, t0);
      filter.frequency.linearRampToValueAtTime(700, t0 + dur);
      filter.Q.value = 0.7;

      // Swell-in / tail-out envelope so it doesn't start or end with a click.
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.16, t0 + 0.08);
      g.gain.linearRampToValueAtTime(0.0001, t0 + dur);

      src.connect(filter).connect(g).connect(this._master);
      src.start(t0);
      src.stop(t0 + dur + 0.02);
    } catch (_) {
      // fail silent
    }
  }

  // setRain(on) — toggle a low-gain looping rain ambience (brown-ish noise
  // through a lowpass). Idempotent: calling with the current state is a no-op.
  // If the context isn't ready yet (no gesture), we remember the desire in
  // `_rainOn` and start it from resume() once audio is unlocked.
  setRain(on) {
    on = !!on;
    this._rainOn = on;
    const ctx = this._ensure();
    if (!ctx) return; // remembered; will start on resume()
    try {
      if (on) this._startRain();
      else this._stopRain();
    } catch (_) {
      // fail silent
    }
  }

  // ---- new cues (CONTRACT §12.3) -----------------------------------------
  //
  // Each cue below is the same shape as sale()/pour(): _ensure() the context,
  // then build throwaway oscillator/buffer nodes inside a try/catch, give each a
  // pluck/swell gain envelope, route through this._master, and schedule a stop()
  // so nothing leaks. All fail silent — never throw into the bus subscriptions.
  //
  // Small shared helper to play one enveloped tone. Defined inline per call so
  // it captures the call's t0/ctx; kept tiny so the per-cue code reads clearly.

  // purchase() — bright ascending two-note confirm (≈660→880 Hz triangle). Played
  // when a player spend/commit succeeds (restock/upgrade/relocate).
  purchase() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const note = (freq, start, dur, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.01);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      note(660, 0.0, 0.12, 0.16);  // E5
      note(880, 0.09, 0.16, 0.16); // A5 — the lift that says "done"
    } catch (_) {
      // fail silent
    }
  }

  // error() — short low "denied" buzz (≈165 Hz square, ~0.14 s). Played when a
  // player action is refused (not enough cash, at capacity, already owned).
  error() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 0.14;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(165, t0);
      // A small downward nudge makes it read as a flat "nope" rather than a beep.
      osc.frequency.linearRampToValueAtTime(150, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.12, t0 + 0.01);
      g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g).connect(this._master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch (_) {
      // fail silent
    }
  }

  // reject(reason) — quiet descending two-tone for a balked customer. Rejections
  // are frequent (especially at 4× speed), so this SELF-THROTTLES: calls within
  // _rejectGapMs of the last one are ignored, and the peak is kept very low so a
  // burst never becomes fatiguing. `reason` optionally nudges the start pitch so
  // different balk reasons sound subtly distinct.
  reject(reason) {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      // Throttle on wall-clock (performance.now() is permitted in src/audio/*).
      const now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now()
        : ctx.currentTime * 1000;
      if (now - this._lastRejectMs < this._rejectGapMs) return;
      this._lastRejectMs = now;

      const t0 = ctx.currentTime;
      // Tiny per-reason detune (deterministic, no rng needed): map the reason
      // string to a small offset so OUT_OF_STOCK vs TOO_PRICEY etc. differ a bit.
      const tweak = typeof reason === 'string' && reason.length
        ? (reason.charCodeAt(0) % 5) * 8
        : 0;
      const note = (freq, start, dur) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(0.05, t0 + start + 0.01); // low peak
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      note(380 + tweak, 0.0, 0.09);   // higher then...
      note(300 + tweak, 0.07, 0.11);  // ...lower — a small "aw" sag.
    } catch (_) {
      // fail silent
    }
  }

  // milestone() — celebratory ascending triad (C5–E5–G5) with a final octave for
  // sparkle, ~0.5 s total. Played when a net-worth milestone is crossed.
  milestone() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const note = (freq, start, dur, peak, type) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.01);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      note(523.25, 0.00, 0.18, 0.18, 'triangle'); // C5
      note(659.25, 0.12, 0.18, 0.18, 'triangle'); // E5
      note(783.99, 0.24, 0.22, 0.18, 'triangle'); // G5
      note(1046.5, 0.36, 0.26, 0.14, 'sine');     // C6 shimmer to close
    } catch (_) {
      // fail silent
    }
  }

  // celebChime() — a soft, sparkly "ooh!" for a rare celebrity vehicle sighting
  // (Traffic onCelebrity). Lighter and airier than milestone(): two gentle sine
  // notes a sixth apart with a delicate detuned shimmer on top, low peaks so it
  // delights without interrupting. ~0.6 s. Same throwaway-node shape as the rest;
  // fail silent.
  celebChime() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const note = (freq, start, dur, peak, type) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.015);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      note(659.25, 0.00, 0.22, 0.13, 'sine');     // E5
      note(987.77, 0.10, 0.30, 0.13, 'sine');     // B5 — a bright lift
      note(1318.5, 0.20, 0.34, 0.07, 'triangle'); // E6 sparkle to top it off
      note(1322.5, 0.20, 0.34, 0.05, 'sine');     // slight detune = shimmer
    } catch (_) {
      // fail silent
    }
  }

  // ---- themed celebrity-vehicle cues (locationThemes celebSoundKey) ---------
  //
  // One zero-arg cue per celebrity kind, keyed by name in LOCATION_THEMES so
  // main.js calls Sfx[celebSoundKey[kind]]() from onCelebrity(). Each follows
  // the same throwaway-node, fail-silent shape as celebChime(): _ensure() the
  // context, build oscillator/buffer nodes inside try/catch with a pluck/swell
  // gain envelope, route through this._master, and schedule a stop(). Peaks are
  // kept low so a fly-by delights without interrupting play.

  // iceCreamJingle() — suburbs iceCreamTruck. A tinny, nostalgic music-box motif:
  // a quick do-mi-so-do on detuned triangles for a charming wobble. ~0.6 s.
  iceCreamJingle() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const note = (freq, start, dur, peak, detune) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t0 + start);
        if (detune) osc.detune.setValueAtTime(detune, t0 + start); // music-box wobble
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.006);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      // do-mi-so-do up an octave: C6, E6, G6, C7 — bright, tinny, brief.
      note(1046.5, 0.00, 0.14, 0.10, +6);
      note(1318.5, 0.14, 0.14, 0.10, -6);
      note(1568.0, 0.28, 0.14, 0.09, +6);
      note(2093.0, 0.42, 0.18, 0.08, -6);
    } catch (_) {
      // fail silent
    }
  }

  // cargoRattle() — suburbs movingVan. Low wooden thuds + a brief stutter of
  // detuned blips, like boxes shifting in an over-stuffed van. ~0.5 s.
  cargoRattle() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const thud = (freq, start, dur, peak, type, detune) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0 + start);
        if (detune) osc.detune.setValueAtTime(detune, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.004);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      // Two low square thuds, then a quick stutter of short detuned triangle blips.
      thud(110, 0.00, 0.09, 0.13, 'square', 0);
      thud(98,  0.10, 0.09, 0.12, 'square', 0);
      thud(150, 0.22, 0.04, 0.07, 'triangle', +20);
      thud(140, 0.28, 0.04, 0.07, 'triangle', -20);
      thud(160, 0.34, 0.05, 0.06, 'triangle', +15);
    } catch (_) {
      // fail silent
    }
  }

  // soapboxWhoosh() — suburbs soapboxRacer. A single tone sweeping up in pitch
  // over ~0.4 s with a soft fade — a downhill coast-by. Low peak.
  soapboxWhoosh() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 0.40;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, t0);
      osc.frequency.linearRampToValueAtTime(880, t0 + dur); // rising rush past
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.10, t0 + 0.06);
      g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g).connect(this._master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch (_) {
      // fail silent
    }
  }

  // limoGlide() — downtown stretchLimo. A smooth, classy low sine swell: a
  // confident descending interval that settles, with a soft pad attack/release.
  // ~0.7 s, understated.
  limoGlide() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const swell = (freq, start, dur, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.10); // soft pad attack
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      swell(330, 0.00, 0.40, 0.12); // E4 — a confident opening...
      swell(262, 0.20, 0.50, 0.12); // ...settling down to C4 (classy descent)
    } catch (_) {
      // fail silent
    }
  }

  // foodTruckChime() — downtown hotDogTruck. A friendly service-bell ding-ding:
  // two bright bell-like notes an octave apart with quick decay. ~0.4 s.
  foodTruckChime() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const ding = (freq, start, dur, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.005);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      // Counter bell: a bright note, then the same an octave up — "ding-ding!".
      ding(1046.5, 0.00, 0.16, 0.14); // C6
      ding(2093.0, 0.12, 0.18, 0.10); // C7 — the second, brighter tap
    } catch (_) {
      // fail silent
    }
  }

  // cyberWhirr() — downtown cyberWedge (existing kind, new themed cue). A
  // futuristic electric whirr: a saw tone gliding up then down (an EV spool-up)
  // with a slight metallic detune. ~0.5 s. Replaces celebChime for cyberWedge.
  cyberWhirr() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 0.50;
      const spool = (base, peak, detune) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sawtooth';
        if (detune) osc.detune.setValueAtTime(detune, t0); // metallic layer
        osc.frequency.setValueAtTime(base, t0);
        osc.frequency.linearRampToValueAtTime(base * 3, t0 + 0.30); // spool up...
        osc.frequency.linearRampToValueAtTime(base * 1.6, t0 + dur); // ...ease down
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(peak, t0 + 0.04);
        g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      };
      spool(300, 0.09, 0);   // main whirr
      spool(300, 0.05, +18); // detuned metallic shimmer on top
    } catch (_) {
      // fail silent
    }
  }

  // carriageClop() — oldsquare horseCarriage. Wooden clip-clop: four short
  // percussive woodblock-like ticks in a clop-clop clop-clop rhythm. ~0.7 s.
  carriageClop() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const clop = (freq, start, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        // Quick downward chirp gives each tick a hard woodblock "tok".
        osc.frequency.setValueAtTime(freq, t0 + start);
        osc.frequency.linearRampToValueAtTime(freq * 0.6, t0 + start + 0.04);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.003);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + 0.05);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + 0.07);
      };
      // clop-clop ... clop-clop — paired ticks, the high then a lower partner.
      clop(440, 0.00, 0.12);
      clop(330, 0.12, 0.11);
      clop(440, 0.38, 0.12);
      clop(330, 0.50, 0.11);
    } catch (_) {
      // fail silent
    }
  }

  // vintagePurr() — oldsquare vintageRoadster. A low warm idle that revs up a
  // little then settles, with a slight frequency wobble for a putt-putt. ~0.6 s.
  vintagePurr() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 0.60;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      // Idle, blip up (a little rev), settle — with a couple of wobble points.
      osc.frequency.setValueAtTime(90, t0);
      osc.frequency.linearRampToValueAtTime(140, t0 + 0.18); // rev up
      osc.frequency.linearRampToValueAtTime(105, t0 + 0.34); // putt
      osc.frequency.linearRampToValueAtTime(120, t0 + 0.46); // putt
      osc.frequency.linearRampToValueAtTime(95,  t0 + dur);  // settle
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.10, t0 + 0.05);
      g.gain.linearRampToValueAtTime(0.07, t0 + 0.40);
      g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g).connect(this._master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch (_) {
      // fail silent
    }
  }

  // clownHorn() — oldsquare tinyClownCar. A silly bulb-horn honk: two short
  // comedic "aooga" tones (square, quick downward pitch bend). ~0.4 s.
  clownHorn() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const honk = (start, hi, lo, dur, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(hi, t0 + start);
        osc.frequency.linearRampToValueAtTime(lo, t0 + start + dur); // "aoo-ga" bend
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.01);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      honk(0.00, 440, 300, 0.16, 0.12); // aoo-ga
      honk(0.20, 420, 280, 0.16, 0.11); // aoo-ga (slightly lower echo)
    } catch (_) {
      // fail silent
    }
  }

  // zamboniHum() — stadium zamboniResurfacer. A slow mechanical hum: a steady
  // low drone with a gentle amplitude wobble (idling utility motor), fading out.
  // ~0.7 s.
  zamboniHum() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 0.70;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(82, t0); // low steady drone
      // Amplitude wobble: ramp up, dip, up, dip — a lumbering idle — then fade.
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.11, t0 + 0.08);
      g.gain.linearRampToValueAtTime(0.07, t0 + 0.24);
      g.gain.linearRampToValueAtTime(0.11, t0 + 0.40);
      g.gain.linearRampToValueAtTime(0.07, t0 + 0.56);
      g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g).connect(this._master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch (_) {
      // fail silent
    }
  }

  // mascotFanfare() — stadium mascotMobile. A short comedic fanfare: three
  // rising bright notes like a stubby trumpet call, a touch goofy. ~0.6 s.
  mascotFanfare() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const blat = (freq, start, dur, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sawtooth'; // brassy, stubby-trumpet edge
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.02);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      // Bugle-ish rising call: G4, C5, then a held E5 to top it (a bit goofy).
      blat(392.0, 0.00, 0.14, 0.10);
      blat(523.25, 0.14, 0.14, 0.10);
      blat(659.25, 0.28, 0.28, 0.10);
    } catch (_) {
      // fail silent
    }
  }

  // blimpDrone() — stadium blimpFlatbed. A deep airy drone: a very low sine with
  // a soft tremolo and a faint high overtone, evoking a distant blimp. ~0.8 s.
  blimpDrone() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 0.80;
      // Low body with a tremolo (gain wobble); plus a faint high overtone.
      const low = ctx.createOscillator();
      const lg = ctx.createGain();
      low.type = 'sine';
      low.frequency.setValueAtTime(70, t0);
      lg.gain.setValueAtTime(0.0001, t0);
      lg.gain.linearRampToValueAtTime(0.12, t0 + 0.10);
      lg.gain.linearRampToValueAtTime(0.08, t0 + 0.32); // tremolo dip
      lg.gain.linearRampToValueAtTime(0.12, t0 + 0.52); // tremolo swell
      lg.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      low.connect(lg).connect(this._master);
      low.start(t0);
      low.stop(t0 + dur + 0.02);

      const hi = ctx.createOscillator();
      const hg = ctx.createGain();
      hi.type = 'sine';
      hi.frequency.setValueAtTime(280, t0); // faint airy overtone
      hg.gain.setValueAtTime(0.0001, t0);
      hg.gain.linearRampToValueAtTime(0.03, t0 + 0.12);
      hg.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      hi.connect(hg).connect(this._master);
      hi.start(t0);
      hi.stop(t0 + dur + 0.02);
    } catch (_) {
      // fail silent
    }
  }

  // engineRev() — stadium monster (existing kind, new themed cue). A throaty
  // engine rev: a low saw that revs up sharply then drops, with a gritty detuned
  // layer. ~0.6 s. Replaces celebChime for monster.
  engineRev() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 0.60;
      const rev = (base, peak, detune) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sawtooth';
        if (detune) osc.detune.setValueAtTime(detune, t0); // gritty layer
        osc.frequency.setValueAtTime(base, t0);
        osc.frequency.linearRampToValueAtTime(base * 2.4, t0 + 0.22); // rev up hard
        osc.frequency.linearRampToValueAtTime(base * 1.1, t0 + dur);  // drop off
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(peak, t0 + 0.04);
        g.gain.linearRampToValueAtTime(peak * 0.7, t0 + 0.30);
        g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      };
      rev(70, 0.13, 0);   // throaty fundamental
      rev(70, 0.07, +25); // detuned grit
    } catch (_) {
      // fail silent
    }
  }

  // touristHonk() — RUNNING_GAG lostTouristVan (cross-location). A meek,
  // apologetic double toot: two short soft mid beeps, the second slightly lower
  // (a hesitant "beep-beep?"). ~0.4 s, low peak.
  touristHonk() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const toot = (freq, start, dur, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle'; // soft, polite
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.01);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      toot(520, 0.00, 0.10, 0.08); // beep
      toot(470, 0.16, 0.12, 0.07); // beep? (slightly lower, hesitant)
    } catch (_) {
      // fail silent
    }
  }

  // win() — larger fanfare: an arpeggio climbing two octaves over ~1.2 s with a
  // little detuned shimmer on the top note. Played once when the game is won.
  win() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const note = (freq, start, dur, peak, type) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.012);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      // C major arpeggio up two octaves, then a held + detuned top for shimmer.
      const steps = [523.25, 659.25, 783.99, 1046.5, 1318.5];
      for (let i = 0; i < steps.length; i++) {
        note(steps[i], i * 0.14, 0.20, 0.16, 'triangle');
      }
      note(1046.5, 0.70, 0.55, 0.15, 'sine');       // sustained top
      note(1051.5, 0.70, 0.55, 0.10, 'sine');       // slight detune = shimmer
    } catch (_) {
      // fail silent
    }
  }

  // dayChime() — gentle mellow morning bell (soft sine, ~0.6 s decay, low peak).
  // Played at DAY_START to mark the new morning.
  dayChime() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 0.6;
      const bell = (freq, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(peak, t0 + 0.02);
        g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      };
      bell(880, 0.10);          // A5 fundamental
      bell(1320, 0.04);         // a soft fifth-above partial for a bell timbre
    } catch (_) {
      // fail silent
    }
  }

  // openCue() — short upbeat "open!" blip (~0.3 s): a quick rising pair that says
  // the stand is now serving. Played at OPEN.
  openCue() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const note = (freq, start, dur, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.008);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      note(700, 0.0, 0.10, 0.13);
      note(1050, 0.10, 0.16, 0.13); // up a fifth — bright and brief
    } catch (_) {
      // fail silent
    }
  }

  // dayEnd() — soft descending closing cue (~0.4 s): a gentle two-note sigh that
  // marks the day report. Played at DAY_END.
  dayEnd() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const note = (freq, start, dur, peak) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.linearRampToValueAtTime(peak, t0 + start + 0.012);
        g.gain.linearRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(g).connect(this._master);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      note(587.33, 0.0, 0.18, 0.12);  // D5 down to...
      note(440.00, 0.16, 0.24, 0.12); // ...A4 — a settling resolve.
    } catch (_) {
      // fail silent
    }
  }

  // thunder() — low filtered-noise rumble that swells then tails over ~1 s. A
  // one-shot brown-noise burst through a sweeping lowpass. Defined regardless of
  // wiring (main may invoke it from a WeatherFX onFlash callback). Fail silent.
  thunder() {
    const ctx = this._ensure();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const dur = 1.0;

      const src = ctx.createBufferSource();
      src.buffer = this._makeNoiseBuffer(ctx, dur, true); // brown = deep rumble

      // Sweep the cutoff down so the rumble darkens as it fades — distant thunder.
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(420, t0);
      filter.frequency.linearRampToValueAtTime(120, t0 + dur);
      filter.Q.value = 0.4;

      // Swell in fast, then a long tail out.
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.22, t0 + 0.12);
      g.gain.linearRampToValueAtTime(0.0001, t0 + dur);

      src.connect(filter).connect(g).connect(this._master);
      src.start(t0);
      src.stop(t0 + dur + 0.05);
    } catch (_) {
      // fail silent
    }
  }

  // ---- volume / mute (CONTRACT §12.3) ------------------------------------

  // setVolume(v01) — set the player's volume (0..1). Clamps, stores, and (if the
  // context exists and we're not muted) ramps the master to the new level. When
  // muted the value is remembered but the master stays silent. Never throws.
  setVolume(v01) {
    const v = typeof v01 === 'number' && isFinite(v01) ? v01 : 0;
    this._volume = v < 0 ? 0 : v > 1 ? 1 : v;
    this._applyMasterGain();
  }

  // setMuted(bool) — mute/unmute all sound (including the rain ambience, which
  // routes through the same master). Applies immediately when the ctx exists.
  setMuted(bool) {
    this._muted = !!bool;
    this._applyMasterGain();
  }

  // toggleMute() — flip mute and return the new muted state.
  toggleMute() {
    this.setMuted(!this._muted);
    return this._muted;
  }

  // isMuted() — current mute state.
  isMuted() { return this._muted; }

  // getVolume() — current volume (0..1), independent of mute.
  getVolume() { return this._volume; }

  // ---- internals ---------------------------------------------------------

  // _applyMasterGain() — push the current effective gain (_muted?0:_volume) onto
  // the live master node, ramping over ~0.05 s so volume/mute changes don't
  // click. No-op (just keeps the stored value) when the context isn't created
  // yet — _ensure() will read the value when it builds the master. Never throws.
  _applyMasterGain() {
    const ctx = this._ctx;
    const master = this._master;
    if (!ctx || !master) return;
    try {
      const target = this._muted ? 0 : this._volume;
      const t0 = ctx.currentTime;
      master.gain.cancelScheduledValues(t0);
      master.gain.setValueAtTime(master.gain.value, t0);
      master.gain.linearRampToValueAtTime(target, t0 + 0.05);
    } catch (_) {
      // If scheduling is unavailable, set it directly; still fail-silent.
      try { master.gain.value = this._muted ? 0 : this._volume; } catch (_) { /* ignore */ }
    }
  }

  // _ensure() — lazily create the AudioContext + master gain. Returns the
  // context, or null if Web Audio is unavailable/blocked (after which we stop
  // trying). Never throws.
  _ensure() {
    if (this._ctx) return this._ctx;
    if (!this._available) return null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { this._available = false; return null; }
      const ctx = new AC();
      const master = ctx.createGain();
      // Start at the current effective level (volume, or 0 when muted) so the
      // player's persisted preference is honored from the first sound. The 0.6
      // default keeps the original headroom so stacked SFX don't clip.
      master.gain.value = this._muted ? 0 : this._volume;
      master.connect(ctx.destination);
      this._ctx = ctx;
      this._master = master;
      return ctx;
    } catch (_) {
      // Construction can throw under strict autoplay policies; give up quietly.
      this._available = false;
      return null;
    }
  }

  // _makeNoiseBuffer(ctx, seconds, brown) — fill an AudioBuffer with noise.
  // `brown=false` → flat white noise (good for the pour transient).
  // `brown=true`  → brown/red noise (integrated white; darker, rumblier — the
  // body of the rain ambience). We do NOT use Math.random in src/sim/*; this is
  // src/audio/* (browser-only), where Math.random is permitted (CONTRACT §0).
  _makeNoiseBuffer(ctx, seconds, brown) {
    const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    if (brown) {
      // Brown noise = running sum of white noise, leaked toward zero and scaled
      // back up so it doesn't drift to the rails.
      let last = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.5;
      }
    } else {
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  // _startRain() — build (or fade back in) the looping ambience graph. The
  // context must exist (caller checked). Idempotent: if already running, no-op.
  _startRain() {
    const ctx = this._ctx;
    if (!ctx || this._rain) return;

    if (!this._noiseLoopBuf) {
      // 2 s of brown noise, looped — long enough that the loop seam is inaudible
      // under the filter, short enough to keep memory tiny.
      this._noiseLoopBuf = this._makeNoiseBuffer(ctx, 2.0, true);
    }

    const src = ctx.createBufferSource();
    src.buffer = this._noiseLoopBuf;
    src.loop = true;

    // A gentle lowpass turns the noise into a soft, distant "rain on pavement"
    // wash rather than harsh static.
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    filter.Q.value = 0.5;

    // Fade in to the (low) target gain so toggling isn't an abrupt click.
    const g = ctx.createGain();
    const target = 0.10;
    const t0 = ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(target, t0 + 0.6);

    src.connect(filter).connect(g).connect(this._master);
    src.start(t0);

    this._rain = { src, gain: g, filter, target };
  }

  // _stopRain() — fade out and tear down the ambience graph. Idempotent.
  _stopRain() {
    const ctx = this._ctx;
    const rain = this._rain;
    if (!ctx || !rain) return;
    // Detach immediately so a rapid off→on toggle starts a clean new node.
    this._rain = null;
    try {
      const t0 = ctx.currentTime;
      rain.gain.gain.cancelScheduledValues(t0);
      rain.gain.gain.setValueAtTime(rain.gain.gain.value, t0);
      rain.gain.gain.linearRampToValueAtTime(0.0001, t0 + 0.5);
      rain.src.stop(t0 + 0.55); // stop after the fade so we don't click
    } catch (_) {
      // If scheduling fails, force-stop without a fade.
      try { rain.src.stop(); } catch (_) { /* ignore */ }
    }
  }
}
