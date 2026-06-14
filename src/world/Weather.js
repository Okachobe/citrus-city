// Weather.js — WeatherFX: the atmospheric layer of the diorama (CONTRACT §6).
//
// Three independent effects, all driven by the active weather key:
//   * Clouds  — one InstancedMesh of a soft blob; how many are visible (and how
//               fast they drift) depends on the weather. They lazily creep
//               across the sky and wrap around, so the pool is allocated once.
//   * Rain    — a SINGLE pooled THREE.Points field. We never recreate it: rain
//               on/off is just `.visible`, and update(dt) rewrites only the
//               position attribute's y (and recycled x/z) — no per-frame allocs.
//   * Lightning — STORM only. An occasional bright flash applied as an ADDITIVE
//               delta on top of whatever DayNightCycle set this frame (see the
//               note on update()), decaying quickly back to zero.
//
// Driven by main via methods (setWeather / update), never via the bus (§6).
// Depends only on three + Palette + balance. No randomness from src/sim rules
// apply here (this is /world, not /sim) — but the sim is the source of truth for
// *which* weather we are in; we are purely cosmetic, so a local Math.random for
// flash timing / particle scatter is fine and intentional.

import * as THREE from 'three';
import { COLORS } from '../engine/Palette.js';
import { WEATHER_BY_KEY } from '../sim/balance.js';

// ---- tuning (local cosmetics, not gameplay — kept out of balance.js) -------

// How many cloud instances are shown per weather key (out of CLOUD_POOL).
// Clear skies get a few lazy puffs; overcast/rainy skies get a thick deck.
const CLOUD_COUNT_BY_WEATHER = {
  SUNNY_HOT: 2,
  SUNNY: 4,
  CLOUDY: 9,
  RAIN: 11,
  STORM: 12,
};
const CLOUD_POOL = 12;            // max instances ever needed (= biggest count)

// Cloud field geometry (above and around the stand; the ortho cam looks at it).
const CLOUD_Y = 26;               // height of the cloud deck
const CLOUD_SPREAD_X = 90;        // half-width the clouds wander across before wrap
const CLOUD_SPREAD_Z = 70;        // depth band
const CLOUD_DRIFT = 1.6;          // base drift speed (world units / sec) in +X
const CLOUD_MIN_SCALE = 5;
const CLOUD_MAX_SCALE = 11;

// Rain field.
const RAIN_COUNT = 1400;          // particles in the pooled Points cloud
const RAIN_AREA_X = 60;           // box the rain falls within (centered on origin)
const RAIN_AREA_Z = 50;
const RAIN_TOP = 30;              // spawn height
const RAIN_BOTTOM = 0;            // recycle below this
const RAIN_SPEED_LIGHT = 28;      // fall speed (units/sec) for RAIN
const RAIN_SPEED_STORM = 46;      // faster, harder rain for STORM
const RAIN_DRIFT_X = -4;          // slight wind slant on the rain

// Lightning (STORM only).
const FLASH_MIN_GAP = 2.5;        // seconds between possible strikes (min)
const FLASH_MAX_GAP = 8.0;        // seconds between possible strikes (max)
const FLASH_SUN_BOOST = 2.4;      // additive intensity added to lights.sun at peak
const FLASH_AMBIENT_BOOST = 1.6;  // additive intensity added to lights.ambient
const FLASH_DECAY = 7.0;          // how fast (per sec) the flash energy decays

export class WeatherFX {
  /**
   * @param {THREE.Scene} scene  the scene to add the cloud + rain meshes to.
   * @param {import('../engine/Palette.js').Palette} palette  shared mat/geo cache.
   * @param {{ sun: THREE.DirectionalLight, ambient: THREE.AmbientLight }} lights
   *        the light rig handles (from createLights) — used for the STORM flash.
   * @param {{ onFlash?: function }} [opts]  optional hooks. `onFlash` fires once
   *        per STORM lightning pulse (the moment the flash snaps to full energy),
   *        so main can layer a thunder cue on top of the purely-visual flash
   *        (§12.5). It does not affect the flash itself. Omitted ⇒ no callback.
   */
  constructor(scene, palette, lights, opts = {}) {
    this.scene = scene;
    this.palette = palette;
    this.lights = lights;
    // Optional per-pulse lightning callback (e.g. () => sfx.thunder()); stored as
    // null when absent so _tickLightning can cheaply skip it. Cosmetic only.
    this._onFlash = typeof opts.onFlash === 'function' ? opts.onFlash : null;

    this.key = 'SUNNY';           // current weather key (cosmetic state)
    this._cloudsShown = 0;        // active instance count for the current weather
    this._rainSpeed = RAIN_SPEED_LIGHT;

    // Lightning flash state. `_flashEnergy` is the additive boost (0..1) applied
    // on top of DayNightCycle's freshly-assigned base each frame; since the base
    // is overwritten every frame there's nothing to un-bias, so we just add it.
    this._flashEnergy = 0;
    this._flashTimer = this._nextFlashGap();

    // group holds clouds + rain so a teardown can remove everything at once.
    this.group = new THREE.Group();
    this.group.name = 'WeatherFX';
    scene.add(this.group);

    this._buildClouds();
    this._buildRain();

    // Paint the initial weather (also sets cloud count / rain visibility).
    this.setWeather(this.key);
  }

