// Sky.js — the diorama's backdrop dome + sun disc (CONTRACT §6 & §9).
//
// A single inward-facing BackSide sphere (radius ~120) carries a smooth
// two-color vertical gradient via a tiny custom shader; a canvas-textured
// Sprite rides along `sunDir` as the sun disc. The DayNightCycle drives both
// every frame through `setSky({topColor,bottomColor,sunDir,sunColor,sunIntensity})`,
// while `setWeather(key)` biases the whole palette toward overcast gray on
// RAIN/STORM days. World modules are driven by main via methods (never the bus).

import * as THREE from 'three';

// Dome geometry: large enough to sit well outside the ortho frustum, small
// enough to stay inside the camera's far plane (200, see SceneEnv).
const DOME_RADIUS = 120;

// Sun disc world distance — kept comfortably inside the dome so it always
// renders in front of the gradient.
const SUN_DISTANCE = 100;
const SUN_SPRITE_SCALE = 22; // visual diameter of the sun sprite in world units

// Per-weather tint applied multiplicatively to whatever colors DayNightCycle
// hands us. 1 = pass the sky colors through untouched; lower/grayer keys wash
// the dome toward a flat overcast. `desat` pulls each color toward its own
// luminance (0 = none, 1 = fully gray).
const WEATHER_LOOK = {
  SUNNY_HOT: { tint: 0xffffff, desat: 0.00 },
  SUNNY:     { tint: 0xffffff, desat: 0.00 },
  CLOUDY:    { tint: 0xc8cdd2, desat: 0.55 },
  RAIN:      { tint: 0x97a0a8, desat: 0.78 },
  STORM:     { tint: 0x6f767d, desat: 0.90 },
};
const DEFAULT_LOOK = WEATHER_LOOK.SUNNY;

// Gradient dome shader: a vertical lerp between two colors keyed off the
// fragment's normalized world height (sphere local Y in [-1,1] -> [0,1]).
const DOME_VERT = /* glsl */ `
  varying float vH;
  void main() {
    // normalize.y of the sphere position == cos(latitude), already in [-1,1]
    vH = clamp(normalize(position).y * 0.5 + 0.5, 0.0, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const DOME_FRAG = /* glsl */ `
  uniform vec3 uTop;
  uniform vec3 uBottom;
  varying float vH;
  void main() {
    // ease the horizon a touch so the bottom band reads as a warm glow
    float t = smoothstep(0.0, 1.0, vH);
    gl_FragColor = vec4(mix(uBottom, uTop, t), 1.0);
  }
