// DayNightCycle.js — drives the light rig + Sky from timeOfDay (CONTRACT §6).
//
// `update(timeOfDay)` is called every frame by main with `state.timeOfDay`
// (0..1 during OPEN, and a fixed mid-morning ~0.18 during MORNING/REPORT).
// It maps that single scalar onto a sun arc and a warm->cool color/intensity
// ramp, then pushes the result into `lights.sun` (position + color + intensity),
// `lights.hemi`, `lights.ambient`, the scene fog tint, and `sky.setSky({...})`.
//
// Depends only on three (per CONTRACT §6 — world modules take three + Palette +
// balance and are driven by main via methods, never the bus). The §9 palette
// hexes are the warm/cool anchors we lerp between; no sim imports, no randomness.

import * as THREE from 'three';

// ---- §9 palette anchors (the colors we interpolate between) -------------
const SKY_DAY_TOP = 0x4fa4e0;     // cool blue overhead at high noon
const SKY_DAY_BOTTOM = 0xfff3c4;  // warm cream near the horizon by day
const SKY_DUSK = 0xf4a259;        // orange wash at sunrise/sunset
const SKY_NIGHT = 0x1b2a4a;       // deep navy night
const SUN = 0xfff1b8;             // warm white-gold sunlight at altitude

// Sunlight cools/warms with elevation: golden-orange low on the horizon, a
// near-white warm key high in the sky. We blend SUN_HORIZON -> SUN by elevation.
const SUN_HORIZON = 0xffb070;     // warm low-sun gold

// ---- intensity & tuning scalars -----------------------------------------
const SUN_BASE = 2.2;       // peak directional intensity at zenith (sin elev = 1)
const HEMI_DAY = 0.65;      // hemisphere fill at full day
const HEMI_NIGHT = 0.12;    // hemisphere fill floor at night (cool moonlight)
const AMBIENT_DAY = 0.18;   // ambient floor by day
const AMBIENT_NIGHT = 0.08; // ambient floor at night (keeps shadows readable)
const SUN_ORBIT_RADIUS = 30; // how far out to place the directional "sun"
const FOG_DAY = 0xfff3c4;   // warm cream fog by day (matches sky bottom)
const FOG_NIGHT = 0x1b2a4a; // navy fog at night (matches sky night)

// clamp helper (kept local so the file leans only on three).
function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

// ---- per-weather MODIFIER profiles --------------------------------------
// DayNightCycle is the single owner of the weather look: it computes the clean
// day/night arc first, then blends the result toward overcast by these factors
// AFTER the arc, so the two systems compose instead of fighting (the Sky's own
// per-frame tinting is left at identity — see main wiring / Sky.setWeather).
//   desat    : 0..1 pull of the sky/sun/fog COLORS toward neutral gray
//   tint     : multiplicative color wash applied to the sky + sun disc
//   lightMul : scale on the directional sun's intensity (grayer, dimmer key)
//   hemiMul  : scale on the hemisphere fill intensity
//   ambBoost : additive lift to the ambient floor (storms are dark but flat,
//              not pitch black — a touch of extra fill keeps shadows readable)
//   fogGray  : 0..1 pull of the fog tint toward the overcast gray
const WEATHER_PROFILE = {
  SUNNY_HOT: { desat: 0.00, tint: 0xffffff, lightMul: 1.00, hemiMul: 1.00, ambBoost: 0.00, fogGray: 0.00 },
  SUNNY:     { desat: 0.00, tint: 0xffffff, lightMul: 1.00, hemiMul: 1.00, ambBoost: 0.00, fogGray: 0.00 },
  CLOUDY:    { desat: 0.45, tint: 0xc8cdd2, lightMul: 0.62, hemiMul: 0.85, ambBoost: 0.04, fogGray: 0.45 },
  RAIN:      { desat: 0.72, tint: 0x97a0a8, lightMul: 0.38, hemiMul: 0.65, ambBoost: 0.08, fogGray: 0.75 },
  STORM:     { desat: 0.88, tint: 0x6f767d, lightMul: 0.22, hemiMul: 0.50, ambBoost: 0.12, fogGray: 0.92 },
};
const DEFAULT_PROFILE = WEATHER_PROFILE.SUNNY;