  // ---- construction helpers ------------------------------------------------

  // One InstancedMesh of a low-poly "puff" (a low-detail sphere reads as a soft
  // cloud at the diorama scale and is far cheaper than several merged spheres).
  // Each instance gets a fixed home position + scale; drift is applied to the
  // matrices in update() by advancing a per-instance phase.
  _buildClouds() {
    const geo = this.palette.geo('cloudPuff', () =>
      new THREE.IcosahedronGeometry(1, 1)); // unit radius; scaled per instance
    // Soft cream/white, flat-shaded, slightly translucent so the sky reads
    // through thin clouds. Unlit-ish look via low roughness + emissive lift so
    // they don't go muddy when the sun is low.
    const mat = this.palette.mat(0xF7F7FA, {
      flatShading: true,
      roughness: 1.0,
      metalness: 0.0,
      transparent: true,
      opacity: 0.92,
      emissive: 0x9aa0ad,
      emissiveIntensity: 0.15,
    });

    const clouds = new THREE.InstancedMesh(geo, mat, CLOUD_POOL);
    clouds.castShadow = false;     // clouds shouldn't pock the diorama floor
    clouds.receiveShadow = false;
    clouds.frustumCulled = false;  // they ring the whole sky; keep them resident
    clouds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    // Per-instance immutable layout: a home base position, a drift phase offset
    // (so they don't all wrap in lockstep), a scale, and a flattening factor
    // (clouds are wider than tall).
    this._cloudData = [];
    for (let i = 0; i < CLOUD_POOL; i++) {
      const t = i / CLOUD_POOL;
      this._cloudData.push({
        baseX: (Math.random() * 2 - 1) * CLOUD_SPREAD_X,
        z: (Math.random() * 2 - 1) * CLOUD_SPREAD_Z,
        y: CLOUD_Y + (Math.random() * 2 - 1) * 4,
        scale: CLOUD_MIN_SCALE + Math.random() * (CLOUD_MAX_SCALE - CLOUD_MIN_SCALE),
        flat: 0.45 + Math.random() * 0.2,     // y-squash so puffs look like decks
        speed: CLOUD_DRIFT * (0.6 + 0.8 * t),  // varied drift per instance
        phase: Math.random() * CLOUD_SPREAD_X * 2,
      });
    }

    this._cloudMesh = clouds;
    this._cloudDummy = new THREE.Object3D();   // scratch matrix composer (reused)
    this.group.add(clouds);

    // Lay down the initial matrices once so the first frame is correct even
    // before update() runs.
    this._updateCloudMatrices(0);
  }

  // A single pooled THREE.Points: one BufferGeometry whose position attribute we
  // mutate in place every frame. Toggled with .visible; never recreated.
  _buildRain() {
    const positions = new Float32Array(RAIN_COUNT * 3);
    // Per-particle fall speed jitter so the streaks don't look like a solid
    // sheet; stored alongside the buffer (not a GPU attribute).
    this._rainVel = new Float32Array(RAIN_COUNT);

    for (let i = 0; i < RAIN_COUNT; i++) {
      positions[i * 3 + 0] = (Math.random() * 2 - 1) * RAIN_AREA_X * 0.5;
      positions[i * 3 + 1] = Math.random() * RAIN_TOP;        // staggered fall
      positions[i * 3 + 2] = (Math.random() * 2 - 1) * RAIN_AREA_Z * 0.5;
      this._rainVel[i] = 0.85 + Math.random() * 0.45;          // 0.85..1.3x
    }

    const geo = new THREE.BufferGeometry();
    this._rainPositions = positions;
    this._rainAttr = new THREE.BufferAttribute(positions, 3);
    this._rainAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this._rainAttr);

    // Cool, slightly translucent droplets. PointsMaterial with sizeAttenuation
    // so distant rain reads thinner. Color leans to the §9 info blue.
    const mat = new THREE.PointsMaterial({
      color: 0xBCD3E6,
      size: 0.28,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,           // don't let rain occlude itself harshly
    });

