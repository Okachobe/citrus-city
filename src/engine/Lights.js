// Lights.js — the three-light rig for the diorama (CONTRACT §5).
// createLights(scene) builds a hemisphere fill, a shadow-casting "sun"
// directional light, and a small ambient floor, adds them to the scene, and
// returns the handles so DayNightCycle can animate color/intensity/position.
//
// Only depends on three. No balance constants apply here (this file is pure
// engine plumbing); the warm initial colors come from the §9 art palette and
// are merely sensible defaults — DayNightCycle overrides them every frame.

import * as THREE from 'three';

// --- §9 palette anchors used as starting tints (DayNightCycle re-lerps these).
const SKY_DAY_TOP = 0x4fa4e0;     // hemisphere sky color (cool blue overhead)
const GRASS = 0x8cc152;           // hemisphere ground bounce (warm grass green)
const SUN = 0xfff1b8;             // warm white-gold key light

/**
 * Build the scene's light rig.
 * @param {THREE.Scene} scene  the scene the lights are added to.
 * @returns {{ hemi: THREE.HemisphereLight, sun: THREE.DirectionalLight, ambient: THREE.AmbientLight }}
 */
export function createLights(scene) {
  // Hemisphere fill: sky tint from above, ground bounce from below. Soft,
  // cheap global illumination that keeps shadowed faces from going black.
  const hemi = new THREE.HemisphereLight(SKY_DAY_TOP, GRASS, 0.6);
  hemi.position.set(0, 50, 0);

  // The "sun": a shadow-casting directional key light. Position is just a
  // direction (directional lights are positionless in effect) — DayNightCycle
  // moves it along the day arc each frame.
  const sun = new THREE.DirectionalLight(SUN, 2.0);
  sun.position.set(16, 24, 12);
  sun.target.position.set(0, 1.5, 0);
  sun.castShadow = true;

  // Crisp shadow map sized for the small diorama footprint.
  sun.shadow.mapSize.set(2048, 2048);

  // Orthographic shadow camera tightly framing the stand + queue (±20 units).
  const cam = sun.shadow.camera;
  cam.left = -20;
  cam.right = 20;
  cam.top = 20;
  cam.bottom = -20;
  cam.near = 0.5;
  cam.far = 120;
  cam.updateProjectionMatrix();

  // Pull shadows slightly toward the caster to kill self-shadow acne.
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.02;

  // A tiny uniform ambient so nothing is ever truly pitch black.
  const ambient = new THREE.AmbientLight(0xffffff, 0.15);

  // Both the directional light and its target must live in the scene graph for
  // the target to drive the light's direction.
  scene.add(hemi, sun, sun.target, ambient);

  return { hemi, sun, ambient };
}