// The neutral overcast gray that COLORS are pulled toward (cool, flat sky).
const OVERCAST_GRAY = 0x6b7178;

export class DayNightCycle {
  /**
   * @param {{ hemi: THREE.HemisphereLight, sun: THREE.DirectionalLight, ambient: THREE.AmbientLight }} lights
   *        the rig returned by createLights() — animated in place each frame.
   * @param {{ setSky: (o: object) => void }} sky  the Sky instance to drive.
   */
  constructor(lights, sky) {
    this.lights = lights;
    this.sky = sky;

    // Reusable color/vector scratch so update() never allocates per frame.
    this._topColor = new THREE.Color();
    this._bottomColor = new THREE.Color();
    this._sunColor = new THREE.Color();
    this._hemiSky = new THREE.Color();
    this._hemiGround = new THREE.Color();
    this._fogColor = new THREE.Color();
    this._sunDir = new THREE.Vector3();

    // Pre-parsed palette anchors (parsed once; only ever read via .copy/.lerp).
    this._cDayTop = new THREE.Color(SKY_DAY_TOP);
    this._cDayBottom = new THREE.Color(SKY_DAY_BOTTOM);
    this._cDusk = new THREE.Color(SKY_DUSK);
    this._cNight = new THREE.Color(SKY_NIGHT);
    this._cSun = new THREE.Color(SUN);
    this._cSunHorizon = new THREE.Color(SUN_HORIZON);
    this._cGrass = new THREE.Color(0x8cc152); // hemisphere ground bounce (warm)
    this._cFogDay = new THREE.Color(FOG_DAY);
    this._cFogNight = new THREE.Color(FOG_NIGHT);

    // --- weather MODIFIER state (composed on top of the day arc) -----------
    // The active profile + its parsed tint/overcast colors. SUNNY = identity,
    // so a fresh DayNightCycle renders exactly the old clear-sky look.
    this._weather = DEFAULT_PROFILE;
    this._weatherTint = new THREE.Color(DEFAULT_PROFILE.tint);
    this._cOvercast = new THREE.Color(OVERCAST_GRAY); // gray colors are pulled toward
    this._cFogOvercast = new THREE.Color(OVERCAST_GRAY); // fog gray target

    // --- per-LOCATION tint state (composed AFTER weather, same cadence) -----
    // A subtle venue nudge: after the day arc + weather, the sky top/bottom and
    // fog are lerped toward these targets by `_locStrength`. Default strength 0
    // is identity, so before setLocation()/setLocationTint() is ever called the
    // look is exactly the old (location-neutral) sky. Parsed once into scratch
    // Colors; setLocation only re-.set()s them (no per-frame allocation).
    this._locKey = null;            // active key (for idempotency); null = neutral
    this._locStrength = 0;          // 0 = no tint; LOCATION_THEMES uses 0.10–0.16
    this._cLocTop = new THREE.Color();    // sky-top target
    this._cLocBottom = new THREE.Color(); // sky-bottom target
    this._cLocFog = new THREE.Color();    // fog target

    // The fog lives on the scene, which we can reach through the sun's parent
    // (the sun + its target were added to the scene by createLights). We resolve
    // it lazily in update() since the light may not be parented at construction.
    this._scene = null;

    // Paint an initial mid-morning frame so nothing flashes black on first show.
    this.update(0.18);
  }