    const rain = new THREE.Points(geo, mat);
    rain.frustumCulled = false;    // covers the whole scene; keep resident
    rain.visible = false;          // off until a wet weather sets it on
    this._rainMesh = rain;
    this._rainGeo = geo;
    this.group.add(rain);
  }

  // ---- public API ----------------------------------------------------------

  /**
   * setWeather(key) — switch the cosmetic weather. Adjusts how many clouds are
   * visible, whether/how hard it rains, and arms (or disarms) lightning. Cheap;
   * does not allocate. Unknown keys fall back to a clear sky.
   * @param {string} key  a WEATHER key ('SUNNY_HOT'|'SUNNY'|'CLOUDY'|'RAIN'|'STORM').
   */
  setWeather(key) {
    this.key = (key in CLOUD_COUNT_BY_WEATHER) ? key : 'SUNNY';

    // Clouds: clamp the requested count to the pool and hide the rest by
    // pushing their matrices off-stage (handled in _updateCloudMatrices).
    this._cloudsShown = Math.min(CLOUD_POOL, CLOUD_COUNT_BY_WEATHER[this.key]);
    this._cloudMesh.count = this._cloudsShown;
    this._cloudMesh.instanceMatrix.needsUpdate = true;

    // Tint the deck darker for wet/stormy skies, brighter for clear ones. The
    // cloud material is shared via the Palette, but it's a dedicated cloud
    // material (no other module asks for 0xF7F7FA with these props), so tinting
    // it here only affects our clouds.
    const wet = this.key === 'RAIN' || this.key === 'STORM';
    const mat = this._cloudMesh.material;
    if (this.key === 'STORM') {
      mat.color.setHex(0x6E7480);          // bruised storm gray
      mat.emissiveIntensity = 0.05;
    } else if (this.key === 'RAIN') {
      mat.color.setHex(0x9AA0AD);          // overcast gray
      mat.emissiveIntensity = 0.08;
    } else if (this.key === 'CLOUDY') {
      mat.color.setHex(0xD9DBE0);          // soft gray-white
      mat.emissiveIntensity = 0.12;
    } else {
      mat.color.setHex(0xF7F7FA);          // bright fair-weather white
      mat.emissiveIntensity = 0.18;
    }

    // Rain: on for RAIN/STORM, harder for STORM.
    this._rainMesh.visible = wet;
    this._rainSpeed = this.key === 'STORM' ? RAIN_SPEED_STORM : RAIN_SPEED_LIGHT;
    this._rainMesh.material.opacity = this.key === 'STORM' ? 0.82 : 0.72;

    // Lightning: only STORM strikes. Reset the flash so a fresh storm doesn't
    // immediately fire (and a cleared sky cancels any pending bias next frame).
    this._flashEnergy = 0;
    this._flashTimer = this._nextFlashGap();
  }

  /**
   * update(dt) — advance clouds (drift) and rain (fall), and tick the STORM
   * lightning flash. Call once per rendered frame from main's onFrame.
   *
   * IMPORTANT (lightning vs. DayNightCycle): DayNightCycle.update() OVERWRITES
   * lights.sun.intensity / lights.ambient.intensity every frame from timeOfDay.
   * Per CONTRACT §10, main calls dayNight.update(...) and THEN weatherFX.update(),
   * so we add our flash as an ADDITIVE delta on top of the fresh base set this
   * frame. Because that base is reassigned every frame, there's no bias to track
   * or undo: we simply add the decayed flash energy, which brightens the sky and
   * decays monotonically back to the clean base.
   * @param {number} dt  real seconds since the last frame.
   */
  update(dt) {
    if (dt > 0.1) dt = 0.1;       // clamp huge tab-switch deltas (match Loop)

    this._driftClouds(dt);
    if (this._rainMesh.visible) this._fallRain(dt);
    this._tickLightning(dt);
  }

  // ---- animation -----------------------------------------------------------

  _driftClouds(dt) {
    // Advance every active instance's drift phase, then rebuild its matrix.
    for (let i = 0; i < this._cloudsShown; i++) {
      this._cloudData[i].phase += this._cloudData[i].speed * dt;
    }
    this._updateCloudMatrices(0);
  }

  // Compose the instance matrices from the per-instance layout + current phase.
  // Clouds drift in +X and wrap within [-CLOUD_SPREAD_X, +CLOUD_SPREAD_X].
  _updateCloudMatrices() {
    const span = CLOUD_SPREAD_X * 2;
    const d = this._cloudDummy;
    for (let i = 0; i < this._cloudsShown; i++) {
      const c = this._cloudData[i];
      // wrap the drifting x back into the band so clouds endlessly recirculate
      let x = c.baseX + c.phase;
      x = ((x + CLOUD_SPREAD_X) % span + span) % span - CLOUD_SPREAD_X;
      d.position.set(x, c.y, c.z);
      d.scale.set(c.scale, c.scale * c.flat, c.scale);
      d.rotation.set(0, 0, 0);
      d.updateMatrix();
      this._cloudMesh.setMatrixAt(i, d.matrix);
    }
    this._cloudMesh.instanceMatrix.needsUpdate = true;
  }

  // Rain falls straight down (with a slight wind slant) and recycles to the top
  // once it passes the ground. We mutate ONLY the position buffer in place.
  _fallRain(dt) {
    const pos = this._rainPositions;
    const vel = this._rainVel;
    const fall = this._rainSpeed * dt;
    const slant = RAIN_DRIFT_X * dt;
    const halfX = RAIN_AREA_X * 0.5;
    const halfZ = RAIN_AREA_Z * 0.5;

    for (let i = 0; i < RAIN_COUNT; i++) {
      const iy = i * 3 + 1;
      pos[iy] -= fall * vel[i];
      pos[i * 3] += slant;        // gentle wind drift in -X

      if (pos[iy] <= RAIN_BOTTOM) {
        // recycle to the top with fresh x/z scatter so streaks don't repeat
        pos[iy] = RAIN_TOP + Math.random() * 2;
        pos[i * 3] = (Math.random() * 2 - 1) * halfX;
        pos[i * 3 + 2] = (Math.random() * 2 - 1) * halfZ;
      } else if (pos[i * 3] < -halfX) {
        pos[i * 3] += RAIN_AREA_X;  // wrap horizontally so wind doesn't empty one side
      }
    }
    this._rainAttr.needsUpdate = true;
  }

  // STORM lightning: count down to a strike, snap flash energy to full, then
  // decay it. Apply the (decaying) energy as a purely ADDITIVE boost on top of
  // the fresh base DayNightCycle set this frame (main runs dayNight.update()
  // BEFORE weatherFX.update(), §10). Because the base is overwritten by direct
  // assignment every frame, there's nothing to "remove" — adding the decayed
  // energy each frame yields a flash that decays monotonically to the clean base
  // and never goes negative.
  _tickLightning(dt) {
    if (this.key !== 'STORM') {
      this._flashEnergy = 0;
      return;
    }

    // Decay any existing flash toward zero.
    if (this._flashEnergy > 0) {
      this._flashEnergy = Math.max(0, this._flashEnergy - FLASH_DECAY * dt * this._flashEnergy - 0.01 * dt);
      // (multiplicative-ish decay: fast initial drop, quick tail to zero)
      if (this._flashEnergy < 0.01) this._flashEnergy = 0;
    }

    // Tick toward the next strike; when it fires, snap to full energy. A short
    // double-flicker is created by re-arming with a tiny gap roughly half the
    // time (storms often flash twice).
    this._flashTimer -= dt;
    if (this._flashTimer <= 0) {
      this._flashEnergy = 1;
      this._flashTimer = (Math.random() < 0.5)
        ? 0.08 + Math.random() * 0.12        // quick re-flash
        : this._nextFlashGap();
      // Notify the (optional) per-pulse hook AFTER the visual flash is armed, so
      // the thunder cue layers on top of the exact frame the sky flashes. Guarded
      // so a throwing callback can never disturb the lightning/decay logic.
      if (this._onFlash) {
        try { this._onFlash(); } catch (_) { /* cosmetic hook must never throw up */ }
      }
    }

    // Apply the additive boost on top of this frame's fresh base (only when
    // there's energy to add).
    if (this._flashEnergy > 0) {
      if (this.lights?.sun) this.lights.sun.intensity += FLASH_SUN_BOOST * this._flashEnergy;
      if (this.lights?.ambient) this.lights.ambient.intensity += FLASH_AMBIENT_BOOST * this._flashEnergy;
    }
  }

  _nextFlashGap() {
    return FLASH_MIN_GAP + Math.random() * (FLASH_MAX_GAP - FLASH_MIN_GAP);
  }

  // ---- teardown ------------------------------------------------------------

  // dispose() — remove our meshes from the scene and free the rain geometry.
  // (Cloud geo/mat are owned by the Palette cache and disposed by Palette.)
  dispose() {
    // The flash is purely additive on top of DayNightCycle's per-frame base, so
    // there's no lingering bias to undo — the next dayNight.update() restores the
    // clean intensity. Just drop our state and meshes.
    this._flashEnergy = 0;

    this.scene.remove(this.group);
    this._rainGeo.dispose();
    this._rainMesh.material.dispose();
  }
}
