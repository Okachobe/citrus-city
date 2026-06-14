// Traffic.js — the street-life vehicle layer that brings the road in front of
// the stand to life (Issues #3 "variety of regular cars" and #4 "celebrity
// vehicles"). StreetScene builds the road + dashed centerline but is static by
// design (no update()); Traffic is the moving layer that drives on it.
//
// Architecture (CONTRACT §6, mirrors VFX.js / Customers.js):
//   • BUS-FREE — no EventBus import; driven only by main.js calling update().
//   • POOLED — every vehicle rig is built ONCE in the constructor (a fixed pool
//     of reusable Groups, all parts cached through the shared Palette) and
//     recycled by repositioning + reshaping it. update() never allocates a mesh,
//     material, geometry, or Vector3 per frame — a busy street stays GC-free.
//   • READ-ONLY on sim state — Traffic receives a normalized `liveliness` number
//     from main.js and NEVER writes `state`. It emits celebrity sightings purely
//     through the injected `onCelebrity(kind, label)` callback so it stays
//     bus-free; main.js turns that into a VFX.toast + an Sfx chime.
//
// Coordinates come from StreetScene's exported LAYOUT (single source of truth):
// two driving lanes split by the road centerline — the NEAR/foreground lane
// (z≈11.6) travels −X, the FAR lane (z≈16.1) travels +X — and vehicles
// spawn/despawn off-camera at ±LAYOUT.offscreenX so they slide on/off without
// popping. The road surface top is y≈0.04; wheels are sized so the chassis sits
// just on it.
//
// Depends only on three + Palette + StreetScene's LAYOUT (no sim, no bus).

import * as THREE from 'three';
import { COLORS } from '../engine/Palette.js';
import { LAYOUT } from './StreetScene.js';
import { LOCATION_THEMES, RUNNING_GAG } from './locationThemes.js';

// ---- pool sizing & cadence tuning (WORLD-visual; NOT balance.js) ----------
// The pool only needs to cover the most vehicles that can be on/near the
// visible road at once. At a calm cadence with a generous reuse buffer, 7 rigs
// recycle comfortably without ever hard-failing (we steal the oldest if pressed).
const VEHICLE_POOL = 7;

// Spawn cadence (seconds between spawn attempts). The base is "lived-in but not
// crowded": ~1-2 cars on screen at 1x. `liveliness` (0..1, read-only from main)
// gently compresses this toward SPAWN_INTERVAL_MIN on busy/sunny days and
// relaxes it toward SPAWN_INTERVAL_MAX when the street is slow. The interval is
// in STREET seconds (the dt main feeds is already speed-scaled while OPEN, so
// faster game speed naturally spawns faster too).
const SPAWN_INTERVAL_MAX = 4.6;   // slow day: a car every ~4.6s
const SPAWN_INTERVAL_MIN = 1.9;   // busy day: a car every ~1.9s

// Per-vehicle travel speed (world units / second along ±X). Each spawn picks a
// value in this band (deterministic spread off the pool slot — no RNG needed);
// `liveliness` nudges the whole band up a touch so busy days feel a bit zippier.
const SPEED_MIN = 4.6;
const SPEED_MAX = 7.6;
const SPEED_LIVELINESS_BOOST = 1.4; // added to both ends at full liveliness

// Celebrity roll: a second, low-probability roll layered on each regular spawn.
// ~1 in 25 vehicles is a celebrity → "occasional", roughly one every ~80s of
// street time at the base cadence. Only ONE celebrity is on screen at a time
// (guarded by `_celebActive`), so the rare event always reads clearly.
const CELEB_CHANCE = 0.04;

// The small-bus archetype is the rarest of the "regular" set so it stays a
// pleasant surprise rather than a fixture; rolled before the per-archetype pick.
const BUS_CHANCE = 0.12;

// Lane geometry pulled from the shared LAYOUT so a road tweak in StreetScene
// re-derives here. near lane travels −X (front faces −X), far lane travels +X.
const LANE_Z   = [LAYOUT.roadNearLaneZ, LAYOUT.roadFarLaneZ]; // [11.6, 16.1]
const LANE_DIR = [-1, +1];                                    // −X near, +X far
const OFFSCREEN_X = LAYOUT.offscreenX;                        // 26
const ROAD_Y = 0.04;                                          // road surface top

// Wheel radius for ordinary vehicles → chassis bottom rides just on ROAD_Y.
const WHEEL_R = 0.34;
const MONSTER_WHEEL_R = 0.72; // oversized monster-truck wheels

// Vehicle kind ids. Regular archetypes vary only by body box dims/arrangement
// (one shared wheel geo); celebrities add a few extra cached parts.
const KIND = Object.freeze({
  SEDAN: 'sedan',
  HATCHBACK: 'hatchback',
  PICKUP: 'pickup',
  VAN: 'van',
  BUS: 'bus',
  // celebrities (evoke-not-copy — shapes/colors only, NO logos/text):
  PIZZA_ROCKET: 'pizzaRocket',
  CYBER_WEDGE: 'cyberWedge',
  MONSTER: 'monster',
  // ---- NEW per-location celebrity silhouettes (built from the SAME superset
  //      rig as everything else — a few extra cached parts, reshaped per kind):
  ICE_CREAM_TRUCK: 'iceCreamTruck',   // suburbs
  MOVING_VAN: 'movingVan',            // suburbs
  SOAPBOX_RACER: 'soapboxRacer',      // suburbs
  STRETCH_LIMO: 'stretchLimo',        // downtown
  HOT_DOG_TRUCK: 'hotDogTruck',       // downtown
  HORSE_CARRIAGE: 'horseCarriage',    // oldsquare
  VINTAGE_ROADSTER: 'vintageRoadster',// oldsquare
  TINY_CLOWN_CAR: 'tinyClownCar',     // oldsquare
  ZAMBONI: 'zamboniResurfacer',       // stadium
  MASCOT_MOBILE: 'mascotMobile',      // stadium
  BLIMP_FLATBED: 'blimpFlatbed',      // stadium
  // ---- cross-location RUNNING GAG (folded into the celeb roll everywhere):
  LOST_TOURIST_VAN: RUNNING_GAG.kind, // 'lostTouristVan'
});

const REGULAR_KINDS = [KIND.SEDAN, KIND.HATCHBACK, KIND.PICKUP, KIND.VAN];
const CELEB_KINDS = [KIND.PIZZA_ROCKET, KIND.CYBER_WEDGE, KIND.MONSTER];

