// Customers.js — pooled, boxy low-poly humanoid rigs that visualise the queue,
// PLUS a separate decorative ambient-pedestrian layer that strolls the sidewalk.
//
// This is a PURELY COSMETIC world module (CONTRACT §6): the simulation in
// BusinessDay is the single source of truth for who is served / rejected, and
// `main.js` drives this class by id through the bus events
// (CUSTOMER_SPAWN/SERVED/REJECTED/LEAVE). We never import the EventBus here and
// we never feed anything back into the sim — if the visual pool is exhausted we
// just skip the visuals and the sim carries on unaffected. We are READ-ONLY on
// sim state: the only sim-derived value we read is the `liveliness` 0..1 hint
// main.js passes into update(), used ONLY to scale ambient-ped density.
//
// Each rig is a chunky 4-part figure (body + head + 2 legs) plus a little emoji
// speech-bubble Sprite. SIM-customer rigs flow through a per-rig state machine
// keyed off the sim outcome (Issues #1/#6/#7):
//
//   APPROACH  -> walk in along the SIDEWALK lane to a peel-off point at the
//                stand's x (this is where the "is this customer interested?"
//                outcome reveals itself)
//   WALK_IN   -> (accepted) peel off the sidewalk and walk UP to the queue slot
//   QUEUE     -> stand in line, shuffle forward; slot 0 == AT_COUNTER
//   SERVED    -> at a DISTINCT service spot in front of the counter: happy bob +
//                😋 bubble, then WALK_OUT (Issue #1: never on the waiting ray)
//   REJECTED  -> at the service spot: a shrug + reason emoji, then WALK_OUT
//   GLANCE    -> (rejected-on-the-sidewalk / balked) slow down on the sidewalk,
//                turn to look at the stand, optional reason puff, then resume
//                strolling off-screen — NEVER marches to the counter (Issue #6)
//   WALK_OUT  -> leave along a SEPARATE exit lane (offset toward the curb) so
//                outgoing rigs never pass through the incoming/queue lane (#7)
//   DESPAWN   -> returned to the pool, hidden, reusable
//
// AMBIENT pedestrians (Issue #6 LOCKED: SCALE WITH TRAFFIC) live in their OWN
// pool with their OWN tuning consts, separate from the MAX_VISIBLE_CUSTOMERS
// sim-rig pool so they never starve real customers. They simply stroll the
// sidewalk lane edge-to-edge and never interact. Their on-screen count tracks
// the `liveliness` hint (denser on busy/sunny days, sparse when slow).
//
// Lanes (Issue #7 — nothing shares one z ray anymore), all derived from the
// stand's servicePoint and the shared StreetScene LAYOUT so a stand/layout move
// re-derives cleanly:
//   • SIDEWALK strolling lane   — LAYOUT.walkLaneZ (ambient + sim approach/glance)
//   • QUEUE / waiting lane       — along +queueDir starting at servicePoint
//   • SERVICE / buyer spot       — pulled ~0.9u toward the counter, OFF the queue ray
//   • WALK_OUT exit lane         — offset toward the curb, distinct from the in lane
//
// Depends only on three + Palette + balance + the StreetScene LAYOUT (CONTRACT
// §6). Browser-side `Math.random` is allowed here (this is /src/world, not
// /src/sim) and is used only for cosmetic per-rig variety: skin/clothing colour,
// gait phase, ambient cadence and small lateral lane spread.

import * as THREE from 'three';
import { COLORS } from '../engine/Palette.js';
import { MAX_VISIBLE_CUSTOMERS, REASON } from '../sim/balance.js';
import { LAYOUT } from './StreetScene.js';
import { LOCATION_THEMES } from './locationThemes.js';

// ---- per-rig states -----------------------------------------------------
const STATE = {
  IDLE: 'IDLE',         // in the pool, hidden, awaiting reuse
  APPROACH: 'APPROACH', // walking in along the sidewalk toward the peel-off point
  WALK_IN: 'WALK_IN',   // peeling off the sidewalk up to the assigned queue slot
  QUEUE: 'QUEUE',       // standing in line (slot 0 == at the counter)
  SERVED: 'SERVED',     // happy bob at the service spot, about to leave
  REJECTED: 'REJECTED', // shrug at the service spot, about to leave
  GLANCE: 'GLANCE',     // balked on the sidewalk: slow, look, then walk on
  WALK_OUT: 'WALK_OUT', // walking off screen along the exit lane
  STROLL: 'STROLL',     // (AMBIENT pool only) stroll the sidewalk lane, never stop
};

// ---- tuning (visual only) -----------------------------------------------
const WALK_SPEED = 3.2;        // world units / second while walking (sim rigs)
const QUEUE_SPACING = 1.1;     // gap between rigs along queueDir (CONTRACT §6)
const SPAWN_OFFSET = 8;        // how far down +X (screen-right) the queue tail /
                               // exit reference sits, inside the ortho frustum.
const ARRIVE_EPS = 0.04;       // distance at which a walk target counts as reached
const REACT_TIME = 1.0;        // seconds the served/rejected reaction plays (at 1x;
                               // scales down with sim speed — see update()).