`;

// Build a soft radial-gradient sun sprite on a canvas (no external assets).
function makeSunTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const c = size / 2;
  const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
  // bright opaque core fading to a soft transparent halo
  grad.addColorStop(0.00, 'rgba(255,255,255,1.0)');
  grad.addColorStop(0.25, 'rgba(255,255,255,1.0)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1.00, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class Sky {
  /**
   * @param {THREE.Scene} scene  meshes are added to `scene` in the constructor.
   */
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'Sky';

    // --- gradient dome -------------------------------------------------
    this._domeMat = new THREE.ShaderMaterial({
      uniforms: {
        uTop:    { value: new THREE.Color(0x4fa4e0) },   // SKY_DAY_TOP
        uBottom: { value: new THREE.Color(0xfff3c4) },   // SKY_DAY_BOTTOM
      },
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      side: THREE.BackSide,  // visible from the inside
      depthWrite: false,     // never occlude the scene; always the far backdrop
      fog: false,            // the dome is the horizon — fog must not tint it
    });
    const domeGeo = new THREE.SphereGeometry(DOME_RADIUS, 32, 16);
    this._dome = new THREE.Mesh(domeGeo, this._domeMat);
    this._dome.name = 'SkyDome';
    this._dome.renderOrder = -1; // paint behind everything else
    this.group.add(this._dome);

    // --- sun disc sprite ----------------------------------------------
    this._sunTex = makeSunTexture();
    this._sunMat = new THREE.SpriteMaterial({
      map: this._sunTex,
      color: new THREE.Color(0xfff1b8), // SUN
      transparent: true,
      depthWrite: false,
      depthTest: false,                 // float on top of the dome gradient
      blending: THREE.AdditiveBlending, // glowy sun, brightens the sky behind
      fog: false,
    });
    this._sun = new THREE.Sprite(this._sunMat);
    this._sun.name = 'SunDisc';
    this._sun.scale.setScalar(SUN_SPRITE_SCALE);
    this._sun.position.set(0, SUN_DISTANCE, 0);
    this._sun.renderOrder = 0;
    this.group.add(this._sun);

    // current weather look (mutates how setSky maps incoming colors)
    this._look = DEFAULT_LOOK;
    this._weatherTint = new THREE.Color(DEFAULT_LOOK.tint);

    // scratch colors reused every setSky call so we never allocate per frame
    this._scratchTop = new THREE.Color();
    this._scratchBottom = new THREE.Color();
    this._scratchSun = new THREE.Color();

    scene.add(this.group);
  }

  /**
   * Bias the dome/sun palette for the day's weather.
   *
   * NOTE (single owner of the weather look): DayNightCycle now composes the
   * weather darkening/desaturation ON TOP of the day arc and hands us colors
   * that are ALREADY weather-adjusted via setSky(). To avoid double-darkening,
   * Sky keeps its own look at IDENTITY (pass colors through untouched). This
   * method is retained so main's WEATHER wiring can call it harmlessly and so
   * Sky can be driven standalone in the future, but it intentionally no-ops the
   * tint while DayNightCycle is the source of truth.
   * @param {string} key  a WEATHER key (kept for API parity; currently unused).
   */
  setWeather(key) {
    void key;
    this._look = DEFAULT_LOOK;          // identity look — no extra tint/desat
    this._weatherTint.set(DEFAULT_LOOK.tint);
  }

  /**
   * Set the dome gradient + sun for the current moment (called every frame by
   * DayNightCycle). The incoming colors are tinted/desaturated by the active
   * weather look before being applied.
   * @param {object} p
   * @param {THREE.ColorRepresentation} p.topColor      gradient color at the zenith
   * @param {THREE.ColorRepresentation} p.bottomColor   gradient color at the horizon
   * @param {THREE.Vector3}             p.sunDir         unit-ish direction toward the sun
   * @param {THREE.ColorRepresentation} p.sunColor       tint of the sun disc
   * @param {number}                    p.sunIntensity  0..1, sun opacity/brightness
   */
  setSky({ topColor, bottomColor, sunDir, sunColor, sunIntensity }) {
    const look = this._look;

    // dome top
    if (topColor !== undefined) {
      this._scratchTop.set(topColor);
      this._applyLook(this._scratchTop, look);
      this._domeMat.uniforms.uTop.value.copy(this._scratchTop);
    }
    // dome bottom (horizon)
    if (bottomColor !== undefined) {
      this._scratchBottom.set(bottomColor);
      this._applyLook(this._scratchBottom, look);
      this._domeMat.uniforms.uBottom.value.copy(this._scratchBottom);
    }

    // sun position along sunDir
    if (sunDir !== undefined) {
      // normalize defensively; DayNightCycle may pass a non-unit vector
      const len = Math.hypot(sunDir.x, sunDir.y, sunDir.z) || 1;
      this._sun.position.set(
        (sunDir.x / len) * SUN_DISTANCE,
        (sunDir.y / len) * SUN_DISTANCE,
        (sunDir.z / len) * SUN_DISTANCE,
      );
    }

    // sun tint — overcast skies mute & gray the disc too
    if (sunColor !== undefined) {
      this._scratchSun.set(sunColor);
      this._applyLook(this._scratchSun, look);
      this._sunMat.color.copy(this._scratchSun);
    }

    // sun brightness/visibility from elevation-driven intensity
    if (sunIntensity !== undefined) {
      // overcast weather dims the disc on top of the day/night intensity
      const overcast = 1 - look.desat * 0.85;
      const a = THREE.MathUtils.clamp(sunIntensity * overcast, 0, 1);
      this._sunMat.opacity = a;
      this._sun.visible = a > 0.001;
    }
  }

  // Apply the active weather look to a color in place: desaturate toward its
  // own luminance, then multiply by the weather tint.
  _applyLook(color, look) {
    if (look.desat > 0) {
      const lum = color.r * 0.299 + color.g * 0.587 + color.b * 0.114;
      color.lerp(this._scratchGray(lum), look.desat);
    }
    color.multiply(this._weatherTint);
  }

  // tiny helper returning a reusable gray color (avoids per-call allocation)
  _scratchGray(lum) {
    if (!this._gray) this._gray = new THREE.Color();
    this._gray.setRGB(lum, lum, lum);
    return this._gray;
  }
}