// Fallback toast labels (used only when a roster omits one). Per-location toasts
// come from this._roster.celebLabels[kind]; the running gag label is canonical
// in RUNNING_GAG.label.
const CELEB_LABEL = Object.freeze({
  [KIND.PIZZA_ROCKET]: 'Is that the Pizza Planet truck?!',
  [KIND.CYBER_WEDGE]:  'Whoa — a shiny angular cyber-truck!',
  [KIND.MONSTER]:      'A monster truck rumbles by!',
  [KIND.LOST_TOURIST_VAN]: RUNNING_GAG.label,
});

// Fixed warm-yellow body for the small bus (reads as a school/shuttle bus).
const BUS_BODY = 0xF4C430;

export class Traffic {
  /**
   * @param {THREE.Scene} scene   scene to attach the vehicle layer to
   * @param {object} palette      Palette: mat(color,props)/geo(key,factory)
   * @param {object} [opts]
   * @param {function} [opts.onCelebrity]  onCelebrity(kind, label, soundKey) —
   *        fired once when a celebrity vehicle spawns. `soundKey` is the per-
   *        location Sfx method NAME for this kind (or undefined). main.js wires
   *        this to a VFX.toast + the matching Sfx cue; Traffic itself makes NO
   *        toast/sound calls and imports no Sfx/bus (stays bus-free).
   */
  constructor(scene, palette, { onCelebrity } = {}) {
    this.scene = scene;
    this.palette = palette;
    this.onCelebrity = typeof onCelebrity === 'function' ? onCelebrity : null;

    this.group = new THREE.Group();
    this.group.name = 'Traffic';
    scene.add(this.group);

    // One shared wheel geo for every ordinary vehicle, and one for monsters.
    this._wheelGeo = palette.geo('traffic.wheel',
      () => new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.26, 14));
    this._monsterWheelGeo = palette.geo('traffic.wheel.monster',
      () => new THREE.CylinderGeometry(MONSTER_WHEEL_R, MONSTER_WHEEL_R, 0.5, 16));

    // Build the pool. Each entry holds a Group with the union of all parts a
    // vehicle might need; reshaping a rig to a kind toggles the right parts'
    // visibility and recolors the body. No part is ever created after this.
    this._pool = [];
    for (let i = 0; i < VEHICLE_POOL; i++) {
      this._pool.push(this._buildRig(i));
    }
    this._cursor = 0;

    // Spawn pacing + the deterministic "RNG" (a tiny incrementing counter mixed
    // per spawn — keeps the variety lively without importing/needing real RNG,
    // and stays allocation-free). Sim is the only place real RNG is forbidden;
    // this is world-side, but we keep it deterministic for reproducibility.
    this._spawnTimer = SPAWN_INTERVAL_MAX; // first car drives on shortly after boot
    this._tick = 0;                        // mixed into the deterministic spread
    this._celebActive = false;             // at most one celebrity on screen

    // Active per-location roster (regular/celeb pools, colors, chances, cadence,
    // labels, sound keys). Default to suburbs so behavior is unchanged before the
    // first setLocation() call. setLocation only swaps this reference — it never
    // rebuilds the pool or allocates a mesh.
    this._roster = LOCATION_THEMES.suburbs.traffic;