// QUEUE_MIN_DWELL — seconds (at 1x) the FRONT rig stands at the counter before its
// served/rejected beat fires. Restores the CONTRACT §6 standing-line beat: a rig
// goes APPROACH -> WALK_IN -> QUEUE (waits) -> [dwell] -> reaction at the service
// spot. Scales down with sim speed so the line still flows fast at 2x/4x.
const QUEUE_MIN_DWELL = 0.55;
const GLANCE_TIME = 0.9;       // seconds a balking rig pauses to look (at 1x, scaled)
const LEG_SWING = 0.6;         // max leg pitch (radians) while walking
const GAIT_FREQ = 9.0;         // leg-swing angular frequency
const BOB_FREQ = 9.0;          // served happy-bob frequency
const BOB_HEIGHT = 0.18;       // served happy-bob amplitude (world units)

// ---- lane geometry (Issue #1/#7) ----------------------------------------
// The SERVICE/buyer spot is pulled toward the counter from the waiting line so
// the rig being served/rejected is NEVER on the queue ray. With servicePoint at
// z≈4.9 (post stand-move) and the counter front edge near z≈3.3, this lands the
// buyer ~0.7u in front of the counter — clearly "at the kiosk", clearly off the
// front of the standing line (which begins at servicePoint).
const SERVICE_STANDOFF = 0.9;  // how far toward the counter (−queue... no: −Z) the buyer stands
// The WALK_OUT exit lane is offset toward the curb so outgoing rigs flow on a
// different z than the incoming/queue lane (which sits at servicePoint.z). Exit
// rigs drift to this z first, then run off-screen +X.
const EXIT_LANE_OFFSET = 1.6;  // +Z (toward the sidewalk/curb) from the queue lane
// Sidewalk approach: the peel-off point sits on the sidewalk walking lane at the
// stand's x. Accepted customers come down the sidewalk to here, then turn and
// walk UP (−Z) to their queue slot. Balking customers play their GLANCE here and
// continue along the sidewalk.
const APPROACH_SPREAD = 0.5;   // small ± lateral (z) jitter so approachers don't stack

// ---- ambient pedestrians (Issue #6, LOCKED: scale with traffic) ----------
// A SEPARATE pool from the sim rigs so decorative strollers never starve real
// customers. Density tracks the `liveliness` 0..1 hint main.js feeds update().
const AMBIENT_POOL = 10;        // hard cap on decorative strollers built up front
const AMBIENT_MIN = 0;          // on-screen target when liveliness == 0 (dead day)
const AMBIENT_MAX = 8;          // on-screen target when liveliness == 1 (packed)
const AMBIENT_SPAWN_MIN = 0.9;  // seconds between ambient spawns at high liveliness
const AMBIENT_SPAWN_MAX = 4.5;  // seconds between ambient spawns at low liveliness
const AMBIENT_SPEED_MIN = 1.4;  // per-ped stroll speed range (world u/s)
const AMBIENT_SPEED_MAX = 2.6;
const AMBIENT_LANE_SPREAD = 0.9; // ± lateral (z) spread across the walk lane
const AMBIENT_MARGIN = 1.5;      // extra X beyond the visible road span to spawn/despawn

// emoji shown above a rig for each outcome (CONTRACT §9 feedback glyphs)
const SERVED_EMOJI = '😋';
const REASON_EMOJI = {
  [REASON.BAD_RECIPE]: '🍋',
  [REASON.OUT_OF_STOCK]: '🚫',
  [REASON.LINE_TOO_LONG]: '⏳',
  [REASON.TOO_PRICEY]: '💸',
};

// pick a random element (cosmetic variety only)
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
const rand = (a, b) => a + Math.random() * (b - a);