  /**
   * setWeather(key) — select the weather MODIFIER blended on top of the day
   * arc. Clear keys (SUNNY / SUNNY_HOT) are identity so the bright look is
   * preserved exactly; overcast keys darken & desaturate the sky/sun/fog and
   * dim the light rig (STORM darker than RAIN, RAIN darker than CLOUDY).
   * Cheap; stores parsed state only (no allocation) and unknown keys fall back
   * to clear. The next update() applies it.
   * @param {string} key  a WEATHER key ('SUNNY_HOT'|'SUNNY'|'CLOUDY'|'RAIN'|'STORM').
   */
  setWeather(key) {
    this._weather = WEATHER_PROFILE[key] || DEFAULT_PROFILE;
    this._weatherTint.set(this._weather.tint);
  }

  // Pull a color toward the flat overcast gray (by `desat`) then multiply by
  // the weather tint, in place. No allocation. Identity when desat==0 and
  // tint==white (the SUNNY profile), so clear days are untouched.
  _applyWeather(color) {
    const w = this._weather;
    if (w.desat > 0) color.lerp(this._cOvercast, w.desat);
    color.multiply(this._weatherTint);
  }

  /**
   * setLocation(skyTint) / setLocationTint(skyTint) — store the SUBTLE per-venue
   * sky/fog nudge composed AFTER the day arc + weather (same owner & cadence as
   * setWeather). Pass a LOCATION_THEMES[key].skyTint object
   * `{ top, bottom, fog, strength }`; pass null/undefined to clear the tint and
   * return to the neutral look. Cheap: parses hexes into scratch Colors only (no
   * allocation). The next update() applies it. NOTE: this takes the skyTint
   * DATA, not a key — main.js looks up LOCATION_THEMES[key].skyTint and passes
   * it in (DayNightCycle stays bus-free and never imports the theme table).
   * @param {{top:number,bottom:number,fog:number,strength:number}|null} skyTint
   */
  setLocationTint(skyTint) {
    if (!skyTint) {
      // Explicit clear -> neutral (no venue tint).
      this._locKey = null;
      this._locStrength = 0;
      return;
    }
    this._locKey = skyTint;                       // identity ref for idempotency
    this._locStrength = clamp(skyTint.strength || 0, 0, 1);
    this._cLocTop.set(skyTint.top);
    this._cLocBottom.set(skyTint.bottom);
    this._cLocFog.set(skyTint.fog);
  }

  // Alias kept for the contract's name parity (setLocation(skyTint)).
  setLocation(skyTint) {
    // Idempotent on the same skyTint object: skip the re-parse if unchanged.
    if (skyTint && skyTint === this._locKey) return;
    this.setLocationTint(skyTint);
  }

  // Nudge a color toward its per-location target by `_locStrength`, in place.
  // No allocation. Identity when strength==0 (before setLocation / after a
  // clear), so the neutral sky is untouched. Applied AFTER _applyWeather so the
  // venue reads through whatever the weather left behind.
  _applyLocationTint(color, target) {
    if (this._locStrength > 0) color.lerp(target, this._locStrength);
  }

