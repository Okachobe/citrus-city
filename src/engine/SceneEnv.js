// SceneEnv.js — the scene, near-isometric orthographic "diorama" camera, and
// the constrained OrbitControls that frame the lemonade stand. (CONTRACT §5)
//
// The look is a chunky tabletop diorama: an OrthographicCamera viewed from a
// fixed 3/4 angle so the stand never warps with perspective, plus subtle fog
// to soften the backdrop into the sky. Sky.js owns the actual sky colours, so
// scene.background stays null and only a gentle fog is added here.
//
// Imports only from the import-map (three + three/addons). No balance/sim
// constants are needed: every framing value below is part of the §5 contract.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// --- camera framing constants (per CONTRACT §5) --------------------------
const VIEW_SIZE = 14;                                  // ortho vertical world units
const CAMERA_POS = new THREE.Vector3(16, 14, 16);      // near-isometric vantage
const LOOK_AT = new THREE.Vector3(0, 1.5, 0);          // counter height, origin

// --- orbit constraints ---------------------------------------------------
const MIN_POLAR = 0.6;    // keep the camera above a low grazing angle
const MAX_POLAR = 1.25;   // never drop to a flat top-down / ground view
const MIN_ZOOM = 0.7;     // pulled back limit
const MAX_ZOOM = 2.2;     // zoomed-in limit

// createSceneEnv(renderer) -> { scene, camera, controls, onResize(w,h) }
// `renderer` supplies the DOM element OrbitControls listens to. The initial
// frustum is derived from the renderer's current drawing-buffer aspect so the
// first frame is framed correctly before any resize fires.
export function createSceneEnv(renderer) {
  const scene = new THREE.Scene();
  // Sky.js paints the background; leaving this null lets the sky show through.
  scene.background = null;
  // Subtle fog tints distant geometry toward a warm cream so the backdrop
  // melts into the sky rather than ending in a hard silhouette.
  scene.fog = new THREE.Fog(0xfff3c4, 60, 160);

  // Aspect from the renderer's current size (falls back to the window).
  const size = renderer.getSize(new THREE.Vector2());
  const aspect = (size.x > 0 && size.y > 0) ? size.x / size.y : 1;

  // OrthographicCamera diorama: a VIEW_SIZE-tall frustum, width scaled by
  // aspect so the scene keeps its proportions on any window shape.
  const camera = new THREE.OrthographicCamera(
    -VIEW_SIZE * aspect / 2,  // left
    VIEW_SIZE * aspect / 2,   // right
    VIEW_SIZE / 2,            // top
    -VIEW_SIZE / 2,           // bottom
    0.1,                      // near
    200                       // far
  );
  camera.position.copy(CAMERA_POS);
  camera.lookAt(LOOK_AT);

  // Constrained OrbitControls: rotate + dolly (zoom) only, with damping for a
  // smooth feel. Panning is disabled so the stand stays centred, and the polar
  // angle + zoom are clamped to preserve the diorama framing.
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(LOOK_AT);
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minPolarAngle = MIN_POLAR;
  controls.maxPolarAngle = MAX_POLAR;
  // For an OrthographicCamera, OrbitControls "dolly" maps to camera.zoom.
  controls.minZoom = MIN_ZOOM;
  controls.maxZoom = MAX_ZOOM;
  controls.update();

  // onResize(w,h) — recompute the ortho frustum for the new aspect ratio,
  // keeping VIEW_SIZE as the constant vertical extent. The renderer's own
  // setSize is handled by the caller (main.js §10.12); this only fixes the
  // camera so geometry stays undistorted. controls.update() keeps damping sane.
  function onResize(w, h) {
    const a = (w > 0 && h > 0) ? w / h : 1;
    camera.left = -VIEW_SIZE * a / 2;
    camera.right = VIEW_SIZE * a / 2;
    camera.top = VIEW_SIZE / 2;
    camera.bottom = -VIEW_SIZE / 2;
    camera.updateProjectionMatrix();
    controls.update();
  }

  return { scene, camera, controls, onResize };
}