export class Customers {
  // constructor(scene, palette, { servicePoint, queueDir, onServed })
  //   onServed — optional callback fired the instant a rig plays its served beat
  //     AT THE COUNTER (in _startServed), so the +$ coin / ka-ching / pour land at
  //     the kiosk rather than on entry (Issue #1, mirrors WeatherFX.onFlash). The
  //     world stays bus-free; main.js passes the callback. INVARIANT: it never
  //     fires while the matching rig is still APPROACH/WALK_IN.
  constructor(scene, palette, { servicePoint, queueDir, onServed } = {}) {
    this.scene = scene;
    this.palette = palette;
    this._onServed = typeof onServed === 'function' ? onServed : null;

    // The counter position and the direction the line extends. Clone so we own
    // them; normalise the direction defensively (Vector3 or {x,y,z} both work).
    this.servicePoint = new THREE.Vector3(servicePoint.x, servicePoint.y, servicePoint.z);
    this.queueDir = new THREE.Vector3(queueDir.x, queueDir.y, queueDir.z);
    if (this.queueDir.lengthSq() < 1e-6) this.queueDir.set(1, 0, 0);
    this.queueDir.y = 0;
    this.queueDir.normalize();

    // The X tail the queue/exit reference sits at (kept inside the frustum).
    this._tailX = this.servicePoint.x + this.queueDir.x * SPAWN_OFFSET;

    // DISTINCT service/buyer spot (Issue #1): pulled toward the counter (−Z) from
    // the waiting line so the served/rejected rig never shares the queue ray. The
    // waiting line starts AT servicePoint and grows along +queueDir behind it.
    this._servePoint = this.servicePoint.clone();
    this._servePoint.z = this.servicePoint.z - SERVICE_STANDOFF;

    // Sidewalk peel-off / glance point at the stand's x (Issue #6). Accepted rigs
    // come down the sidewalk to here then turn UP to the queue; balkers glance
    // here and continue. Read the shared LAYOUT so a layout move re-derives.
    this._approachZ = LAYOUT.walkLaneZ;
    // Where ambient + sim rigs enter/leave the sidewalk corridor, well off-screen.
    this._sideEnterX = -(LAYOUT.offscreenX);          // come from screen-left
    this._sideExitX = LAYOUT.offscreenX;              // leave screen-right

    // Reusable scratch vectors so per-frame helpers never allocate (the header
    // guarantees we never allocate during play). Several distinct scratches are
    // required because a target position and a facing direction can both be live
    // within a single rig's update — they must not share one.
    this._tmpSlot = new THREE.Vector3();
    this._tmpDir = new THREE.Vector3();
    this._tmpTarget = new THREE.Vector3();

    // Root group holds the whole crowd so the scene gets one tidy child.
    this.group = new THREE.Group();
    this.group.name = 'Customers';
    scene.add(this.group);

    // Shared emoji-bubble texture cache so identical glyphs reuse one
    // CanvasTexture instead of re-rasterising per rig.
    this._emojiTextures = new Map();

    // Build the fixed-size pool of SIM rigs up front; we never allocate during play.
    this._rigs = [];
    for (let i = 0; i < MAX_VISIBLE_CUSTOMERS; i++) this._rigs.push(this._buildRig());

    // Build the SEPARATE ambient-ped pool (Issue #6). Same rig geometry, own pool.
    this._ambient = [];
    for (let i = 0; i < AMBIENT_POOL; i++) this._ambient.push(this._buildRig());
    this._ambientTimer = 0;       // countdown to the next ambient spawn
    this._liveliness = 0;         // last liveliness hint (0..1), set in update()

    // Per-location AMBIENT-ped palettes (presentation only). main.js calls
    // setAmbientLocation(key) on arrival/relocate to recolor the decorative
    // sidewalk strollers to match the venue (the suburbs crowd dresses unlike
    // the stadium). Left null until set so _randomizeAppearance safely falls
    // back to the default COLORS arrays before the first call. These ONLY
    // affect the ambient pool — the paying queue customers keep COLORS.* (see
    // _randomizeAppearance). Recolor is allocation-free: rig wear/skin
    // materials are per-rig (not Palette-cached), so we just setHex on them.
    this._ambientWear = null;
    this._ambientSkin = null;

    // Active sim rigs in line order (front of the array == front of the queue ==
    // the rig currently AT_COUNTER). Rigs in SERVED/REJECTED/WALK_OUT/GLANCE have
    // already been removed from this list.
    this._queue = [];
    // id -> rig, only for rigs that are still spawning / queueing (so serve/
    // reject can find the exact customer). Cleared when a rig starts leaving.
    this._byId = new Map();

    // Speed-scaled timings, refreshed each update() from the current sim speed
    // (Issue #2). At 1x these equal the base constants; at 4x the react beat and
    // the at-counter dwell shorten 4x so a served rig doesn't linger ~1 real
    // second and the line keeps flowing. WALK_SPEED already scales naturally
    // because update() feeds a speed-scaled dt to the walk integrators.
    this._reactTime = REACT_TIME;
    this._queueDwell = QUEUE_MIN_DWELL;
    this._glanceTime = GLANCE_TIME;
  }

  // ---- public API (called by main from bus events) ----------------------

  // spawn(id): make a free rig walk in ALONG THE SIDEWALK toward the peel-off
  // point. Whether it then peels off to the queue (accepted) or glances and
  // strolls on (rejected-on-arrival) is decided later by the sim event the rig
  // receives while still APPROACH — the sim is authoritative, we only animate.
  // If the pool is exhausted we silently skip — the sim is authoritative.
  spawn(id) {
    const rig = this._rigs.find((r) => r.state === STATE.IDLE);
    if (!rig) return; // pool exhausted: skip visuals, sim continues

    this._randomizeAppearance(rig);
    this._hideBubble(rig);

    rig.id = id;
    rig.state = STATE.APPROACH;
    rig.slot = -1;                       // not yet in the waiting line
    rig.gaitPhase = Math.random() * Math.PI * 2;
    rig.reactTimer = 0;
    rig.queueTimer = 0;                  // at-counter dwell clock (set on QUEUE entry)
    rig.glanceTimer = 0;
    rig.pendingOutcome = null;           // no served/rejected beat queued yet
    rig.laneZ = this._approachZ + rand(-APPROACH_SPREAD, APPROACH_SPREAD);

    // Enter from screen-left along the sidewalk lane, walking toward the stand's x.
    rig.root.position.set(this._sideEnterX, this.servicePoint.y, rig.laneZ);
    rig.root.visible = true;

    this._byId.set(id, rig);
  }

