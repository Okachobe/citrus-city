// Renderer.js — the single WebGL renderer factory (CONTRACT §5).
// Configured for r152+ color/lighting idioms: linear-working / sRGB-output
// pipeline, physically-correct lights, ACES filmic tone mapping and soft
// shadows. Imports nothing but three — it owns no game state.

import * as THREE from 'three';

/**
 * Create and configure the game's WebGLRenderer.
 *
 * @param {HTMLCanvasElement} canvas - the #app-canvas element from index.html
 * @returns {THREE.WebGLRenderer} a renderer sized to the window and ready to draw
 */
export function createRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });

  // Output to the sRGB display space; we author/work in linear and let the
  // renderer encode on the way out (the modern r152+ default pipeline).
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  // Physically-correct light units (intensities in balance/Lights are tuned
  // for this). `useLegacyLights = false` is the r152+ behaviour.
  renderer.useLegacyLights = false;

  // Filmic tone mapping for a warm, sunny look that never blows out the
  // bright lemonade yellows; exposure ~1.0 keeps the diorama neutral.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;

  // Soft shadows for the directional "sun" cast by Lights/DayNightCycle.
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  // Cap the device pixel ratio at 2 — keeps high-DPI / retina screens crisp
  // without paying for absurd fill rates on 3x+ displays.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  // Fill the window; main.js re-applies this together with onResize() on the
  // browser resize event.
  renderer.setSize(window.innerWidth, window.innerHeight);

  return renderer;
}