  /**
   * Map timeOfDay∈[0,1] onto the DAYTIME sun arc and apply lighting + sky.
   * In this game timeOfDay 0..1 spans the business day 09:00 -> 18:00, so it is
   * daylit throughout — never night. The sun rises in the morning, peaks near
   * midday, and warms to a golden hour as the stand closes.
   *   t=0   -> 09:00, warm low morning sun in the east
   *   t=0.5 -> midday, high near-white sun
   *   t=1   -> 18:00, warm low evening sun in the west
   * @param {number} timeOfDay  0..1 (clamped).
   */
  update(timeOfDay) {
    const t = clamp(timeOfDay, 0, 1);

    // noon: 0 at the open/close ends, 1 at midday — the master "height" curve.
    const noon = Math.sin(Math.PI * t);
    // Horizontal sweep: sun travels from the east (+X) to the west (-X).
    const az = Math.PI * (0.18 + 0.64 * t);
    // Sun height factor stays well above the horizon all day (min ~0.36).
    const elev = 0.36 + 0.64 * noon;
    // Direction FROM the scene TOWARD the sun (+Z tilt frames the diorama).
    this._sunDir.set(Math.cos(az), elev, 0.42).normalize();

    const dayAmount = clamp(noon, 0, 1);          // how high/white the sun is
    const golden = clamp(1 - noon, 0, 1) * 0.7;   // morning/evening warmth
    const litAmount = 0.78 + 0.22 * noon;         // always lit during business hours

    // Active weather modifier (identity for SUNNY/SUNNY_HOT — clear days are
    // computed exactly as before, then left untouched by every _applyWeather).
    const wx = this._weather;

    // Directional intensity: bright all day, brightest at midday — then scaled
    // DOWN by the weather (gray, flat key light under cloud/rain/storm).
    const sunIntensity = SUN_BASE * (0.6 + 0.4 * dayAmount) * wx.lightMul;

    // --- SUN light color: horizon-gold -> warm white by elevation, then
    //     desaturated/tinted toward overcast gray for wet skies --------------
    this._sunColor.copy(this._cSunHorizon).lerp(this._cSun, dayAmount);
    this._applyWeather(this._sunColor);

    // --- SUN light position: place along sunDir at a fixed orbit radius -----
    // (Three derives the light direction + shadow camera from position-target.)
    const sun = this.lights.sun;
    sun.position.copy(this._sunDir).multiplyScalar(SUN_ORBIT_RADIUS);
    sun.color.copy(this._sunColor);
    sun.intensity = sunIntensity;
    sun.castShadow = true;

    // --- HEMISPHERE fill: warm-cream sky tint + grass bounce, dimmed by
    //     weather; its sky-side color also washes gray so bounce isn't sunny --
    this._hemiSky.copy(this._cDusk).lerp(this._cDayTop, dayAmount);
    this._applyWeather(this._hemiSky);
    this._hemiGround.copy(this._cGrass);
    const hemi = this.lights.hemi;
    hemi.color.copy(this._hemiSky);
    hemi.groundColor.copy(this._hemiGround);
    hemi.intensity = HEMI_DAY * litAmount * wx.hemiMul;

    // --- AMBIENT floor: lift a touch under storms so the dark scene stays
    //     readable (flat, not pitch black) ----------------------------------
    this.lights.ambient.intensity = AMBIENT_DAY + wx.ambBoost;

    // --- FOG tint: warm cream by day -> overcast gray by weather ------------
    if (!this._scene && sun.parent) this._scene = sun.parent;
    if (this._scene && this._scene.fog) {
      this._fogColor.copy(this._cFogDay).lerp(this._cDusk, golden * 0.5);
      if (wx.fogGray > 0) this._fogColor.lerp(this._cFogOvercast, wx.fogGray);
      this._applyLocationTint(this._fogColor, this._cLocFog); // venue nudge, after weather
      this._scene.fog.color.copy(this._fogColor);
    }

    // --- SKY gradient: blue overhead, cream horizon, dusk-warmed at the ends,
    //     then washed toward flat overcast gray by the weather modifier ------
    this._topColor.copy(this._cDayTop).lerp(this._cDusk, golden * 0.35);
    this._bottomColor.copy(this._cDayBottom).lerp(this._cDusk, golden);
    this._applyWeather(this._topColor);
    this._applyWeather(this._bottomColor);
    // Per-location nudge, composed AFTER weather (subtle, by _locStrength).
    this._applyLocationTint(this._topColor, this._cLocTop);
    this._applyLocationTint(this._bottomColor, this._cLocBottom);

    // The sun disc fades out under heavy overcast (no visible sun in a storm).
    const discIntensity = clamp(litAmount * (1 - wx.desat * 0.9), 0, 1);

    this.sky.setSky({
      topColor: this._topColor,
      bottomColor: this._bottomColor,
      sunDir: this._sunDir,
      sunColor: this._sunColor,
      sunIntensity: discIntensity,
    });
  }
}