  // serve(id): the matching rig (or the front rig) is destined to buy.
  //
  // We never react instantly: we stash the outcome on the rig and let the state
  // machine play it out at the counter (Issue #3). A rig still APPROACH-ing the
  // sidewalk will, on reaching the peel-off point, see it has a served/accepted
  // outcome and PEEL OFF to the queue; a QUEUE rig carries it until it shuffles
  // to the front and serves its short at-counter dwell. This keeps the chain
  // APPROACH -> WALK_IN -> QUEUE -> at-counter reaction so a real standing line
  // forms, and guarantees onServed never fires before the rig is at the counter.
  serve(id) {
    const rig = this._findForExit(id);
    if (!rig) return;
    rig.pendingOutcome = { kind: 'served' };
    this._ensureAccepted(rig);
  }

  // reject(id, reason): the matching rig (or the front rig) is destined to balk.
  // If the rig is still on the sidewalk (APPROACH) this becomes a GLANCE-and-pass
  // beat (Issue #6): it slows, looks at the stand, optionally shows the reason
  // glyph, then strolls on — it never marches to the counter to shrug. If the rig
  // has already reached the counter (e.g. a stock shift while at the front) it
  // plays the at-counter shrug as before.
  reject(id, reason) {
    const rig = this._findForExit(id);
    if (!rig) return;
    rig.pendingOutcome = { kind: 'rejected', reason };

    // A reject that arrives while the rig is still APPROACH-ing the sidewalk =
    // the glance-and-pass beat. Don't queue it; play the sidewalk beat directly.
    if (rig.state === STATE.APPROACH) {
      this._startGlance(rig, reason);
      return;
    }
    // Otherwise it's a WALK_IN/QUEUE rig that will react at the counter; the
    // pending outcome above is consumed when it reaches the front of the line.
  }

  // leave(id): force the matching rig straight into WALK_OUT (used when the sim
  // despawns a customer without a served/rejected beat of its own). Immediate
  // even mid-approach; clears any pending served/rejected beat that never ran.
  leave(id) {
    const rig = this._takeForExit(id);
    if (!rig) return;
    rig.pendingOutcome = null;
    this._beginWalkOut(rig);
  }

  // setAmbientLocation(key): switch the AMBIENT-ped clothing/skin palette to the
  // venue's pedWear/pedSkin from LOCATION_THEMES (presentation only). Idempotent
  // and allocation-free: it just swaps the two cached array references that
  // _randomizeAppearance reads from when a NEW ambient ped spawns/respawns.
  // Affects ONLY the decorative sidewalk strollers — the paying queue customers
  // always keep COLORS.CUSTOMER_WEAR/SKIN. An unknown/missing key (or a theme
  // lacking the arrays) falls back to the default COLORS arrays. Already-walking
  // peds keep their current colors; they pick up the new palette when they next
  // recycle from the pool, so no per-frame churn.
  setAmbientLocation(key) {
    const theme = LOCATION_THEMES[key];
    this._ambientWear = (theme && theme.pedWear) || COLORS.CUSTOMER_WEAR;
    this._ambientSkin = (theme && theme.pedSkin) || COLORS.CUSTOMER_SKIN;
  }

  // ---- reaction kick-offs (shared by immediate + deferred paths) ----------

  // Mark a rig as ACCEPTED so APPROACH knows to peel off to the queue. Called from
  // serve(): the sim has decided this customer buys. A rig still on the sidewalk
  // keeps walking to the peel-off point, then turns up to its slot; a rig already
  // queued is unaffected (it stays in line). We claim its waiting slot lazily when
  // it actually peels off (so concurrent approachers don't fight over slot ids).
  _ensureAccepted(rig) {
    rig.accepted = true;
  }

  // Begin the happy-served beat AT THE SERVICE SPOT (Issue #1): the rig has been
  // removed from the waiting line and stepped to _servePoint, distinct from the
  // queue ray, so it never overlaps the promoted front rig. Fire onServed here
  // (coin pop + ka-ching + pour in main.js) — reached only from QUEUE, so it can
  // NEVER fire while the rig is APPROACH/WALK_IN (Issue #1 invariant).
  _startServed(rig) {
    rig.pendingOutcome = null;
    rig.state = STATE.SERVED;
    rig.reactTimer = this._reactTime;
    rig.bobPhase = 0;
    rig.root.position.copy(this._servePoint);
    this._faceCounter(rig);
    this._showBubble(rig, SERVED_EMOJI);
    if (this._onServed) this._onServed();
  }

  // Begin the rejected beat AT THE SERVICE SPOT: shrug + reason emoji, then
  // WALK_OUT. Caller has already removed the rig from the active queue. Used for
  // the rarer reject-at-counter path (a sidewalk balk uses _startGlance instead).
  _startRejected(rig, reason) {
    rig.pendingOutcome = null;
    rig.state = STATE.REJECTED;
    rig.reactTimer = this._reactTime;
    rig.shrugPhase = 0;
    rig.root.position.copy(this._servePoint);
    this._faceCounter(rig);
    this._showBubble(rig, REASON_EMOJI[reason] || '🚫');
  }