    // Scratch only — never reallocated in update().
    this._liveliness = 0.5;
  }

  // ---- public API --------------------------------------------------------

  /**
   * Swap the active per-location traffic roster. WORLD-presentation only: this
   * changes which archetypes/celebs/colors/chances/cadence future spawns use. It
   * does NOT rebuild the pool, allocate anything, reshape on-screen vehicles, or
   * touch the single-celeb lock — cars already driving finish their pass with
   * their current look and drive off naturally. Idempotent and safe to call with
   * an unknown key (falls back to suburbs).
   * @param {string} key  one of suburbs|downtown|oldsquare|stadium
   */
  setLocation(key) {
    this._roster =
      (LOCATION_THEMES[key] && LOCATION_THEMES[key].traffic) ||
      LOCATION_THEMES.suburbs.traffic;
  }

  /**
   * Advance every active vehicle and the spawn cadence.
   * @param {number} dt           seconds since last frame (already speed-scaled
   *                              by main while OPEN; raw dt otherwise)
   * @param {number} [speed=1]    the sim speed (1/2/4) — raises the dt clamp so a
   *                              4x frame after a stall doesn't teleport a car
   * @param {number} [liveliness=0.5] read-only 0..1 street busyness; gently
   *                              scales spawn cadence + speed (busy = more cars)
   */
  update(dt, speed = 1, liveliness = 0.5) {
    // Clamp dt so a tab-restore / long frame can't jump a car across the screen.
    // Scale the clamp with speed (like Customers) so legitimate 4x frames aren't
    // over-clamped into a visible stutter.
    const maxStep = 0.05 * (speed > 0 ? speed : 1);
    if (dt > maxStep) dt = maxStep;
    if (dt <= 0) return;

    // Smooth the liveliness a hair so day-to-day weather flips don't snap the
    // cadence; pure scalar math, no allocation.
    const L = liveliness < 0 ? 0 : liveliness > 1 ? 1 : liveliness;
    this._liveliness += (L - this._liveliness) * Math.min(1, dt * 0.5);

    // --- move active vehicles, recycle those that have left the far side -----
    for (let i = 0; i < this._pool.length; i++) {
      const v = this._pool[i];
      if (!v.active) continue;

      v.rig.position.x += v.dir * v.speed * dt;

      // Spin the active wheel set for a touch of life (wheels lie on their sides,
      // so they roll about local X). `activeWheels`/`activeWheelR` are set per
      // kind in _shape (ordinary vs oversized monster set). Cheap; cosmetic.
      const roll = (v.speed * dt) / v.activeWheelR;
      const aw = v.activeWheels;
      for (let w = 0; w < aw.length; w++) aw[w].rotation.x += roll;

      // Off the far edge? retire it (free the slot + clear the celeb lock).
      const off = v.dir > 0 ? v.rig.position.x > OFFSCREEN_X
                            : v.rig.position.x < -OFFSCREEN_X;
      if (off) this._retire(v);
    }

    // --- spawn cadence ------------------------------------------------------
    // Busy days (high liveliness) shorten the interval and raise speeds a touch.
    this._spawnTimer -= dt;
    if (this._spawnTimer <= 0) {
      // Cadence band comes from the active roster (cadence.max = slow-day
      // interval, cadence.min = busy-day interval); fall back to the module
      // defaults if a roster omits it. Liveliness compresses max -> min.
      const cad = this._roster.cadence;
      const cMax = (cad && cad.max != null) ? cad.max : SPAWN_INTERVAL_MAX;
      const cMin = (cad && cad.min != null) ? cad.min : SPAWN_INTERVAL_MIN;
      const interval = cMax - (cMax - cMin) * this._liveliness;
      this._spawnTimer += interval;
      this._spawn();
    }
  }

  /** dispose() — detach the layer. Geometries/materials are Palette-owned and
   *  shared, so we don't dispose them here (the Palette owns their lifecycle). */
  dispose() {
    this.scene.remove(this.group);
    this._pool.length = 0;
  }

  // ---- spawn / recycle ---------------------------------------------------

  _spawn() {
    const v = this._acquire();
    if (!v) return;

    this._tick++;
    const r = this._rand;           // bound deterministic 0..1 generator
    const roster = this._roster;    // active per-location traffic slice

    // Pick a lane (and thus travel direction). Spread across both lanes.
    const lane = r() < 0.5 ? 0 : 1;
    const dir = LANE_DIR[lane];
    const z = LANE_Z[lane];

    // Per-location chances (fall back to the module defaults if a roster omits a
    // field). The running gag is a small FLAT extra celeb chance layered at every
    // venue, independent of the per-location celebs array.
    const celebChance = roster.celebChance ?? CELEB_CHANCE;
    const busChance = roster.busChance ?? BUS_CHANCE;
    const celebs = roster.celebs;
    const hasCelebs = Array.isArray(celebs) && celebs.length > 0;

    // Celebrity roll — a rare second roll, only if none is currently on screen.
    // We roll the running gag FIRST (its own flat chance), then the venue roster.
    let kind;
    let isCeleb = false;
    if (!this._celebActive && r() < RUNNING_GAG.chance) {
      kind = KIND.LOST_TOURIST_VAN;
      isCeleb = true;
    } else if (!this._celebActive && hasCelebs && r() < celebChance) {
      kind = celebs[(this._tick * 7) % celebs.length];
      isCeleb = true;
    } else if (r() < busChance) {
      kind = KIND.BUS;
    } else {
      kind = this._pickRegular(lane);
    }

    // Body color: celebrities + the bus have fixed signature colors; ordinary
    // cars pull from the per-location bodyColors set (fallback to CUSTOMER_WEAR)
    // so the street's palette stays cohesive with the crowd.
    const busBody = roster.busBody ?? BUS_BODY;
    const ordinaryColors = roster.bodyColors ?? COLORS.CUSTOMER_WEAR;
    let bodyColor;
    if (kind === KIND.BUS) bodyColor = busBody;
    else if (isCeleb) bodyColor = 0xFFFFFF; // _shape() sets celeb body colors
    else bodyColor = ordinaryColors[(this._tick * 5) % ordinaryColors.length];

    // Speed band, nudged up by liveliness; deterministic spread per spawn.
    const boost = SPEED_LIVELINESS_BOOST * this._liveliness;
    v.speed = (SPEED_MIN + boost) + r() * ((SPEED_MAX + boost) - (SPEED_MIN + boost));
    v.dir = dir;
    v.kind = kind;
    v.isCeleb = isCeleb;

    // Shape the rig to this kind (toggles parts, recolors body), then orient it
    // to face its travel direction and place it just off the entry edge.
    this._shape(v, kind, bodyColor);

    const startX = dir > 0 ? -OFFSCREEN_X : OFFSCREEN_X;
    v.rig.position.set(startX, 0, z);
    // Bodies are authored facing +X; a −X traveller faces the other way.
    v.rig.rotation.y = dir > 0 ? 0 : Math.PI;
    v.rig.visible = true;
    v.active = true;

    if (isCeleb) {
      this._celebActive = true;
      if (this.onCelebrity) {
        // Label + themed sound come from the active roster; the running gag is
        // cross-location so its label/key are canonical in RUNNING_GAG. soundKey
        // is the Sfx method NAME (or undefined) — main.js maps it to a cue.
        let label, soundKey;
        if (kind === KIND.LOST_TOURIST_VAN) {
          label = RUNNING_GAG.label;
          soundKey = RUNNING_GAG.soundKey;
        } else {
          label = (this._roster.celebLabels && this._roster.celebLabels[kind]) ||
            CELEB_LABEL[kind] || 'A special vehicle drives by!';
          soundKey = this._roster.celebSoundKey && this._roster.celebSoundKey[kind];
        }
        try { this.onCelebrity(kind, label, soundKey); }
        catch (_) { /* a callback hiccup must never break the world loop */ }
      }
    }
  }

  // Pick a non-celeb, non-bus regular archetype from the active roster, honoring
  // regularWeights if present (deterministic, allocation-free). Falls back to the
  // module REGULAR_KINDS round-robin if the roster omits a regular list.
  _pickRegular(lane) {
    const roster = this._roster;
    const reg = roster.regular;
    if (!Array.isArray(reg) || reg.length === 0) {
      return REGULAR_KINDS[(this._tick * 3 + lane) % REGULAR_KINDS.length];
    }
    const weights = roster.regularWeights;
    if (Array.isArray(weights) && weights.length === reg.length) {
      // Deterministic weighted pick: draw against the running weight sum.
      let total = 0;
      for (let i = 0; i < weights.length; i++) total += weights[i];
      let pick = this._rand() * total;
      for (let i = 0; i < reg.length; i++) {
        pick -= weights[i];
        if (pick <= 0) return reg[i];
      }
      return reg[reg.length - 1];
    }
    return reg[(this._tick * 3 + lane) % reg.length];
  }

  _retire(v) {
    v.active = false;
    v.rig.visible = false;
    if (v.isCeleb) this._celebActive = false;
    v.isCeleb = false;
  }

  // Acquire the next free rig (round-robin); if every rig is busy, steal the one
  // farthest along its path (closest to leaving) so the pool never hard-fails.
  _acquire() {
    const n = this._pool.length;
    for (let k = 0; k < n; k++) {
      const idx = (this._cursor + k) % n;
      if (!this._pool[idx].active) {
        this._cursor = (idx + 1) % n;
        return this._pool[idx];
      }
    }
    // All busy: steal the one nearest its exit edge (max progress toward off).
    let best = this._pool[0];
    let bestProg = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = this._pool[i];
      const prog = v.dir > 0 ? v.rig.position.x : -v.rig.position.x;
      if (prog > bestProg) { bestProg = prog; best = v; }
    }
    this._retire(best); // clears celeb lock if we stole the celebrity
    return best;
  }

  // ---- deterministic per-spawn pseudo-random (allocation-free) -----------
  // A tiny hashed sequence seeded off the spawn tick. Bound once in the ctor so
  // `_spawn` can call `this._rand()` repeatedly within one spawn for independent
  // draws. Not for the sim — purely to scatter world variety reproducibly.
  get _rand() {
    if (!this.__randFn) {
      let s = 0;
      this.__randFn = () => {
        s = (s + 1) | 0;
        let t = (this._tick * 0x9E3779B1 + s * 0x85EBCA77) >>> 0;
        t ^= t >>> 15; t = Math.imul(t, 0x2C1B3C6D); t ^= t >>> 12;
        return (t >>> 0) / 4294967296;
      };
    }
    return this.__randFn;
  }

  // ---- rig construction (built ONCE per pool slot) -----------------------
  //
  // Each rig is a superset Group: a body box, a cabin/greenhouse box, a pickup
  // bed wall, a tall van/bus box, four ordinary wheels + four monster wheels,
  // and the celebrity props (rocket cylinder/cone/planet sphere, cyber wedge
  // top, monster lift block). _shape() toggles `.visible` on the parts a given
  // kind needs and recolors the body — so no geometry/material is created after
  // construction. All geos/mats flow through the Palette cache (shared across
  // every rig), matching the stand's chunky-primitive style.
  _buildRig(slot) {
    const p = this.palette;
    const rig = new THREE.Group();
    rig.name = `Vehicle${slot}`;
    rig.visible = false;

    // Body box: the only per-rig material (so each car can be a different color
    // without breaking the shared cache — Palette keys on color+props, so the
    // dozen distinct colors across the pool reuse a dozen shared materials).
    const bodyGeo = p.geo('traffic.body', () => new THREE.BoxGeometry(2.6, 0.62, 1.2));
    const body = new THREE.Mesh(bodyGeo, p.mat(0xFFFFFF, { roughness: 0.55, metalness: 0.2 }));
    body.castShadow = true; body.receiveShadow = true;
    rig.add(body);

    // Cabin / greenhouse (sedan + hatchback + pickup share this glassy box).
    const cabinGeo = p.geo('traffic.cabin', () => new THREE.BoxGeometry(1.3, 0.5, 1.06));
    const cabinMat = p.mat(0x2B3A42, { roughness: 0.3, metalness: 0.3 }); // tinted glass
    const cabin = new THREE.Mesh(cabinGeo, cabinMat);
    cabin.castShadow = true;
    rig.add(cabin);

    // Hatchback rear: a shorter, taller back so the silhouette differs.
    const hatchGeo = p.geo('traffic.hatch', () => new THREE.BoxGeometry(0.7, 0.5, 1.1));
    const hatch = new THREE.Mesh(hatchGeo, p.mat(0xFFFFFF, { roughness: 0.55, metalness: 0.2 }));
    hatch.castShadow = true;
    rig.add(hatch);

    // Pickup bed wall (low box at the rear; the open bed is the gap in front).
    const bedGeo = p.geo('traffic.bed', () => new THREE.BoxGeometry(1.1, 0.34, 1.16));
    const bed = new THREE.Mesh(bedGeo, p.mat(0xFFFFFF, { roughness: 0.6, metalness: 0.15 }));
    bed.castShadow = true;
    rig.add(bed);

    // Tall box for van / bus / pizza-truck box (one geo, scaled per kind).
    const boxGeo = p.geo('traffic.box', () => new THREE.BoxGeometry(2.0, 1.1, 1.2));
    const tallBox = new THREE.Mesh(boxGeo, p.mat(0xFFFFFF, { roughness: 0.6, metalness: 0.1 }));
    tallBox.castShadow = true; tallBox.receiveShadow = true;
    rig.add(tallBox);

    // Cyber-wedge top: a low slanted box (rotated) on the stainless body.
    const wedgeGeo = p.geo('traffic.wedge', () => new THREE.BoxGeometry(1.8, 0.5, 1.12));
    const wedge = new THREE.Mesh(wedgeGeo, p.mat(0xBFC3C7, { roughness: 0.35, metalness: 0.7 }));
    wedge.castShadow = true;
    rig.add(wedge);

    // Pizza-rocket roof prop: a cylinder fuselage + a cone nose + a planet
    // sphere (with a thin ring), evoking the "Pizza Planet" rocket via shapes.
    const rocketGroup = new THREE.Group();
    const fuseGeo = p.geo('traffic.rocket.fuse', () => new THREE.CylinderGeometry(0.22, 0.26, 1.0, 12));
    const fuse = new THREE.Mesh(fuseGeo, p.mat(0xE7ECEF, { roughness: 0.4, metalness: 0.3 }));
    fuse.rotation.z = Math.PI / 2; // lay the rocket pointing +X
    fuse.castShadow = true;
    rocketGroup.add(fuse);
    const noseGeo = p.geo('traffic.rocket.nose', () => new THREE.ConeGeometry(0.24, 0.5, 12));
    const nose = new THREE.Mesh(noseGeo, p.mat(0xE74C3C, { roughness: 0.45 }));
    nose.rotation.z = -Math.PI / 2;
    nose.position.x = 0.74;
    nose.castShadow = true;
    rocketGroup.add(nose);
    const finGeo = p.geo('traffic.rocket.fin', () => new THREE.BoxGeometry(0.4, 0.06, 0.34));
    const fin = new THREE.Mesh(finGeo, p.mat(0xE74C3C, { roughness: 0.5 }));
    fin.position.x = -0.5;
    rocketGroup.add(fin);
    const planetGeo = p.geo('traffic.rocket.planet', () => new THREE.SphereGeometry(0.26, 14, 12));
    const planet = new THREE.Mesh(planetGeo, p.mat(0x3FA7D6, { roughness: 0.5 }));
    planet.position.set(-0.95, 0.18, 0);
    planet.castShadow = true;
    rocketGroup.add(planet);
    const ringGeo = p.geo('traffic.rocket.ring', () => new THREE.TorusGeometry(0.34, 0.04, 8, 18));
    const ring = new THREE.Mesh(ringGeo, p.mat(0xF4C430, { roughness: 0.5 }));
    ring.position.copy(planet.position);
    ring.rotation.x = Math.PI / 2.4;
    rocketGroup.add(ring);
    rig.add(rocketGroup);

    // Monster lift block: a chunky chassis raise under the cab so the body
    // floats above the oversized wheels.
    const liftGeo = p.geo('traffic.lift', () => new THREE.BoxGeometry(2.2, 0.5, 1.1));
    const lift = new THREE.Mesh(liftGeo, p.mat(0x3A3F44, { roughness: 0.7, metalness: 0.3 }));
    lift.castShadow = true;
    rig.add(lift);

    // ---- NEW small cached celebrity accessory parts (a handful, shared across
    //      every rig). Each is hidden by default and toggled/positioned/recolored
    //      in _shape; all geo/mat flow through the Palette cache. Modest part
    //      count: the bulk of every NEW celeb reuses the primitives above.

    // Roof cone — ice-cream-truck speaker; also serves any small cone accent.
    const roofConeGeo = p.geo('traffic.accent.cone',
      () => new THREE.ConeGeometry(0.2, 0.42, 12));
    const roofCone = new THREE.Mesh(roofConeGeo, p.mat(0xF6F0E2, { roughness: 0.6 }));
    roofCone.castShadow = true;
    rig.add(roofCone);

    // Roof "dog" — a fat cylinder laid on its side to evoke a giant hot-dog atop
    // the food truck (reuses the sideways-cylinder trick of the rocket fuse).
    const roofDogGeo = p.geo('traffic.accent.dog',
      () => new THREE.CylinderGeometry(0.26, 0.26, 1.4, 14));
    const roofDog = new THREE.Mesh(roofDogGeo, p.mat(0xC0563A, { roughness: 0.55 }));
    roofDog.rotation.z = Math.PI / 2; // lie along ±X
    roofDog.castShadow = true;
    rig.add(roofDog);

    // Big sphere — mascot head; the SAME geo also serves the clown nose (scaled
    // small) and stands in for the blimp body (scaled long). One shared sphere.
    const bigSphereGeo = p.geo('traffic.accent.sphere',
      () => new THREE.SphereGeometry(0.5, 16, 12));
    const bigSphere = new THREE.Mesh(bigSphereGeo, p.mat(0xFFFFFF, { roughness: 0.5 }));
    bigSphere.castShadow = true;
    rig.add(bigSphere);

    // Two tiny box "ears/fins" for the mascot head (reused as generic accents).
    const earGeo = p.geo('traffic.accent.ear', () => new THREE.BoxGeometry(0.16, 0.3, 0.1));
    const earMat = p.mat(0x2E8B57, { roughness: 0.6 });
    const ear1 = new THREE.Mesh(earGeo, earMat); ear1.castShadow = true; rig.add(ear1);
    const ear2 = new THREE.Mesh(earGeo, earMat); ear2.castShadow = true; rig.add(ear2);

    // Blimp body — a big elongated capsule (a sphere stretched long in _shape)
    // lashed to a flatbed. Reuses a dedicated low-poly sphere; tie-downs reuse
    // the thin ear boxes scaled.
    const blimpGeo = p.geo('traffic.accent.blimp',
      () => new THREE.SphereGeometry(0.5, 16, 12));
    const blimp = new THREE.Mesh(blimpGeo, p.mat(0xD9DEE3, { roughness: 0.45, metalness: 0.1 }));
    blimp.castShadow = true;
    rig.add(blimp);

    // Horse group — a perpetually-simple cart horse for the carriage: a body box,
    // a head box, and a thin draw-pole box. One small Group, hidden by default.
    const horse = new THREE.Group();
    const horseBodyGeo = p.geo('traffic.accent.horse.body',
      () => new THREE.BoxGeometry(0.7, 0.5, 0.34));
    const horseBodyMat = p.mat(0x6B4A2F, { roughness: 0.7 });
    const horseBody = new THREE.Mesh(horseBodyGeo, horseBodyMat);
    horseBody.position.set(0, 0.62, 0);
    horseBody.castShadow = true; horse.add(horseBody);
    const horseHeadGeo = p.geo('traffic.accent.horse.head',
      () => new THREE.BoxGeometry(0.22, 0.34, 0.26));
    const horseHead = new THREE.Mesh(horseHeadGeo, horseBodyMat);
    horseHead.position.set(0.42, 0.82, 0);
    horseHead.castShadow = true; horse.add(horseHead);
    const poleGeo = p.geo('traffic.accent.pole', () => new THREE.BoxGeometry(0.9, 0.06, 0.06));
    const drawPole = new THREE.Mesh(poleGeo, p.mat(0x5A4632, { roughness: 0.7 }));
    drawPole.position.set(-0.5, 0.5, 0);
    horse.add(drawPole);
    rig.add(horse);

    // Roof luggage box — the lost tourist van's piled roof rack (one flat box).
    const luggageGeo = p.geo('traffic.accent.luggage', () => new THREE.BoxGeometry(1.1, 0.34, 0.9));
    const roofLuggage = new THREE.Mesh(luggageGeo, p.mat(0x8A6D4B, { roughness: 0.7 }));
    roofLuggage.castShadow = true;
    rig.add(roofLuggage);

    // Wheels: four ordinary + four oversized (monster). All laid on their sides
    // (rotation.z = PI/2) so the cylinder axis runs across the car (±Z). Only the
    // set a kind uses is made visible.
    const wheels = [];
    const monsterWheels = [];
    const wheelMat = p.mat(0x1A1A1A, { roughness: 0.85, metalness: 0.05 });
    const offsetsX = [0.85, -0.85];
    const offsetsZ = [0.62, -0.62];
    for (const ox of offsetsX) {
      for (const oz of offsetsZ) {
        const w = new THREE.Mesh(this._wheelGeo, wheelMat);
        w.rotation.x = Math.PI / 2;
        w.position.set(ox, WHEEL_R, oz);
        w.castShadow = true;
        rig.add(w);
        wheels.push(w);

        const mw = new THREE.Mesh(this._monsterWheelGeo, wheelMat);
        mw.rotation.x = Math.PI / 2;
        mw.position.set(ox * 1.05, MONSTER_WHEEL_R, oz * 1.18);
        mw.castShadow = true;
        rig.add(mw);
        monsterWheels.push(mw);
      }
    }

    // Parent the (hidden) rig into the Traffic group so it is in the scene graph;
    // _spawn() just flips rig.visible/active and repositions it. Without this the
    // rigs are orphaned and never render even though spawning/celeb toasts fire.
    this.group.add(rig);

    return {
      rig, body, cabin, hatch, bed, tallBox, wedge,
      rocket: rocketGroup, lift,
      // NEW cached accessory parts (toggled per kind in _shape):
      roofCone, roofDog, bigSphere, ear1, ear2, blimp, horse, roofLuggage,
      wheels, monsterWheels,
      // runtime state
      active: false, kind: null, isCeleb: false, dir: 1, speed: 0,
      activeWheels: wheels, activeWheelR: WHEEL_R,
    };
  }

  // _shape(v, kind, bodyColor) — reshape a pooled rig to `kind` by toggling part
  // visibility, repositioning/scaling the shared parts, and recoloring the body.
  // Pure transform/visibility/material-swap mutation — no allocation. The body
  // material is swapped for the cached one matching `bodyColor` (Palette keys on
  // color+props, so this reuses a shared material rather than making a new one).
  _shape(v, kind, bodyColor) {
    // Reset: hide every optional part; the kind switch turns on what it needs.
    v.cabin.visible = false;
    v.hatch.visible = false;
    v.bed.visible = false;
    v.tallBox.visible = false;
    v.wedge.visible = false;
    v.rocket.visible = false;
    v.lift.visible = false;
    v.body.visible = true;
    // NEW accessory parts off by default; reset their transforms so a recycled
    // rig never inherits a previous celeb's pose/scale.
    v.roofCone.visible = false; v.roofCone.scale.set(1, 1, 1); v.roofCone.rotation.set(0, 0, 0);
    v.roofDog.visible = false;  v.roofDog.scale.set(1, 1, 1);  v.roofDog.rotation.set(0, 0, Math.PI / 2);
    v.bigSphere.visible = false; v.bigSphere.scale.set(1, 1, 1);
    v.ear1.visible = false; v.ear1.scale.set(1, 1, 1);
    v.ear2.visible = false; v.ear2.scale.set(1, 1, 1);
    v.blimp.visible = false; v.blimp.scale.set(1, 1, 1);
    v.horse.visible = false;
    v.roofLuggage.visible = false; v.roofLuggage.scale.set(1, 1, 1);
    // Reset tallBox/bed scale defaults (kinds that reuse them set their own).
    v.tallBox.scale.set(1, 1, 1);
    v.bed.scale.set(1, 1, 1);

    // Default ordinary-wheel set on; monster set off (monster kind overrides).
    for (let i = 0; i < v.wheels.length; i++) v.wheels[i].visible = true;
    for (let i = 0; i < v.monsterWheels.length; i++) v.monsterWheels[i].visible = false;
    v.activeWheels = v.wheels;
    v.activeWheelR = WHEEL_R;

    // Body material = cached material for this color (chunky semi-gloss paint).
    v.body.material = this.palette.mat(bodyColor, { roughness: 0.55, metalness: 0.2 });
    v.body.rotation.set(0, 0, 0);
    // Reset the cabin to the default tinted glass + a neutral scale; kinds that
    // want a painted/different cabin override this below. Keeps a recycled rig
    // from inheriting the previous kind's cabin look.
    v.cabin.material = this.palette.mat(0x2B3A42, { roughness: 0.3, metalness: 0.3 });
    v.wedge.rotation.set(0, 0, 0);

    switch (kind) {
      case KIND.SEDAN: {
        v.body.scale.set(1.0, 1.0, 1.0);
        v.body.position.set(0, WHEEL_R + 0.31, 0);
        v.cabin.visible = true;
        v.cabin.scale.set(1.0, 1.0, 0.9);
        v.cabin.position.set(-0.1, WHEEL_R + 0.85, 0);
        break;
      }
      case KIND.HATCHBACK: {
        v.body.scale.set(0.82, 1.0, 1.0);
        v.body.position.set(0, WHEEL_R + 0.31, 0);
        v.cabin.visible = true;
        v.cabin.scale.set(0.7, 1.0, 0.92);
        v.cabin.position.set(0.18, WHEEL_R + 0.85, 0);
        v.hatch.visible = true;
        v.hatch.material = this.palette.mat(bodyColor, { roughness: 0.55, metalness: 0.2 });
        v.hatch.scale.set(1.0, 1.0, 0.92);
        v.hatch.position.set(-0.62, WHEEL_R + 0.74, 0);
        break;
      }
      case KIND.PICKUP: {
        v.body.scale.set(1.05, 0.92, 1.0);
        v.body.position.set(0, WHEEL_R + 0.28, 0);
        v.cabin.visible = true;
        v.cabin.scale.set(0.62, 0.95, 0.92);
        v.cabin.position.set(0.55, WHEEL_R + 0.82, 0);
        v.bed.visible = true;
        v.bed.material = this.palette.mat(bodyColor, { roughness: 0.6, metalness: 0.15 });
        v.bed.position.set(-0.7, WHEEL_R + 0.5, 0);
        break;
      }
      case KIND.VAN: {
        v.body.visible = false; // the tall box IS the van body
        v.tallBox.visible = true;
        v.tallBox.material = this.palette.mat(bodyColor, { roughness: 0.6, metalness: 0.1 });
        v.tallBox.scale.set(1.25, 1.0, 1.0);
        v.tallBox.position.set(-0.2, WHEEL_R + 0.62, 0);
        v.cabin.visible = true;
        v.cabin.scale.set(0.55, 0.7, 0.92);
        v.cabin.position.set(1.05, WHEEL_R + 0.72, 0);
        break;
      }
      case KIND.BUS: {
        v.body.visible = false;
        v.tallBox.visible = true;
        v.tallBox.material = this.palette.mat(BUS_BODY, { roughness: 0.6, metalness: 0.1 });
        v.tallBox.scale.set(1.7, 1.15, 1.0);
        v.tallBox.position.set(0, WHEEL_R + 0.68, 0);
        break;
      }
      case KIND.PIZZA_ROCKET: {
        // Yellow-orange box truck with the rocket/planet prop on the roof.
        v.body.visible = false;
        v.tallBox.visible = true;
        v.tallBox.material = this.palette.mat(0xF4A24E, { roughness: 0.55, metalness: 0.1 });
        v.tallBox.scale.set(1.5, 1.1, 1.0);
        v.tallBox.position.set(-0.25, WHEEL_R + 0.66, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0xFFC15E, { roughness: 0.5, metalness: 0.1 });
        v.cabin.scale.set(0.6, 0.85, 0.92);
        v.cabin.position.set(1.0, WHEEL_R + 0.7, 0);
        v.rocket.visible = true;
        v.rocket.position.set(-0.3, WHEEL_R + 1.5, 0);
        break;
      }
      case KIND.CYBER_WEDGE: {
        // Stainless angular wedge: a stretched low stainless body + slanted top.
        v.body.material = this.palette.mat(0xBFC3C7, { roughness: 0.35, metalness: 0.7 });
        v.body.scale.set(1.25, 0.78, 1.0);
        v.body.position.set(0, WHEEL_R + 0.26, 0);
        v.wedge.visible = true;
        v.wedge.position.set(0.05, WHEEL_R + 0.66, 0);
        v.wedge.rotation.z = -0.18; // slight slant for the cyber silhouette
        break;
      }
      case KIND.MONSTER: {
        // Normal-ish cab raised high on four oversized wheels.
        for (let i = 0; i < v.wheels.length; i++) v.wheels[i].visible = false;
        for (let i = 0; i < v.monsterWheels.length; i++) v.monsterWheels[i].visible = true;
        v.activeWheels = v.monsterWheels;
        v.activeWheelR = MONSTER_WHEEL_R;
        v.lift.visible = true;
        v.lift.position.set(0, MONSTER_WHEEL_R + 0.1, 0);
        v.body.scale.set(0.95, 1.05, 1.0);
        v.body.position.set(0, MONSTER_WHEEL_R + 0.55, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0x2B3A42, { roughness: 0.3, metalness: 0.3 });
        v.cabin.scale.set(0.9, 1.0, 0.92);
        v.cabin.position.set(-0.05, MONSTER_WHEEL_R + 1.1, 0);
        break;
      }

      // ---- SUBURBS celebs -------------------------------------------------
      case KIND.ICE_CREAM_TRUCK: {
        // Short van body in pastel mint/cream + serving-window cabin + a small
        // roof speaker cone. Cheerful pastel paint.
        v.body.visible = false;
        v.tallBox.visible = true;
        v.tallBox.material = this.palette.mat(0xC9EFE0, { roughness: 0.55, metalness: 0.05 });
        v.tallBox.scale.set(1.1, 1.0, 1.0);
        v.tallBox.position.set(-0.2, WHEEL_R + 0.6, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0xFFF4DC, { roughness: 0.4, metalness: 0.05 });
        v.cabin.scale.set(0.55, 0.7, 0.94);
        v.cabin.position.set(1.0, WHEEL_R + 0.7, 0);
        v.roofCone.visible = true;
        v.roofCone.material = this.palette.mat(0xFFB3C7, { roughness: 0.5 });
        v.roofCone.position.set(-0.35, WHEEL_R + 1.32, 0);
        break;
      }
      case KIND.MOVING_VAN: {
        // Oversized tall+long box truck, box-brown/white, with a cabin. Reads as
        // over-stuffed and boxy (~1.4x the normal van).
        v.body.visible = false;
        v.tallBox.visible = true;
        v.tallBox.material = this.palette.mat(0xB98C5A, { roughness: 0.65, metalness: 0.05 });
        v.tallBox.scale.set(1.45, 1.3, 1.05);
        v.tallBox.position.set(-0.3, WHEEL_R + 0.82, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0xF0EDE6, { roughness: 0.5, metalness: 0.05 });
        v.cabin.scale.set(0.5, 0.7, 0.9);
        v.cabin.position.set(1.15, WHEEL_R + 0.72, 0);
        // A small strap box on the rear hints at over-stuffing (reuse luggage).
        v.roofLuggage.visible = true;
        v.roofLuggage.material = this.palette.mat(0xCBBFA8, { roughness: 0.7 });
        v.roofLuggage.scale.set(0.7, 0.7, 0.95);
        v.roofLuggage.position.set(-0.9, WHEEL_R + 1.6, 0);
        break;
      }
      case KIND.SOAPBOX_RACER: {
        // Tiny low primary-colored body, no cabin glass — just a small seat-back
        // (reuse the cabin scaled tiny). Sits low on ordinary wheels.
        v.body.material = this.palette.mat(0xE03A3A, { roughness: 0.5, metalness: 0.2 });
        v.body.scale.set(0.62, 0.5, 0.78);
        v.body.position.set(0, WHEEL_R + 0.12, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0x2C6FE0, { roughness: 0.5, metalness: 0.1 });
        v.cabin.scale.set(0.32, 0.6, 0.6);
        v.cabin.position.set(-0.3, WHEEL_R + 0.42, 0);
        break;
      }

      // ---- DOWNTOWN celebs ------------------------------------------------
      case KIND.STRETCH_LIMO: {
        // Very long low glossy-black body + a stretched tinted cabin. Wide wheel
        // spacing reads as a limo (we shift the rear wheels out).
        v.body.material = this.palette.mat(0x141417, { roughness: 0.25, metalness: 0.5 });
        v.body.scale.set(1.9, 0.7, 1.0);
        v.body.position.set(0, WHEEL_R + 0.24, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0x1B2226, { roughness: 0.2, metalness: 0.4 });
        v.cabin.scale.set(2.1, 0.85, 0.9);
        v.cabin.position.set(-0.1, WHEEL_R + 0.7, 0);
        break;
      }
      case KIND.HOT_DOG_TRUCK: {
        // Red/yellow food-truck box + cabin + a giant roof "dog" (sideways
        // cylinder). Lunch-rush vibe.
        v.body.visible = false;
        v.tallBox.visible = true;
        v.tallBox.material = this.palette.mat(0xD9352B, { roughness: 0.5, metalness: 0.1 });
        v.tallBox.scale.set(1.4, 1.05, 1.0);
        v.tallBox.position.set(-0.25, WHEEL_R + 0.64, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0xF6C026, { roughness: 0.45, metalness: 0.1 });
        v.cabin.scale.set(0.55, 0.8, 0.92);
        v.cabin.position.set(1.0, WHEEL_R + 0.7, 0);
        v.roofDog.visible = true;
        v.roofDog.material = this.palette.mat(0xC0563A, { roughness: 0.5 });
        v.roofDog.scale.set(1.0, 0.9, 0.9);
        v.roofDog.position.set(-0.25, WHEEL_R + 1.4, 0);
        break;
      }

      // ---- OLD SQUARE celebs ----------------------------------------------
      case KIND.HORSE_CARRIAGE: {
        // Ornate cream+gold passenger box on two large rear wheels, a simple
        // horse + draw-pole up front. Slow clip-clop silhouette.
        for (let i = 0; i < v.wheels.length; i++) v.wheels[i].visible = false;
        for (let i = 0; i < v.monsterWheels.length; i++) v.monsterWheels[i].visible = true;
        v.activeWheels = v.monsterWheels;
        v.activeWheelR = MONSTER_WHEEL_R;
        v.body.visible = false;
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0xF3E4C0, { roughness: 0.55, metalness: 0.2 });
        v.cabin.scale.set(0.85, 1.4, 0.95);
        v.cabin.position.set(-0.5, MONSTER_WHEEL_R + 0.5, 0);
        v.horse.visible = true;
        v.horse.position.set(0.95, MONSTER_WHEEL_R - 0.45, 0);
        break;
      }
      case KIND.VINTAGE_ROADSTER: {
        // Sleek long low burgundy body with a small windscreen cabin; chrome
        // sheen via metalness. Exposed ordinary wheels, a touch more spacing.
        v.body.material = this.palette.mat(0x7A1F2B, { roughness: 0.3, metalness: 0.6 });
        v.body.scale.set(1.4, 0.62, 1.0);
        v.body.position.set(0, WHEEL_R + 0.2, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0xEFE6D2, { roughness: 0.4, metalness: 0.2 });
        v.cabin.scale.set(0.5, 0.55, 0.85);
        v.cabin.position.set(-0.25, WHEEL_R + 0.55, 0);
        break;
      }
      case KIND.TINY_CLOWN_CAR: {
        // Comically tiny tall body with an oversized cabin bubble — top-heavy and
        // absurd — plus a little nose-ball accent up front.
        v.body.material = this.palette.mat(0xE03A3A, { roughness: 0.5, metalness: 0.1 });
        v.body.scale.set(0.5, 0.85, 0.85);
        v.body.position.set(0, WHEEL_R + 0.26, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0xF6C026, { roughness: 0.4, metalness: 0.1 });
        v.cabin.scale.set(0.7, 1.15, 1.0);
        v.cabin.position.set(0, WHEEL_R + 0.9, 0);
        v.bigSphere.visible = true; // clown nose (sphere scaled small)
        v.bigSphere.material = this.palette.mat(0xE03A3A, { roughness: 0.5 });
        v.bigSphere.scale.set(0.3, 0.3, 0.3);
        v.bigSphere.position.set(0.55, WHEEL_R + 0.3, 0);
        break;
      }

      // ---- STADIUM celebs -------------------------------------------------
      case KIND.ZAMBONI: {
        // Boxy safety-blue/white utility body, a tall driver cabin at the rear,
        // and a flat front conditioning box (reuse bed). Slow utility silhouette.
        v.body.visible = false;
        v.tallBox.visible = true;
        v.tallBox.material = this.palette.mat(0x2E6DA4, { roughness: 0.55, metalness: 0.15 });
        v.tallBox.scale.set(1.25, 0.85, 1.0);
        v.tallBox.position.set(-0.15, WHEEL_R + 0.5, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0xECECEC, { roughness: 0.45, metalness: 0.1 });
        v.cabin.scale.set(0.7, 1.25, 0.94);
        v.cabin.position.set(-0.7, WHEEL_R + 1.0, 0);
        v.bed.visible = true; // front conditioning box
        v.bed.material = this.palette.mat(0xECECEC, { roughness: 0.5, metalness: 0.1 });
        v.bed.scale.set(0.8, 0.7, 1.0);
        v.bed.position.set(0.95, WHEEL_R + 0.28, 0);
        break;
      }
      case KIND.MASCOT_MOBILE: {
        // Bright team-colored body + a big spherical mascot head on top with two
        // little box ears. Festive saturated paint.
        v.body.material = this.palette.mat(0xC8392E, { roughness: 0.5, metalness: 0.1 });
        v.body.scale.set(0.9, 0.95, 1.0);
        v.body.position.set(0, WHEEL_R + 0.3, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0x1F4FB0, { roughness: 0.4, metalness: 0.1 });
        v.cabin.scale.set(0.7, 0.7, 0.9);
        v.cabin.position.set(0.3, WHEEL_R + 0.82, 0);
        v.bigSphere.visible = true; // mascot head
        v.bigSphere.material = this.palette.mat(0xF2B705, { roughness: 0.45 });
        v.bigSphere.scale.set(1.0, 1.0, 1.0);
        v.bigSphere.position.set(-0.35, WHEEL_R + 1.35, 0);
        v.ear1.visible = true;
        v.ear1.material = this.palette.mat(0xC8392E, { roughness: 0.5 });
        v.ear1.position.set(-0.35, WHEEL_R + 1.85, 0.3);
        v.ear2.visible = true;
        v.ear2.material = this.palette.mat(0xC8392E, { roughness: 0.5 });
        v.ear2.position.set(-0.35, WHEEL_R + 1.85, -0.3);
        break;
      }
      case KIND.BLIMP_FLATBED: {
        // Long low flatbed (body stretched) with a flat deck (bed) hauling a big
        // elongated blimp (sphere stretched long) + pickup-style cabin up front.
        v.body.material = this.palette.mat(0x5A6B7A, { roughness: 0.55, metalness: 0.2 });
        v.body.scale.set(1.7, 0.55, 1.0);
        v.body.position.set(0, WHEEL_R + 0.18, 0);
        v.bed.visible = true; // flat deck
        v.bed.material = this.palette.mat(0x3A3F44, { roughness: 0.6, metalness: 0.15 });
        v.bed.scale.set(2.0, 0.4, 1.05);
        v.bed.position.set(-0.2, WHEEL_R + 0.45, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0x2B3A42, { roughness: 0.3, metalness: 0.3 });
        v.cabin.scale.set(0.5, 0.75, 0.9);
        v.cabin.position.set(1.4, WHEEL_R + 0.62, 0);
        v.blimp.visible = true;
        v.blimp.material = this.palette.mat(0xE3E7EB, { roughness: 0.4, metalness: 0.1 });
        v.blimp.scale.set(2.6, 0.85, 0.85); // elongate along X
        v.blimp.position.set(-0.4, WHEEL_R + 1.25, 0);
        // Two thin tie-down boxes lashing the blimp to the deck (reuse ears).
        v.ear1.visible = true;
        v.ear1.material = this.palette.mat(0x222629, { roughness: 0.7 });
        v.ear1.scale.set(0.4, 1.6, 0.3);
        v.ear1.position.set(0.4, WHEEL_R + 0.85, 0);
        v.ear2.visible = true;
        v.ear2.material = this.palette.mat(0x222629, { roughness: 0.7 });
        v.ear2.scale.set(0.4, 1.6, 0.3);
        v.ear2.position.set(-1.1, WHEEL_R + 0.85, 0);
        break;
      }

      // ---- CROSS-LOCATION running gag -------------------------------------
      case KIND.LOST_TOURIST_VAN: {
        // Ordinary van silhouette (tallBox + cabin) with a piled roof luggage
        // box — perpetually lost, no logos/text.
        v.body.visible = false;
        v.tallBox.visible = true;
        v.tallBox.material = this.palette.mat(0xE8E2D2, { roughness: 0.6, metalness: 0.05 });
        v.tallBox.scale.set(1.25, 1.0, 1.0);
        v.tallBox.position.set(-0.2, WHEEL_R + 0.62, 0);
        v.cabin.visible = true;
        v.cabin.material = this.palette.mat(0x2B3A42, { roughness: 0.3, metalness: 0.3 });
        v.cabin.scale.set(0.55, 0.7, 0.92);
        v.cabin.position.set(1.05, WHEEL_R + 0.72, 0);
        v.roofLuggage.visible = true;
        v.roofLuggage.material = this.palette.mat(0x8A6D4B, { roughness: 0.7 });
        v.roofLuggage.scale.set(1.0, 1.0, 0.95);
        v.roofLuggage.position.set(-0.35, WHEEL_R + 1.32, 0);
        break;
      }

      default: {
        v.cabin.visible = true;
        v.body.position.set(0, WHEEL_R + 0.31, 0);
        v.cabin.position.set(-0.1, WHEEL_R + 0.85, 0);
      }
    }
  }
}