  // Begin the sidewalk GLANCE beat (Issue #6): the balking rig stops where it is
  // on the sidewalk, turns to face the stand, shows the reason glyph, pauses, and
  // then resumes strolling off-screen along the sidewalk — it never approaches
  // the counter. Removes it from byId so a later leave() for the same id no-ops.
  _startGlance(rig, reason) {
    rig.pendingOutcome = null;
    rig.state = STATE.GLANCE;
    rig.glanceTimer = this._glanceTime;
    this._restLegs(rig);
    this._faceCounter(rig); // turn to look at the stand (−Z toward the counter)
    if (reason) this._showBubble(rig, REASON_EMOJI[reason] || '🚫');
    this._byId.delete(rig.id);
  }

  // Send a rig into WALK_OUT: first drift to the exit lane (offset toward the
  // curb so it doesn't cross the in/queue lane), then run off-screen +X.
  _beginWalkOut(rig) {
    rig.state = STATE.WALK_OUT;
    rig.exitZ = this.servicePoint.z + EXIT_LANE_OFFSET;
    this._hideBubble(rig);
  }

  // update(dt, speed, liveliness): advance every active rig + ambient ped. `dt`
  // is the ALREADY-SPEED-SCALED sim seconds main.js feeds while OPEN (dt*speed);
  // `speed` (1|2|4, default 1) shortens the react/dwell/glance beats and raises
  // the dt clamp/substep at high speed (Issue #2). `liveliness` (0..1, default 0)
  // is a READ-ONLY hint from main.js (derived from sim traffic/weather) that ONLY
  // scales ambient-ped density — we never write sim state and nothing here feeds
  // back into the sim.
  update(dt, speed = 1, liveliness = 0) {
    const spd = speed > 0 ? speed : 1;
    this._liveliness = liveliness < 0 ? 0 : liveliness > 1 ? 1 : liveliness;

    // React/dwell/glance beats run on the sim clock so the line flows faster at
    // high speed: scaling the durations down by `spd` makes a beat take ~1/spd
    // the wall-clock it does at 1x.
    this._reactTime = REACT_TIME / spd;
    this._queueDwell = QUEUE_MIN_DWELL / spd;
    this._glanceTime = GLANCE_TIME / spd;

    // Clamp the incoming (scaled) dt against a tab-restore teleport, scaled with
    // speed so a normal 4x frame isn't falsely capped. Then SUBSTEP large frames
    // at a fixed 1x-sized slice so walk integration stays smooth.
    let remaining = Math.min(dt, 0.1 * spd);
    const SUBSTEP = 0.05; // max sim-seconds advanced per integration pass
    while (remaining > 1e-6) {
      const d = remaining > SUBSTEP ? SUBSTEP : remaining;
      remaining -= d;
      this._stepRigs(d);
      this._stepAmbient(d);
    }
  }

  // Advance every active SIM rig by a single (already-clamped/substepped) slice.
  _stepRigs(d) {
    for (const rig of this._rigs) {
      switch (rig.state) {
        case STATE.APPROACH:  this._updateApproach(rig, d); break;
        case STATE.WALK_IN:   this._updateWalkIn(rig, d); break;
        case STATE.QUEUE:     this._updateQueue(rig, d); break;
        case STATE.SERVED:    this._updateServed(rig, d); break;
        case STATE.REJECTED:  this._updateRejected(rig, d); break;
        case STATE.GLANCE:    this._updateGlance(rig, d); break;
        case STATE.WALK_OUT:  this._updateWalkOut(rig, d); break;
        default: break; // IDLE: nothing to do
      }
    }
  }

  // ---- state updates ------------------------------------------------------

  // Walk down the sidewalk lane toward the peel-off point at the stand's x.
  _updateApproach(rig, dt) {
    const target = this._tmpTarget.set(this.servicePoint.x, this.servicePoint.y, rig.laneZ);
    const reached = this._walkToward(rig, target, dt);
    this._animateLegs(rig, dt);
    if (!reached) return;

    // Reached the peel-off point. If the sim has already accepted this rig, peel
    // off the sidewalk and walk UP to a queue slot. If a reject already arrived it
    // was handled in reject() (GLANCE) and we never get here. If no outcome yet,
    // keep waiting AT the peel-off point (idle in place) until the sim decides.
    if (rig.accepted) {
      this._restLegs(rig);
      rig.slot = this._queue.length;     // claim the next open waiting slot now
      this._queue.push(rig);
      rig.state = STATE.WALK_IN;
    } else {
      // Decision pending: dwell at the peel-off point facing the stand.
      this._restLegs(rig);
      this._faceCounter(rig);
    }
  }

  _updateWalkIn(rig, dt) {
    const target = this._slotPosition(rig.slot);
    const reached = this._walkToward(rig, target, dt);
    this._animateLegs(rig, dt);
    if (!reached) return;

    this._restLegs(rig);
    this._faceCounter(rig);

    // Arrived at the slot: JOIN THE LINE. The served beat only fires once the rig
    // has shuffled to the front (slot 0) and served its short at-counter dwell.
    rig.state = STATE.QUEUE;
    rig.queueTimer = this._queueDwell;
  }

  _updateQueue(rig, dt) {
    // The line may have advanced (front rigs left): glide toward the current slot
    // position so the queue closes gaps smoothly.
    const target = this._slotPosition(rig.slot);
    const reached = this._walkToward(rig, target, dt);
    if (!reached) {
      this._animateLegs(rig, dt);
      this._faceAlong(rig, this._tmpDir.copy(this.queueDir).negate());
      return;
    }

    this._restLegs(rig);
    this._faceCounter(rig);

    // Only the FRONT rig (slot 0 == AT_COUNTER) can be served/rejected. A pending
    // outcome on a rig further back simply waits there in line until it advances.
    if (rig.slot !== 0 || !rig.pendingOutcome) return;

    // At the counter with a decided outcome: serve the short dwell, then play the
    // reaction AT THE SERVICE SPOT (off the queue ray, Issue #1).
    rig.queueTimer -= dt;
    if (rig.queueTimer > 0) return;

    const outcome = rig.pendingOutcome;
    this._removeFromQueue(rig);
    if (outcome.kind === 'served') this._startServed(rig);
    else this._startRejected(rig, outcome.reason);
  }

  _updateServed(rig, dt) {
    // Happy vertical bob in place at the SERVICE spot.
    rig.bobPhase += dt * BOB_FREQ;
    const base = this.servicePoint.y;
    rig.root.position.y = base + Math.abs(Math.sin(rig.bobPhase)) * BOB_HEIGHT;
    this._faceCounter(rig);
    rig.reactTimer -= dt;
    if (rig.reactTimer <= 0) {
      rig.root.position.y = base;
      this._beginWalkOut(rig);
    }
  }

  _updateRejected(rig, dt) {
    // A little shrug at the SERVICE spot: rock the body side to side, bob the head.
    rig.shrugPhase += dt * 7.0;
    const s = Math.sin(rig.shrugPhase);
    rig.body.rotation.z = s * 0.18;
    rig.head.rotation.z = s * 0.25;
    rig.reactTimer -= dt;
    if (rig.reactTimer <= 0) {
      rig.body.rotation.z = 0;
      rig.head.rotation.z = 0;
      this._beginWalkOut(rig);
    }
  }

  // Balked-on-the-sidewalk: hold still, look at the stand for a beat, then resume
  // strolling off-screen +X along the sidewalk lane (Issue #6).
  _updateGlance(rig, dt) {
    rig.glanceTimer -= dt;
    // A small "considering" head tilt while looking.
    rig.head.rotation.z = Math.sin(rig.glanceTimer * 6.0) * 0.08;
    if (rig.glanceTimer > 0) return;
    rig.head.rotation.z = 0;
    this._hideBubble(rig);
    // Resume along the sidewalk to screen-right; despawn off-screen.
    rig.state = STATE.WALK_OUT;
    rig.exitZ = rig.laneZ;            // stay in the sidewalk lane, don't cut in
    rig.glanceWalkOut = true;
  }

  _updateWalkOut(rig, dt) {
    // First slide to the exit lane z (so served/rejected rigs peel out toward the
    // curb instead of crossing the in/queue lane), then run off-screen +X.
    const p = rig.root.position;
    const targetX = rig.glanceWalkOut ? this._sideExitX : this._tailX;
    const target = this._tmpTarget.set(targetX, this.servicePoint.y, rig.exitZ);
    const reached = this._walkToward(rig, target, dt);
    this._animateLegs(rig, dt);
    // Glance walk-outs run all the way off-screen; counter exits stop at the tail.
    if (rig.glanceWalkOut) {
      if (p.x >= this._sideExitX - ARRIVE_EPS) this._despawn(rig);
    } else if (reached) {
      this._despawn(rig);
    }
  }

  // ---- ambient pedestrians (separate pool, Issue #6) ----------------------

  _stepAmbient(d) {
    // Walk every active ambient ped along the sidewalk lane to screen-right.
    let active = 0;
    for (const ped of this._ambient) {
      if (ped.state !== STATE.STROLL) continue;
      active++;
      const p = ped.root.position;
      p.x += ped.speed * d;            // strollers always head +X (screen-right)
      this._animateLegs(ped, d);
      if (p.x >= this._sideExitX) this._despawn(ped);
    }

    // Spawn cadence scales with liveliness: denser, faster spawns on busy days.
    // Target on-screen count = AMBIENT_MIN..AMBIENT_MAX by liveliness; only spawn
    // while below target so a slow day naturally thins the sidewalk out.
    const target = Math.round(AMBIENT_MIN + (AMBIENT_MAX - AMBIENT_MIN) * this._liveliness);
    this._ambientTimer -= d;
    if (this._ambientTimer <= 0 && active < target) {
      this._spawnAmbient();
      // Higher liveliness -> shorter gap to the next spawn.
      this._ambientTimer = AMBIENT_SPAWN_MAX +
        (AMBIENT_SPAWN_MIN - AMBIENT_SPAWN_MAX) * this._liveliness;
    } else if (this._ambientTimer <= 0) {
      // Re-check soon even when at target (a ped may walk off and free a slot).
      this._ambientTimer = AMBIENT_SPAWN_MIN;
    }
  }

  _spawnAmbient() {
    const ped = this._ambient.find((r) => r.state === STATE.IDLE);
    if (!ped) return; // ambient pool full: skip (sim rigs are unaffected)
    this._randomizeAppearance(ped, true);
    this._hideBubble(ped);
    ped.state = STATE.STROLL;
    ped.gaitPhase = Math.random() * Math.PI * 2;
    ped.speed = rand(AMBIENT_SPEED_MIN, AMBIENT_SPEED_MAX);
    const laneZ = LAYOUT.walkLaneZ + rand(-AMBIENT_LANE_SPREAD, AMBIENT_LANE_SPREAD);
    ped.root.position.set(this._sideEnterX - rand(0, AMBIENT_MARGIN), this.servicePoint.y, laneZ);
    ped.root.visible = true;
    // Face +X (direction of travel along the sidewalk).
    ped.root.rotation.y = Math.atan2(1, 0);
  }

  // ---- queue bookkeeping --------------------------------------------------

  // Find the rig that should react to a serve/reject/leave for `id`, WITHOUT
  // mutating the queue. Prefers the rig with the exact id; otherwise falls back
  // to a front-most active rig (covers the pool-full case where the sim's id
  // never got a visible rig). Returns null if there is nothing to exit.
  _findForExit(id) {
    let rig = this._byId.get(id);
    if (!rig) {
      // fall back to the front-most queued rig, else any active approacher.
      rig = this._queue.find((r) => r.state === STATE.QUEUE)
        || this._queue[0]
        || this._rigs.find((r) => r.state === STATE.APPROACH)
        || null;
    }
    return rig || null;
  }

  // Remove a rig from the active line and renumber the rigs behind it so they
  // step forward by one slot.
  _removeFromQueue(rig) {
    const idx = this._queue.indexOf(rig);
    if (idx !== -1) {
      this._queue.splice(idx, 1);
      for (let i = idx; i < this._queue.length; i++) this._queue[i].slot = i;
    }
    this._byId.delete(rig.id);
  }

  // Find + remove in one step, for callers (leave) that always exit immediately.
  _takeForExit(id) {
    const rig = this._findForExit(id);
    if (!rig) return null;
    this._removeFromQueue(rig);
    return rig;
  }

  _despawn(rig) {
    rig.state = STATE.IDLE;
    rig.id = null;
    rig.slot = -1;
    rig.accepted = false;
    rig.glanceWalkOut = false;
    rig.pendingOutcome = null;
    rig.root.visible = false;
    this._hideBubble(rig);
    this._restLegs(rig);
    rig.body.rotation.z = 0;
    rig.head.rotation.z = 0;
  }

  // World position of WAITING queue slot n. Slot 0 sits AT servicePoint (the front
  // of the standing line) and the line grows behind it along +queueDir. This is
  // DISTINCT from _servePoint (the buyer spot), so the served/rejected rig and the
  // promoted front rig are never at the same point (Issue #1). Returns the shared
  // _tmpSlot scratch — read it before the next call.
  _slotPosition(slot) {
    return this._tmpSlot.copy(this.servicePoint).addScaledVector(this.queueDir, slot * QUEUE_SPACING);
  }

  // ---- movement / facing helpers -----------------------------------------

  // Move rig toward `target` on the XZ plane at WALK_SPEED. Returns true once it
  // has arrived (snapping exactly onto the target).
  _walkToward(rig, target, dt) {
    const p = rig.root.position;
    const dx = target.x - p.x;
    const dz = target.z - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= ARRIVE_EPS) {
      p.x = target.x;
      p.z = target.z;
      return true;
    }
    const step = Math.min(WALK_SPEED * dt, dist);
    p.x += (dx / dist) * step;
    p.z += (dz / dist) * step;
    rig.root.rotation.y = Math.atan2(dx, dz); // face the direction of travel
    return false;
  }

  // Face the rig along an XZ direction vector.
  _faceAlong(rig, dir) {
    rig.root.rotation.y = Math.atan2(dir.x, dir.z);
  }

  // Face the rig toward the counter (i.e. along −queueDir's lateral, but the
  // counter is at −Z of the service spot, so face −Z). Using −queueDir keeps it
  // consistent with how the queue is oriented along +X.
  _faceCounter(rig) {
    // The counter sits toward −Z from the rigs; face the stand directly.
    rig.root.rotation.y = Math.atan2(0, -1);
  }

  // Sin-driven leg swing while walking.
  _animateLegs(rig, dt) {
    rig.gaitPhase += dt * GAIT_FREQ;
    const swing = Math.sin(rig.gaitPhase) * LEG_SWING;
    rig.legL.rotation.x = swing;
    rig.legR.rotation.x = -swing;
  }

  _restLegs(rig) {
    rig.legL.rotation.x = 0;
    rig.legR.rotation.x = 0;
  }

  // ---- rig construction ---------------------------------------------------

  // Build one reusable humanoid rig (used by BOTH the sim pool and the ambient
  // pool): a root group containing a body box, a head box, two leg boxes (pivoted
  // at the hip so they can swing) and an emoji bubble sprite anchored above the
  // head. Geometries are shared via the palette cache; materials are per-rig so
  // each figure can have its own skin/clothing colour (set in _randomizeAppearance).
  _buildRig() {
    const root = new THREE.Group();
    root.visible = false;

    const bodyGeo = this.palette.geo('custBody', () => new THREE.BoxGeometry(0.5, 0.6, 0.32));
    const headGeo = this.palette.geo('custHead', () => new THREE.BoxGeometry(0.34, 0.34, 0.34));
    const legGeo = this.palette.geo('custLeg', () => new THREE.BoxGeometry(0.18, 0.5, 0.18));

    const wearMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xffdbac, roughness: 0.9 });

    const hipY = 0.5;       // hip height above the ground
    const legHalf = 0.25;   // half the leg height (0.5 / 2)

    const legL = new THREE.Group();
    legL.position.set(-0.13, hipY, 0);
    const legLMesh = new THREE.Mesh(legGeo, wearMat);
    legLMesh.position.y = -legHalf;
    legLMesh.castShadow = true;
    legL.add(legLMesh);

    const legR = new THREE.Group();
    legR.position.set(0.13, hipY, 0);
    const legRMesh = new THREE.Mesh(legGeo, wearMat);
    legRMesh.position.y = -legHalf;
    legRMesh.castShadow = true;
    legR.add(legRMesh);

    const body = new THREE.Mesh(bodyGeo, wearMat);
    body.position.y = hipY + 0.3;
    body.castShadow = true;

    const head = new THREE.Mesh(headGeo, skinMat);
    head.position.y = hipY + 0.6 + 0.17;
    head.castShadow = true;

    root.add(legL, legR, body, head);

    const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false }));
    bubble.scale.set(0.7, 0.7, 0.7);
    bubble.position.y = hipY + 0.6 + 0.34 + 0.55;
    bubble.visible = false;
    bubble.renderOrder = 10;
    root.add(bubble);

    this.group.add(root);

    return {
      root, body, head, legL, legR, bubble,
      skinMat, wearMat,
      state: STATE.IDLE,
      id: null,
      slot: -1,
      accepted: false,      // sim said this rig buys (peel off to the queue)
      glanceWalkOut: false,  // exiting along the sidewalk after a glance/balk
      laneZ: 0,             // this rig's sidewalk approach/stroll lane z
      exitZ: 0,             // this rig's WALK_OUT lane z
      speed: 0,             // ambient stroll speed (sim rigs use WALK_SPEED)
      gaitPhase: 0,
      bobPhase: 0,
      shrugPhase: 0,
      reactTimer: 0,
      queueTimer: 0,        // at-counter dwell while front-of-line (slot 0)
      glanceTimer: 0,       // sidewalk glance beat clock
      pendingOutcome: null, // null | {kind:'served'} | {kind:'rejected', reason}
    };
  }

  // Give a rig a fresh random skin + clothing colour. SIM rigs (the paying queue)
  // always use the default §9 COLORS palette. AMBIENT strollers use the active
  // per-location pedWear/pedSkin set via setAmbientLocation() when `ambient` is
  // true — falling back to the COLORS arrays when no location has been set yet
  // (so this is safe before the first setAmbientLocation call). Allocation-free:
  // the rig's wear/skin materials are per-rig (not Palette-cached) so setHex just
  // recolors them in place.
  _randomizeAppearance(rig, ambient = false) {
    const skin = ambient ? (this._ambientSkin || COLORS.CUSTOMER_SKIN) : COLORS.CUSTOMER_SKIN;
    const wear = ambient ? (this._ambientWear || COLORS.CUSTOMER_WEAR) : COLORS.CUSTOMER_WEAR;
    rig.skinMat.color.setHex(pick(skin));
    rig.wearMat.color.setHex(pick(wear));
  }

  // ---- emoji bubble -------------------------------------------------------

  _showBubble(rig, glyph) {
    rig.bubble.material.map = this._emojiTexture(glyph);
    rig.bubble.material.needsUpdate = true;
    rig.bubble.visible = true;
  }

  _hideBubble(rig) {
    rig.bubble.visible = false;
  }

  // Rasterise an emoji glyph to a small CanvasTexture once, then cache it.
  _emojiTexture(glyph) {
    let tex = this._emojiTextures.get(glyph);
    if (tex) return tex;

    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(255, 247, 230, 0.95)'; // cream (UI panel bg, §9)
    this._roundRect(ctx, 8, 8, size - 16, size - 16, 28);
    ctx.fill();
    ctx.strokeStyle = 'rgba(90, 62, 27, 0.35)'; // soft brown outline (text colour)
    ctx.lineWidth = 4;
    this._roundRect(ctx, 8, 8, size - 16, size - 16, 28);
    ctx.stroke();

    ctx.font = '72px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyph, size / 2, size / 2 + 4);

    tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    this._emojiTextures.set(glyph, tex);
    return tex;
  }

  // Helper: trace a rounded rectangle path on a 2D canvas context.
  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}
