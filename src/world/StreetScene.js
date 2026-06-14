// StreetScene.js — the "diorama" set the stand lives on: grass ground, a
// sidewalk strip, the road and curb, a single InstancedMesh of unit boxes for a
// ring of varied backdrop buildings, a handful of primitive street props (lamp
// posts, a bench, a tree, a trash can, plus per-location signature props), and
// 1-3 signature landmark Groups. Everything is built from the shared Palette
// (cached materials/geometries) and added to `scene`.
//
// PER-LOCATION RE-THEMING (REBUILD-ON-RELOCATE): the diorama is no longer built
// once in the constructor. `setLocation(key)` looks up LOCATION_THEMES[key] and
// (re)builds ground/pavement/buildings/props/landmarks from that presentation
// data so each venue reads as a fully distinct scene (skyline silhouette,
// colors, props, landmarks). The constructor just calls setLocation(initialKey)
// so there is ONE build path.
//
// HARD CONSTRAINTS (this module is WORLD/PRESENTATION ONLY):
//   • BUS-FREE: never import/use the EventBus. Driven only by main.js calling
//     setLocation(). READ-ONLY on sim state.
//   • POOLED: all geometry/material goes through palette.geo()/palette.mat()
//     (SHARED cache) with STABLE string keys — never per-frame, never a fresh
//     key per relocate. No per-frame allocation (there is no update()).
//   • The frozen LAYOUT geometry (servicePoint band, queue/road/sidewalk/walk Z
//     bands) is a shared contract Traffic.js/Customers.js read at module load.
//     NEVER change its values. Only colors/buildings/props/landmarks vary.
//   • The ONLY scene-owned GPU resource is the `this.buildings` InstancedMesh.
//     NEVER dispose a palette-cached geo/mat and NEVER call palette.dispose().
//     On relocate we dispose the InstancedMesh (it owns its instance buffers)
//     and scene.remove the group's other children, but we leave the shared
//     palette geo/mat caches intact (the next location reuses them).
//
// World convention (see CONTRACT §6): ground plane at y=0, the hero stand sits
// near the origin facing the camera; customers arrive from screen-right (+X) and
// queue toward the counter. The road therefore runs along the +X axis in front
// of the stand, with the sidewalk between the grass and the road, and the
// backdrop city set well back (−Z) so it never crowds the play area.

import * as THREE from 'three';
import { LOCATION_THEMES } from './locationThemes.js';

// Art palette (CONTRACT §9) — the SUBURBS-baseline fallback hexes. The active
// per-location palette comes from LOCATION_THEMES; these stay as sane defaults
// for any theme field that is ever missing, and seed the cache keys.
const C = {
  GRASS:    0x8CC152,
  SIDEWALK: 0xD9D2C0,
  ROAD:     0x4A4A4A,
  CURB:     0xBDB6A6,
  // backdrop building tints (cycled / jittered across instances)
  BUILDINGS: [0xE8C39E, 0xC9B7A0, 0xB0C4B1, 0xD6A0A0, 0xA9B7C9, 0xE2CFA6],
  // props
  POST_METAL: 0x4A4646,
  LAMP_GLOW:  0xFFF1B8,
  BENCH_WOOD: 0xB5651D,
  TRUNK:      0x7A5230,
  LEAVES:     0x5FA64A,
  TRASH:      0x3E7D52,
  ROAD_LINE:  0xFFD23F,
};

// Layout constants (world units). The road & sidewalk run along X; the city
// backdrop is parked behind the stand in −Z.
const GROUND_HALF   = 60;   // half-extent of the grass plane
const SIDEWALK_Z    = 6.0;  // near edge of the sidewalk (front of the lot)
const SIDEWALK_W    = 3.0;  // sidewalk depth (Z)
const CURB_W        = 0.35; // curb lip depth
const ROAD_W        = 9.0;  // road depth (Z)
const BACKDROP_Z    = -16;  // center line the backdrop buildings sit behind

// Stand-side sidewalk edge: where the lampposts / trashcan now sit (Issue #5),
// pulled 0.5u in from the near edge so the prop bases stay on the slab but clear
// the walking lane. Pedestrians use the rest of the sidewalk behind them.
const STANDSIDE_EDGE_Z = SIDEWALK_Z + 0.5;                 // 6.5
// Clear pedestrian lane: the strip of sidewalk BEHIND the relocated props, from
// just past the props to the curb edge. Its centerline is where ambient peds
// stroll (Customers/ambient layer reads LAYOUT.walkLaneZ).
const WALK_LANE_NEAR_Z = STANDSIDE_EDGE_Z + 0.4;           // 6.9  (clear of prop bases)
const WALK_LANE_FAR_Z  = SIDEWALK_Z + SIDEWALK_W;          // 9.0  (curb side)
const WALK_LANE_Z      = (WALK_LANE_NEAR_Z + WALK_LANE_FAR_Z) / 2; // 7.95

// Road geometry (derived once so Traffic and Customers share ONE source of
// truth instead of re-deriving from the slab math).
const ROAD_NEAR_Z   = SIDEWALK_Z + SIDEWALK_W + CURB_W;    // 9.35  (curb-side edge)
const ROAD_CENTER_Z = ROAD_NEAR_Z + ROAD_W / 2;            // 13.85 (dashed centerline)
const ROAD_FAR_Z    = ROAD_NEAR_Z + ROAD_W;                // 18.35

// Camera-visible road extent along X (the orthographic diorama frames roughly
// ±14 at the widest zoom). Vehicles spawn/despawn OUTSIDE this at ±OFFSCREEN_X
// so they slide on/off without popping. Exposed for Traffic.js.
const ROAD_VISIBLE_HALF_X = 14;
const OFFSCREEN_X         = 26;

/**
 * Shared world layout (single source of truth). Customers.js (ambient peds /
 * sidewalk approach) and Traffic.js (vehicles) import THIS instead of
 * hard-coding sidewalk/road coordinates, so a layout tweak here re-derives
 * everywhere. All values are WORLD units on the y=0 ground plane.
 */
export const LAYOUT = Object.freeze({
  // sidewalk band (z)
  sidewalkNearZ: SIDEWALK_Z,                 // 6.0  — edge nearest the stand
  sidewalkFarZ:  SIDEWALK_Z + SIDEWALK_W,    // 9.0  — curb-side edge
  sidewalkMidZ:  SIDEWALK_Z + SIDEWALK_W / 2,// 7.5  — geometric mid (old prop line)
  // where the props (lamps/trash) now sit — stand-side edge
  standSideEdgeZ: STANDSIDE_EDGE_Z,          // 6.5
  // CLEAR pedestrian walking lane (behind the props, toward the curb)
  walkLaneNearZ: WALK_LANE_NEAR_Z,           // 6.9
  walkLaneFarZ:  WALK_LANE_FAR_Z,            // 9.0
  walkLaneZ:     WALK_LANE_Z,                // 7.95 — lane centerline for ambient peds
  // road
  roadNearZ:   ROAD_NEAR_Z,                  // 9.35
  roadCenterZ: ROAD_CENTER_Z,                // 13.85 — dashed centerline
  roadFarZ:    ROAD_FAR_Z,                   // 18.35
  // two driving lanes split by the centerline (Traffic.js):
  //   near/foreground lane travels −X (front faces −X), far lane travels +X
  roadNearLaneZ: ROAD_NEAR_Z + ROAD_W * 0.25,   // 11.6
  roadFarLaneZ:  ROAD_NEAR_Z + ROAD_W * 0.75,   // 16.1
  // X extents
  roadSpanX:        [-ROAD_VISIBLE_HALF_X, ROAD_VISIBLE_HALF_X], // visible road run
  offscreenX:       OFFSCREEN_X,             // spawn/despawn vehicles beyond ±this
});

// Small deterministic PRNG (mulberry32) so the generated city is stable between
// reloads and never flickers. This is world/visual code, not sim, but we keep it
// seeded anyway for reproducibility. Each location gets its own seed so the
// skylines differ but stay stable across relocates back to the same key.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Per-location deterministic seeds for the skyline RNG (stable silhouettes).
const SKYLINE_SEED = {
  suburbs:   0x1EE7C0DE,
  downtown:  0xD0427012,
  oldsquare: 0x501DEC0F,
  stadium:   0x57AD17CC,
};

export class StreetScene {
  /**
   * @param {THREE.Scene} scene    scene to add the set to
   * @param {object} palette       Palette instance: mat(color, props={}), geo(key, factory)
   * @param {string} [initialKey]  starting location key (default 'suburbs')
   */
  constructor(scene, palette, initialKey = 'suburbs') {
    this.scene = scene;
    this.palette = palette;

    // The group holds EVERY non-instanced piece (ground, slabs, dashes, props,
    // landmarks). On relocate we tear it down and rebuild. The buildings
    // InstancedMesh is tracked separately as the only scene-owned GPU resource.
    this.group = new THREE.Group();
    this.group.name = 'StreetScene';
    scene.add(this.group);

    this.buildings = null;     // the ONE scene-owned GPU resource (InstancedMesh)
    this._currentKey = null;   // for idempotent setLocation()

    // ONE build path: the constructor just selects the starting location.
    this.setLocation(initialKey);
  }

  // =======================================================================
  // PUBLIC API — REBUILD-ON-RELOCATE
  // =======================================================================
  /**
   * Re-theme the whole diorama for a sim location.
   * @param {string} key  one of suburbs|downtown|oldsquare|stadium. Unknown keys
   *                       fall back to the suburbs theme.
   */
  setLocation(key) {
    const theme = LOCATION_THEMES[key] || LOCATION_THEMES.suburbs;
    // Resolve to the canonical key the fallback actually used, so an unknown
    // key is idempotent against the suburbs build (and re-skins consistently).
    const resolvedKey = LOCATION_THEMES[key] ? key : 'suburbs';

    if (resolvedKey === this._currentKey) return; // idempotent — already built
    this._currentKey = resolvedKey;

    this._teardown();
    this._buildGround(theme);
    this._buildPavement(theme);
    this._buildBuildings(theme, resolvedKey);
    this._buildProps(theme);
    this._buildLandmarks(theme);
  }

  // ---- teardown ---------------------------------------------------------
  // Drop everything the previous theme built WITHOUT touching the shared
  // Palette caches. The only GPU resource we own is the buildings InstancedMesh
  // (it owns its instanceMatrix / instanceColor buffers), so it is the only
  // thing we dispose(). Group children reference palette-cached geo/mat that the
  // next location will reuse, so we just detach them and drop refs — never
  // dispose those geos/mats, never call palette.dispose().
  _teardown() {
    if (this.buildings) {
      this.scene.remove(this.buildings);
      this.buildings.dispose();      // disposes ONLY the InstancedMesh's own buffers
      this.buildings = null;
    }
    // Remove + drop every child mesh/group of the scenery group. We do NOT
    // dispose their geometry/material (palette-owned + shared).
    for (let i = this.group.children.length - 1; i >= 0; i--) {
      this.group.remove(this.group.children[i]);
    }
  }

  // ---- ground -----------------------------------------------------------
  // A large ground plane receives shadows from the stand, customers and props.
  // Color comes from theme.ground (per-location grass/turf/plaza tint).
  _buildGround(theme) {
    const p = this.palette;
    const geo = p.geo('street.ground', () => new THREE.PlaneGeometry(GROUND_HALF * 2, GROUND_HALF * 2));
    const mat = p.mat(theme.ground?.color ?? C.GRASS, { roughness: 0.95, metalness: 0.0 });
    const grass = new THREE.Mesh(geo, mat);
    grass.rotation.x = -Math.PI / 2;
    grass.position.y = 0;
    grass.receiveShadow = true;
    this.group.add(grass);
  }

  // ---- sidewalk / curb / road ------------------------------------------
  // Three thin slabs stacked in +Z in front of the lot: sidewalk, curb lip,
  // then the road. Each is a flat box raised a hair so it z-fights nothing.
  // GEOMETRY is frozen LAYOUT; only the slab/line COLORS come from the theme.
  _buildPavement(theme) {
    const p = this.palette;
    const wide = GROUND_HALF * 2; // run the full width along X

    const sidewalkColor = theme.sidewalk?.color ?? C.SIDEWALK;
    const roadColor     = theme.road?.color     ?? C.ROAD;
    const curbColor     = theme.road?.curbColor ?? C.CURB;
    const lineColor     = theme.road?.lineColor ?? C.ROAD_LINE;

    // sidewalk
    const sidewalkCenter = SIDEWALK_Z + SIDEWALK_W / 2;
    this._slab('street.sidewalk', wide, SIDEWALK_W, 0.06, sidewalkColor,
      0, sidewalkCenter, { roughness: 0.9 });

    // curb (a slightly taller lip between sidewalk and road)
    const curbZ = SIDEWALK_Z + SIDEWALK_W + CURB_W / 2;
    this._slab('street.curb', wide, CURB_W, 0.14, curbColor,
      0, curbZ, { roughness: 0.85 });

    // road
    const roadZ = SIDEWALK_Z + SIDEWALK_W + CURB_W + ROAD_W / 2;
    this._slab('street.road', wide, ROAD_W, 0.04, roadColor,
      0, roadZ, { roughness: 0.8 });

    // dashed center line on the road (a row of short boxes)
    const lineGeo = p.geo('street.roadline', () => new THREE.BoxGeometry(1.6, 0.02, 0.18));
    const lineMat = p.mat(lineColor, { roughness: 0.7 });
    const dashCount = 18;
    const span = wide * 0.9;
    for (let i = 0; i < dashCount; i++) {
      const dash = new THREE.Mesh(lineGeo, lineMat);
      dash.position.set(-span / 2 + (i / (dashCount - 1)) * span, 0.07, roadZ);
      dash.receiveShadow = true;
      this.group.add(dash);
    }
  }

  // helper: a flat ground slab (box) centered on (x, z) with given top height.
  _slab(geoKey, sizeX, sizeZ, height, color, x, z, matProps = {}) {
    const p = this.palette;
    const geo = p.geo(geoKey, () => new THREE.BoxGeometry(sizeX, height, sizeZ));
    const mat = p.mat(color, { roughness: 0.9, metalness: 0.0, ...matProps });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, height / 2, z);
    mesh.receiveShadow = true;
    this.group.add(mesh);
    return mesh;
  }

  // ---- backdrop buildings (ONE InstancedMesh of a unit box) -------------
  // A single InstancedMesh of a 1×1×1 box, transformed per-instance via
  // setMatrixAt (scale = footprint × height, translate to a back row) and tinted
  // per-instance via setColorAt. instanceColor.needsUpdate is set after filling
  // so the per-instance colors actually upload. Per-location count/spanX/
  // height/width/depth/palette make each skyline silhouette truly distinct.
  _buildBuildings(theme, key) {
    const p = this.palette;
    const b = theme.buildings || {};
    const rng = mulberry32(SKYLINE_SEED[key] ?? 0x1EE7C0DE);

    const count   = b.count ?? 14;
    const palette = (b.palette && b.palette.length) ? b.palette : C.BUILDINGS;
    const hMin = b.height?.min ?? 6,  hMax = b.height?.max ?? 20;
    const wMin = b.width?.min  ?? 4,  wMax = b.width?.max  ?? 8;
    const dMin = b.depth?.min  ?? 4,  dMax = b.depth?.max  ?? 7.5;
    const spanX = b.spanX ?? 64;

    const unit = p.geo('street.buildingUnit', () => new THREE.BoxGeometry(1, 1, 1));
    // base material is white-ish so per-instance instanceColor multiplies cleanly.
    const mat = p.mat(0xFFFFFF, { roughness: 0.85, metalness: 0.0 });

    const mesh = new THREE.InstancedMesh(unit, mat, count);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : 0.5;
      const x = -spanX / 2 + t * spanX + (rng() - 0.5) * 2.4;

      // per-instance footprint & height from the theme bands.
      const w = wMin + rng() * (wMax - wMin);
      const d = dMin + rng() * (dMax - dMin);
      const h = hMin + rng() * (hMax - hMin);

      // push taller buildings slightly further back so the row stays readable;
      // add a small per-building Z jitter for a hand-placed look.
      const z = BACKDROP_Z - (h - hMin) * 0.25 - rng() * 4;

      dummy.position.set(x, h / 2, z);
      dummy.rotation.y = (rng() - 0.5) * 0.25; // slight turn off-axis
      dummy.scale.set(w, h, d);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);

      // tint from the location palette, with brightness jitter so repeats of
      // the same base color still differ.
      const base = palette[i % palette.length];
      color.setHex(base);
      const shade = 0.86 + rng() * 0.22; // 0.86..1.08
      color.multiplyScalar(shade);
      mesh.setColorAt(i, color);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

    mesh.name = 'BackdropBuildings';
    this.scene.add(mesh);
    this.buildings = mesh;
  }

  // ---- street props -----------------------------------------------------
  // Base ids map to the original builders; extra ids are per-location signature
  // props. All from cached primitive geometry, placed to frame the lot without
  // blocking the customer queue (which runs along +X near the counter).
  _buildProps(theme) {
    const loadout = theme.props?.loadout || ['lamp', 'bench', 'tree', 'trash'];
    const edgeZ = STANDSIDE_EDGE_Z;

    // Dispatch each loadout id to its builder. Base ids reuse the original
    // placements; signature ids place themselves clear of LAYOUT lanes.
    for (const id of loadout) {
      switch (id) {
        // ---- base props (original placements) -------------------------
        case 'lamp':
          this._lampPost(-9, edgeZ);
          this._lampPost(9, edgeZ);
          break;
        case 'bench':
          this._bench(-7.5, 2.0);
          break;
        case 'tree':
          this._tree(-12, -3.5);
          break;
        case 'trash':
          this._trashCan(6.5, edgeZ);
          break;
        // ---- suburbs signature props ----------------------------------
        case 'picketFence':
          this._picketFence();
          break;
        case 'mailbox':
          this._mailboxProp(-4.5, edgeZ);
          break;
        case 'sprinkler':
          this._sprinklerProp(-15, 1.5);
          break;
        // ---- downtown signature props ---------------------------------
        case 'newsstand':
          this._newsstand(-5, edgeZ);
          break;
        case 'crosswalk':
          this._crosswalk();
          break;
        case 'hydrant':
          this._hydrant(4, edgeZ);
          break;
        // ---- oldsquare signature props --------------------------------
        case 'marketStall':
          this._marketStall(-13, 1.0);
          break;
        case 'cafeUmbrella':
          this._cafeUmbrella(-16, 3.0);
          break;
        case 'stringLights':
          this._stringLights();
          break;
        // ---- stadium signature props ----------------------------------
        case 'banner':
          this._banner();
          break;
        case 'tailgateGrill':
          this._tailgateGrill(-14, 1.5);
          break;
        case 'floodlight':
          this._floodlightProp(13, edgeZ);
          break;
        case 'jumbotron':
          this._jumbotron(-18, -6);
          break;
        default:
          // Unknown prop id — ignore (forward-compatible).
          break;
      }
    }
  }

  // ---- landmarks --------------------------------------------------------
  // 1-3 signature landmark Groups per location, each placed clear of the LAYOUT
  // lanes (queue runs +X near the counter; the road/sidewalk Z bands are fixed).
  // All pooled meshes/Groups from the Palette — NOT the InstancedMesh.
  _buildLandmarks(theme) {
    const ids = theme.landmarks || [];
    for (const id of ids) {
      const fn = this[`_lm_${id}`];
      if (typeof fn === 'function') fn.call(this);
    }
  }

  // =======================================================================
  // BASE PROP BUILDERS (unchanged geometry/placement)
  // =======================================================================
  _lampPost(x, z) {
    const p = this.palette;
    const metal = p.mat(C.POST_METAL, { roughness: 0.5, metalness: 0.6 });

    const baseGeo = p.geo('prop.lamp.base', () => new THREE.CylinderGeometry(0.22, 0.28, 0.3, 12));
    const poleGeo = p.geo('prop.lamp.pole', () => new THREE.CylinderGeometry(0.08, 0.1, 4.0, 10));
    const armGeo  = p.geo('prop.lamp.arm', () => new THREE.BoxGeometry(0.7, 0.12, 0.12));
    const headGeo = p.geo('prop.lamp.head', () => new THREE.SphereGeometry(0.28, 12, 10));

    const group = new THREE.Group();

    const base = new THREE.Mesh(baseGeo, metal);
    base.position.y = 0.15; base.castShadow = true; base.receiveShadow = true;
    group.add(base);

    const pole = new THREE.Mesh(poleGeo, metal);
    pole.position.y = 0.3 + 2.0; pole.castShadow = true;
    group.add(pole);

    const arm = new THREE.Mesh(armGeo, metal);
    arm.position.set(0.3, 4.2, 0); arm.castShadow = true;
    group.add(arm);

    // emissive glass head — no real light (lighting is owned by Lights/DayNight),
    // just a warm-glowing sphere so dusk reads nicely.
    const headMat = p.mat(C.LAMP_GLOW, { roughness: 0.4, emissive: C.LAMP_GLOW, emissiveIntensity: 0.6 });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.set(0.6, 4.1, 0);
    group.add(head);

    group.position.set(x, 0, z);
    this.group.add(group);
  }

  _bench(x, z) {
    const p = this.palette;
    const wood = p.mat(C.BENCH_WOOD, { roughness: 0.85 });
    const metal = p.mat(C.POST_METAL, { roughness: 0.5, metalness: 0.6 });

    const seatGeo = p.geo('prop.bench.seat', () => new THREE.BoxGeometry(2.2, 0.12, 0.7));
    const backGeo = p.geo('prop.bench.back', () => new THREE.BoxGeometry(2.2, 0.6, 0.12));
    const legGeo  = p.geo('prop.bench.leg', () => new THREE.BoxGeometry(0.14, 0.5, 0.6));

    const group = new THREE.Group();

    const seat = new THREE.Mesh(seatGeo, wood);
    seat.position.y = 0.55; seat.castShadow = true; seat.receiveShadow = true;
    group.add(seat);

    const back = new THREE.Mesh(backGeo, wood);
    back.position.set(0, 0.85, -0.29); back.castShadow = true;
    group.add(back);

    for (const lx of [-0.95, 0.95]) {
      const leg = new THREE.Mesh(legGeo, metal);
      leg.position.set(lx, 0.27, 0); leg.castShadow = true;
      group.add(leg);
    }

    group.position.set(x, 0, z);
    // Issue #2: seat opens toward the street. The backrest is authored at local
    // z=-0.29; with rotation.y=0 it sits on the −Z (stand) side and the seat
    // opening faces +Z (the road), so a sitter looks AT the street.
    group.rotation.y = 0;
    this.group.add(group);
  }

  _tree(x, z) {
    const p = this.palette;
    const trunkGeo = p.geo('prop.tree.trunk', () => new THREE.CylinderGeometry(0.28, 0.38, 2.4, 9));
    const trunkMat = p.mat(C.TRUNK, { roughness: 0.95 });
    const leafGeo  = p.geo('prop.tree.leaf', () => new THREE.IcosahedronGeometry(1.5, 0));
    const leafMat  = p.mat(C.LEAVES, { roughness: 0.9, flatShading: true });

    const group = new THREE.Group();

    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    trunk.position.y = 1.2; trunk.castShadow = true; trunk.receiveShadow = true;
    group.add(trunk);

    // a couple of overlapping low-poly blobs make a chunky canopy.
    const blobs = [
      { p: [0, 3.0, 0], s: 1.0 },
      { p: [0.9, 2.6, 0.3], s: 0.75 },
      { p: [-0.8, 2.7, -0.4], s: 0.8 },
      { p: [0.2, 3.7, -0.2], s: 0.7 },
    ];
    for (const blob of blobs) {
      const leaf = new THREE.Mesh(leafGeo, leafMat);
      leaf.position.set(blob.p[0], blob.p[1], blob.p[2]);
      leaf.scale.setScalar(blob.s);
      leaf.castShadow = true;
      group.add(leaf);
    }

    group.position.set(x, 0, z);
    this.group.add(group);
  }

  _trashCan(x, z) {
    const p = this.palette;
    const bodyGeo = p.geo('prop.trash.body', () => new THREE.CylinderGeometry(0.42, 0.36, 1.0, 14));
    const lidGeo  = p.geo('prop.trash.lid', () => new THREE.CylinderGeometry(0.46, 0.46, 0.14, 14));
    const mat = p.mat(C.TRASH, { roughness: 0.6, metalness: 0.2 });

    const group = new THREE.Group();

    const body = new THREE.Mesh(bodyGeo, mat);
    body.position.y = 0.5; body.castShadow = true; body.receiveShadow = true;
    group.add(body);

    const lid = new THREE.Mesh(lidGeo, mat);
    lid.position.y = 1.05; lid.castShadow = true;
    group.add(lid);

    group.position.set(x, 0, z);
    this.group.add(group);
  }

  // =======================================================================
  // SIGNATURE PROP BUILDERS (per-location, pooled, Palette-cached)
  // =======================================================================

  // --- suburbs ---
  // A run of little white picket fence posts + a top rail along the grass front,
  // back-left of the lot (clear of the queue). Cosmetic.
  _picketFence() {
    const p = this.palette;
    const postGeo = p.geo('prop.fence.post', () => new THREE.BoxGeometry(0.16, 1.0, 0.1));
    const capGeo  = p.geo('prop.fence.cap', () => new THREE.ConeGeometry(0.13, 0.22, 4));
    const railGeo = p.geo('prop.fence.rail', () => new THREE.BoxGeometry(3.6, 0.1, 0.08));
    const mat = p.mat(0xFBF6EC, { roughness: 0.85 });

    const group = new THREE.Group();
    const start = -23, span = 12, n = 9;
    for (let i = 0; i < n; i++) {
      const x = start + (i / (n - 1)) * span;
      const post = new THREE.Mesh(postGeo, mat);
      post.position.set(x, 0.5, 0); post.castShadow = true; post.receiveShadow = true;
      group.add(post);
      const cap = new THREE.Mesh(capGeo, mat);
      cap.position.set(x, 1.05, 0); cap.rotation.y = Math.PI / 4; cap.castShadow = true;
      group.add(cap);
    }
    // two horizontal rails tying the posts together.
    for (const ry of [0.35, 0.75]) {
      const rail = new THREE.Mesh(railGeo, mat);
      rail.position.set(start + span / 2, ry, 0); rail.castShadow = true;
      group.add(rail);
    }
    group.position.set(0, 0, 0.5);
    this.group.add(group);
  }

  // A friendly curbside mailbox PROP (the giantMailbox landmark is the big one).
  _mailboxProp(x, z) {
    const p = this.palette;
    const postGeo = p.geo('prop.mailbox.post', () => new THREE.BoxGeometry(0.12, 1.0, 0.12));
    const boxGeo  = p.geo('prop.mailbox.box', () => new THREE.BoxGeometry(0.34, 0.32, 0.5));
    const flagGeo = p.geo('prop.mailbox.flag', () => new THREE.BoxGeometry(0.04, 0.22, 0.16));
    const post = p.mat(0x7A5230, { roughness: 0.9 });
    const body = p.mat(0xCFC8B6, { roughness: 0.6, metalness: 0.2 });
    const flag = p.mat(0xC0392B, { roughness: 0.6 });

    const group = new THREE.Group();
    const pm = new THREE.Mesh(postGeo, post); pm.position.y = 0.5; pm.castShadow = true; group.add(pm);
    const bm = new THREE.Mesh(boxGeo, body); bm.position.set(0, 1.1, 0); bm.castShadow = true; group.add(bm);
    const fm = new THREE.Mesh(flagGeo, flag); fm.position.set(0.2, 1.18, 0); fm.castShadow = true; group.add(fm);
    group.position.set(x, 0, z);
    this.group.add(group);
  }

  // A tiny lawn sprinkler PROP on the grass (the rainbow arc is the landmark).
  _sprinklerProp(x, z) {
    const p = this.palette;
    const baseGeo = p.geo('prop.sprinkler.base', () => new THREE.CylinderGeometry(0.1, 0.14, 0.18, 10));
    const armGeo  = p.geo('prop.sprinkler.arm', () => new THREE.BoxGeometry(0.5, 0.04, 0.04));
    const mat = p.mat(0x3E7D52, { roughness: 0.5, metalness: 0.3 });

    const group = new THREE.Group();
    const base = new THREE.Mesh(baseGeo, mat); base.position.y = 0.09; base.castShadow = true; group.add(base);
    const arm = new THREE.Mesh(armGeo, mat); arm.position.y = 0.2; arm.castShadow = true; group.add(arm);
    group.position.set(x, 0, z);
    this.group.add(group);
  }

  // --- downtown ---
  // A little corner news-stand: a kiosk box with a slanted awning roof.
  _newsstand(x, z) {
    const p = this.palette;
    const boxGeo   = p.geo('prop.news.box', () => new THREE.BoxGeometry(1.4, 1.6, 0.9));
    const roofGeo  = p.geo('prop.news.roof', () => new THREE.BoxGeometry(1.7, 0.1, 1.1));
    const stripGeo = p.geo('prop.news.strip', () => new THREE.BoxGeometry(1.42, 0.4, 0.04));
    const box  = p.mat(0x2C3E50, { roughness: 0.7 });
    const roof = p.mat(0xC0392B, { roughness: 0.6 });
    const strip = p.mat(0xECECEC, { roughness: 0.7 });

    const group = new THREE.Group();
    const bm = new THREE.Mesh(boxGeo, box); bm.position.y = 0.8; bm.castShadow = true; bm.receiveShadow = true; group.add(bm);
    const rm = new THREE.Mesh(roofGeo, roof); rm.position.set(0, 1.66, 0.05); rm.rotation.x = -0.12; rm.castShadow = true; group.add(rm);
    const sm = new THREE.Mesh(stripGeo, strip); sm.position.set(0, 1.0, 0.47); group.add(sm);
    group.position.set(x, 0, z);
    group.rotation.y = -0.2;
    this.group.add(group);
  }

  // Painted crosswalk stripes on the road slab (flat, receive-only, no shadow).
  // Stays on the road Z band but is purely cosmetic paint (does not touch LAYOUT).
  _crosswalk() {
    const p = this.palette;
    const stripeGeo = p.geo('prop.crosswalk.stripe', () => new THREE.BoxGeometry(0.5, 0.02, ROAD_W * 0.92));
    const mat = p.mat(0xECECEC, { roughness: 0.8 });
    const group = new THREE.Group();
    const cx = -2; // off to one side of the play area
    for (let i = 0; i < 6; i++) {
      const s = new THREE.Mesh(stripeGeo, mat);
      s.position.set(cx + i * 0.85, 0.075, ROAD_CENTER_Z);
      s.receiveShadow = true;
      group.add(s);
    }
    this.group.add(group);
  }

  // A classic fire hydrant on the sidewalk edge.
  _hydrant(x, z) {
    const p = this.palette;
    const bodyGeo = p.geo('prop.hydrant.body', () => new THREE.CylinderGeometry(0.18, 0.22, 0.6, 10));
    const capGeo  = p.geo('prop.hydrant.cap', () => new THREE.SphereGeometry(0.2, 10, 8));
    const sideGeo = p.geo('prop.hydrant.side', () => new THREE.CylinderGeometry(0.07, 0.07, 0.22, 8));
    const mat = p.mat(0xC0392B, { roughness: 0.5, metalness: 0.3 });

    const group = new THREE.Group();
    const body = new THREE.Mesh(bodyGeo, mat); body.position.y = 0.3; body.castShadow = true; group.add(body);
    const cap = new THREE.Mesh(capGeo, mat); cap.position.y = 0.62; cap.scale.y = 0.7; cap.castShadow = true; group.add(cap);
    for (const a of [-1, 1]) {
      const side = new THREE.Mesh(sideGeo, mat);
      side.rotation.z = Math.PI / 2; side.position.set(a * 0.2, 0.32, 0); side.castShadow = true;
      group.add(side);
    }
    group.position.set(x, 0, z);
    this.group.add(group);
  }

  // --- oldsquare ---
  // A striped market stall: a counter box under a peaked striped canopy on poles.
  _marketStall(x, z) {
    const p = this.palette;
    const counterGeo = p.geo('prop.stall.counter', () => new THREE.BoxGeometry(2.4, 0.9, 1.0));
    const poleGeo    = p.geo('prop.stall.pole', () => new THREE.CylinderGeometry(0.05, 0.05, 1.8, 8));
    const canopyGeo  = p.geo('prop.stall.canopy', () => new THREE.BoxGeometry(2.8, 0.12, 1.4));
    const counter = p.mat(0x9C6B3F, { roughness: 0.85 });
    const pole = p.mat(0x6B5236, { roughness: 0.8 });
    const canopyA = p.mat(0xC0392B, { roughness: 0.7 });
    const canopyB = p.mat(0xFBF6EC, { roughness: 0.7 });

    const group = new THREE.Group();
    const cm = new THREE.Mesh(counterGeo, counter); cm.position.y = 0.45; cm.castShadow = true; cm.receiveShadow = true; group.add(cm);
    for (const px of [-1.2, 1.2]) {
      for (const pz of [-0.6, 0.6]) {
        const pm = new THREE.Mesh(poleGeo, pole); pm.position.set(px, 0.9, pz); pm.castShadow = true; group.add(pm);
      }
    }
    // alternating stripe panels for the canopy.
    for (let i = 0; i < 4; i++) {
      const panel = new THREE.Mesh(canopyGeo, i % 2 ? canopyA : canopyB);
      panel.scale.x = 0.25;
      panel.position.set(-1.05 + i * 0.7, 1.85, 0);
      panel.rotation.x = 0; panel.castShadow = true;
      group.add(panel);
    }
    group.position.set(x, 0, z);
    this.group.add(group);
  }

  // A round cafe table with a tilted parasol umbrella.
  _cafeUmbrella(x, z) {
    const p = this.palette;
    const tableGeo = p.geo('prop.cafe.table', () => new THREE.CylinderGeometry(0.5, 0.5, 0.08, 16));
    const stemGeo  = p.geo('prop.cafe.stem', () => new THREE.CylinderGeometry(0.04, 0.04, 1.4, 8));
    const poleGeo  = p.geo('prop.cafe.pole', () => new THREE.CylinderGeometry(0.05, 0.05, 2.2, 8));
    const canopyGeo = p.geo('prop.cafe.canopy', () => new THREE.ConeGeometry(1.3, 0.5, 12));
    const table = p.mat(0xE2CFA6, { roughness: 0.8 });
    const metal = p.mat(0x6B5236, { roughness: 0.7, metalness: 0.2 });
    const canopy = p.mat(0x81B29A, { roughness: 0.7 });

    const group = new THREE.Group();
    const stem = new THREE.Mesh(stemGeo, metal); stem.position.y = 0.7; stem.castShadow = true; group.add(stem);
    const tbl = new THREE.Mesh(tableGeo, table); tbl.position.y = 1.4; tbl.castShadow = true; tbl.receiveShadow = true; group.add(tbl);
    const pole = new THREE.Mesh(poleGeo, metal); pole.position.y = 1.5; pole.castShadow = true; group.add(pole);
    const can = new THREE.Mesh(canopyGeo, canopy); can.position.set(0, 2.5, 0); can.castShadow = true; group.add(can);
    group.position.set(x, 0, z);
    this.group.add(group);
  }

  // A festoon of string lights strung between two slim posts over the plaza side.
  _stringLights() {
    const p = this.palette;
    const postGeo = p.geo('prop.string.post', () => new THREE.CylinderGeometry(0.06, 0.06, 3.2, 8));
    const bulbGeo = p.geo('prop.string.bulb', () => new THREE.SphereGeometry(0.09, 8, 6));
    const post = p.mat(0x4A4646, { roughness: 0.6, metalness: 0.5 });
    const bulb = p.mat(0xFFF1B8, { roughness: 0.4, emissive: 0xFFF1B8, emissiveIntensity: 0.7 });

    const group = new THREE.Group();
    const x0 = -22, x1 = -10, y = 3.0;
    for (const px of [x0, x1]) {
      const pm = new THREE.Mesh(postGeo, post); pm.position.set(px, 1.6, 0); pm.castShadow = true; group.add(pm);
    }
    // bulbs sag along a shallow catenary between the posts.
    const n = 10;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const bx = x0 + t * (x1 - x0);
      const sag = Math.sin(t * Math.PI) * 0.6;
      const bm = new THREE.Mesh(bulbGeo, bulb);
      bm.position.set(bx, y - sag, 0);
      group.add(bm);
    }
    group.position.set(0, 0, 0);
    this.group.add(group);
  }

  // --- stadium ---
  // A pair of tall team banners on poles flanking the back of the lot.
  _banner() {
    const p = this.palette;
    const poleGeo  = p.geo('prop.banner.pole', () => new THREE.CylinderGeometry(0.06, 0.06, 4.5, 8));
    const clothGeo = p.geo('prop.banner.cloth', () => new THREE.BoxGeometry(0.06, 2.2, 1.0));
    const pole = p.mat(0x4A4646, { roughness: 0.6, metalness: 0.5 });
    const clothA = p.mat(0x1F4FB0, { roughness: 0.7 });
    const clothB = p.mat(0xC8392E, { roughness: 0.7 });

    const group = new THREE.Group();
    const spots = [{ x: -20, m: clothA }, { x: -16, m: clothB }];
    for (const s of spots) {
      const pm = new THREE.Mesh(poleGeo, pole); pm.position.set(s.x, 2.25, -1.5); pm.castShadow = true; group.add(pm);
      const cm = new THREE.Mesh(clothGeo, s.m); cm.position.set(s.x + 0.5, 3.2, -1.5); cm.castShadow = true; group.add(cm);
    }
    this.group.add(group);
  }

  // A tailgate grill: a barrel-ish body on legs with a little emissive coal glow.
  _tailgateGrill(x, z) {
    const p = this.palette;
    const bodyGeo = p.geo('prop.grill.body', () => new THREE.CylinderGeometry(0.45, 0.45, 0.9, 14));
    const lidGeo  = p.geo('prop.grill.lid', () => new THREE.SphereGeometry(0.46, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2));
    const legGeo  = p.geo('prop.grill.leg', () => new THREE.BoxGeometry(0.06, 0.7, 0.06));
    const coalGeo = p.geo('prop.grill.coal', () => new THREE.CylinderGeometry(0.34, 0.34, 0.06, 12));
    const black = p.mat(0x2B2B2B, { roughness: 0.6, metalness: 0.4 });
    const coal = p.mat(0xE2711D, { roughness: 0.5, emissive: 0xC8412E, emissiveIntensity: 0.6 });

    const group = new THREE.Group();
    const body = new THREE.Mesh(bodyGeo, black);
    body.rotation.z = Math.PI / 2; body.position.y = 0.9; body.castShadow = true; group.add(body);
    const lid = new THREE.Mesh(lidGeo, black); lid.position.y = 1.06; lid.castShadow = true; group.add(lid);
    const cl = new THREE.Mesh(coalGeo, coal); cl.position.y = 0.94; group.add(cl);
    for (const lx of [-0.3, 0.3]) {
      const leg = new THREE.Mesh(legGeo, black); leg.position.set(lx, 0.45, 0); leg.castShadow = true; group.add(leg);
    }
    group.position.set(x, 0, z);
    this.group.add(group);
  }

  // A single ground-level floodlight PROP near the lot (the big pylons are a
  // landmark). A short mast topped by a small emissive lamp panel.
  _floodlightProp(x, z) {
    const p = this.palette;
    const mastGeo = p.geo('prop.flood.mast', () => new THREE.CylinderGeometry(0.07, 0.09, 3.4, 8));
    const panelGeo = p.geo('prop.flood.panel', () => new THREE.BoxGeometry(0.7, 0.4, 0.12));
    const mast = p.mat(0x6B6E72, { roughness: 0.6, metalness: 0.5 });
    const lamp = p.mat(0xFFF7DC, { roughness: 0.3, emissive: 0xFFF7DC, emissiveIntensity: 0.9 });

    const group = new THREE.Group();
    const mm = new THREE.Mesh(mastGeo, mast); mm.position.y = 1.7; mm.castShadow = true; group.add(mm);
    const pm = new THREE.Mesh(panelGeo, lamp); pm.position.set(0, 3.4, 0.1); pm.rotation.x = 0.3; group.add(pm);
    group.position.set(x, 0, z);
    this.group.add(group);
  }

  // A small jumbotron screen on a frame, set back on the grass (-Z). Emissive
  // screen, no shadow (backdrop piece).
  _jumbotron(x, z) {
    const p = this.palette;
    const frameGeo  = p.geo('prop.jumbo.frame', () => new THREE.BoxGeometry(4.4, 2.6, 0.4));
    const screenGeo = p.geo('prop.jumbo.screen', () => new THREE.BoxGeometry(4.0, 2.2, 0.06));
    const legGeo    = p.geo('prop.jumbo.leg', () => new THREE.BoxGeometry(0.3, 3.0, 0.3));
    const frame = p.mat(0x222629, { roughness: 0.7 });
    const screen = p.mat(0x3FA7E0, { roughness: 0.3, emissive: 0x2E6DA4, emissiveIntensity: 0.5 });

    const group = new THREE.Group();
    for (const lx of [-1.6, 1.6]) {
      const leg = new THREE.Mesh(legGeo, frame); leg.position.set(lx, 1.5, 0); group.add(leg);
    }
    const fr = new THREE.Mesh(frameGeo, frame); fr.position.set(0, 4.3, 0); group.add(fr);
    const sc = new THREE.Mesh(screenGeo, screen); sc.position.set(0, 4.3, 0.22); group.add(sc);
    group.position.set(x, 0, z);
    this.group.add(group);
  }

  // =======================================================================
  // LANDMARK BUILDERS (per-location signature pieces — pooled, Palette-cached)
  // Each placed clear of LAYOUT lanes; large backdrop pieces set castShadow=false
  // when they exceed the ±20 shadow-cam bounds (Lights.js).
  // =======================================================================

  // --- suburbs ---
  // giantMailbox — an oversized friendly curbside mailbox (rounded-top box on a
  // thick post, red flag up), out on the grass far-left, clear of the queue.
  _lm_giantMailbox() {
    const p = this.palette;
    const postGeo = p.geo('lm.mail.post', () => new THREE.BoxGeometry(0.5, 2.4, 0.5));
    const boxGeo  = p.geo('lm.mail.box', () => new THREE.BoxGeometry(1.6, 0.9, 2.4));
    const topGeo  = p.geo('lm.mail.top', () => new THREE.CylinderGeometry(0.8, 0.8, 2.4, 16, 1, false, 0, Math.PI));
    const flagPoleGeo = p.geo('lm.mail.flagpole', () => new THREE.BoxGeometry(0.08, 0.6, 0.08));
    const flagGeo = p.geo('lm.mail.flag', () => new THREE.BoxGeometry(0.06, 0.4, 0.5));
    const post = p.mat(0x7A5230, { roughness: 0.9 });
    const body = p.mat(0xC0392B, { roughness: 0.5, metalness: 0.2 });
    const flag = p.mat(0xF2E27A, { roughness: 0.6 });

    const group = new THREE.Group();
    const pm = new THREE.Mesh(postGeo, post); pm.position.y = 1.2; pm.castShadow = true; pm.receiveShadow = true; group.add(pm);
    const bm = new THREE.Mesh(boxGeo, body); bm.position.y = 2.85; bm.castShadow = true; group.add(bm);
    const tm = new THREE.Mesh(topGeo, body);
    tm.rotation.z = Math.PI / 2; tm.rotation.y = Math.PI / 2; tm.position.y = 3.3; tm.castShadow = true; group.add(tm);
    const fp = new THREE.Mesh(flagPoleGeo, flag); fp.position.set(0.85, 3.1, 0.9); group.add(fp);
    const fm = new THREE.Mesh(flagGeo, flag); fm.position.set(0.85, 3.3, 1.15); fm.castShadow = true; group.add(fm);
    group.position.set(-19, 0, 1.5);
    this.group.add(group);
  }

  // sprinklerRainbow — a tiny base + a big translucent banded arc faking a
  // water-spray rainbow over the lawn. Cosmetic, on the grass back-left.
  _lm_sprinklerRainbow() {
    const p = this.palette;
    const baseGeo = p.geo('lm.rainbow.base', () => new THREE.CylinderGeometry(0.16, 0.2, 0.3, 10));
    // half-torus arc reused as the rainbow band.
    const arcGeo = p.geo('lm.rainbow.arc', () => new THREE.TorusGeometry(2.6, 0.12, 8, 28, Math.PI));
    const baseMat = p.mat(0x3E7D52, { roughness: 0.5, metalness: 0.3 });
    const bands = [0xC0392B, 0xE2711D, 0xF2B705, 0x2E8B57, 0x2E6DA4, 0x6A2C8F];

    const group = new THREE.Group();
    const base = new THREE.Mesh(baseGeo, baseMat); base.position.y = 0.15; base.castShadow = true; group.add(base);
    // concentric translucent emissive bands stacked to read as a rainbow.
    for (let i = 0; i < bands.length; i++) {
      const mat = p.mat(bands[i], { roughness: 0.4, emissive: bands[i], emissiveIntensity: 0.35, transparent: true, opacity: 0.55 });
      const arc = new THREE.Mesh(arcGeo, mat);
      arc.scale.setScalar(1 - i * 0.12);
      arc.position.y = 0.3;
      group.add(arc);
    }
    group.position.set(-16, 0, -1.0);
    this.group.add(group);
  }

  // tireSwingOak — a large leafy oak (bigger tree blobs) with a hanging tire
  // swing (rope box + dark torus) under a branch. Back-left grass.
  _lm_tireSwingOak() {
    const p = this.palette;
    const trunkGeo = p.geo('lm.oak.trunk', () => new THREE.CylinderGeometry(0.55, 0.8, 4.0, 10));
    const leafGeo  = p.geo('prop.tree.leaf', () => new THREE.IcosahedronGeometry(1.5, 0)); // shared with _tree
    const branchGeo = p.geo('lm.oak.branch', () => new THREE.CylinderGeometry(0.16, 0.2, 2.2, 8));
    const ropeGeo  = p.geo('lm.oak.rope', () => new THREE.BoxGeometry(0.06, 1.4, 0.06));
    const tireGeo  = p.geo('lm.oak.tire', () => new THREE.TorusGeometry(0.42, 0.16, 8, 16));
    const trunkMat = p.mat(0x7A5230, { roughness: 0.95 });
    const leafMat  = p.mat(0x4F8A3B, { roughness: 0.9, flatShading: true });
    const tireMat  = p.mat(0x1C1C1C, { roughness: 0.9 });
    const ropeMat  = p.mat(0xCBB99A, { roughness: 0.9 });

    const group = new THREE.Group();
    const trunk = new THREE.Mesh(trunkGeo, trunkMat); trunk.position.y = 2.0; trunk.castShadow = true; trunk.receiveShadow = true; group.add(trunk);
    // big chunky canopy.
    const blobs = [
      { p: [0, 5.0, 0], s: 1.9 },
      { p: [1.6, 4.4, 0.5], s: 1.3 },
      { p: [-1.5, 4.6, -0.6], s: 1.4 },
      { p: [0.4, 6.0, -0.3], s: 1.2 },
      { p: [-0.8, 5.4, 1.0], s: 1.1 },
    ];
    for (const b of blobs) {
      const leaf = new THREE.Mesh(leafGeo, leafMat);
      leaf.position.set(b.p[0], b.p[1], b.p[2]); leaf.scale.setScalar(b.s); leaf.castShadow = true;
      group.add(leaf);
    }
    // a low branch with the tire swing hanging off it.
    const branch = new THREE.Mesh(branchGeo, trunkMat);
    branch.rotation.z = Math.PI / 2 - 0.2; branch.position.set(1.6, 3.6, 1.2); branch.castShadow = true; group.add(branch);
    const rope = new THREE.Mesh(ropeGeo, ropeMat); rope.position.set(2.3, 2.7, 1.4); rope.castShadow = true; group.add(rope);
    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.rotation.x = Math.PI / 2; tire.position.set(2.3, 1.9, 1.4); tire.castShadow = true; group.add(tire);
    group.position.set(-15, 0, -3.5);
    this.group.add(group);
  }

  // --- downtown ---
  // clockTower — a tall slim stone tower topped with a clock face, two hands and
  // a pyramidal cap. A focal point set back in -Z (taller than the skyline). Big
  // backdrop piece → castShadow off.
  _lm_clockTower() {
    const p = this.palette;
    const shaftGeo = p.geo('lm.clock.shaft', () => new THREE.BoxGeometry(3.0, 22, 3.0));
    const beltGeo  = p.geo('lm.clock.belt', () => new THREE.BoxGeometry(3.4, 1.0, 3.4));
    const faceGeo  = p.geo('lm.clock.face', () => new THREE.CylinderGeometry(1.1, 1.1, 0.2, 20));
    const handGeo  = p.geo('lm.clock.hand', () => new THREE.BoxGeometry(0.12, 0.9, 0.06));
    const capGeo   = p.geo('lm.clock.cap', () => new THREE.ConeGeometry(2.3, 3.0, 4));
    const stone = p.mat(0x9AA0A6, { roughness: 0.9 });
    const stoneDark = p.mat(0x7E848A, { roughness: 0.9 });
    const face = p.mat(0xFBF6EC, { roughness: 0.6 });
    const hand = p.mat(0x222629, { roughness: 0.6 });
    const cap = p.mat(0x3F5366, { roughness: 0.7 });

    const group = new THREE.Group();
    const shaft = new THREE.Mesh(shaftGeo, stone); shaft.position.y = 11; group.add(shaft);
    const belt = new THREE.Mesh(beltGeo, stoneDark); belt.position.y = 19.5; group.add(belt);
    // clock face on the +Z (camera) side.
    const fm = new THREE.Mesh(faceGeo, face); fm.rotation.x = Math.PI / 2; fm.position.set(0, 19.7, 1.6); group.add(fm);
    const hourH = new THREE.Mesh(handGeo, hand); hourH.position.set(0, 19.95, 1.72); hourH.rotation.z = 0.6; hourH.scale.y = 0.6; group.add(hourH);
    const minH = new THREE.Mesh(handGeo, hand); minH.position.set(0, 19.95, 1.72); minH.rotation.z = -1.2; group.add(minH);
    const capM = new THREE.Mesh(capGeo, cap); capM.rotation.y = Math.PI / 4; capM.position.y = 22.5; group.add(capM);

    // Big backdrop piece beyond the ±20 shadow cam — no shadow.
    group.traverse((o) => { if (o.isMesh) o.castShadow = false; });
    group.position.set(16, 0, BACKDROP_Z - 4);
    this.group.add(group);
  }

  // fountainPlaza — a round tiered fountain (two stacked low cylinders + central
  // column + an emissive-blue plume). On the grass/plaza side, clear of queue.
  _lm_fountainPlaza() {
    const p = this.palette;
    const lowGeo  = p.geo('lm.fount.low', () => new THREE.CylinderGeometry(2.0, 2.2, 0.5, 24));
    const midGeo  = p.geo('lm.fount.mid', () => new THREE.CylinderGeometry(1.1, 1.2, 0.4, 20));
    const colGeo  = p.geo('lm.fount.col', () => new THREE.CylinderGeometry(0.3, 0.4, 1.4, 12));
    const plumeGeo = p.geo('lm.fount.plume', () => new THREE.ConeGeometry(0.4, 1.2, 12));
    const stone = p.mat(0xB6B9BD, { roughness: 0.85 });
    const water = p.mat(0x6FA0D6, { roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.7, emissive: 0x2E6DA4, emissiveIntensity: 0.3 });

    const group = new THREE.Group();
    const low = new THREE.Mesh(lowGeo, stone); low.position.y = 0.25; low.castShadow = true; low.receiveShadow = true; group.add(low);
    const lowWater = new THREE.Mesh(p.geo('lm.fount.lowwater', () => new THREE.CylinderGeometry(1.85, 1.85, 0.12, 24)), water);
    lowWater.position.y = 0.46; group.add(lowWater);
    const col = new THREE.Mesh(colGeo, stone); col.position.y = 1.0; col.castShadow = true; group.add(col);
    const mid = new THREE.Mesh(midGeo, stone); mid.position.y = 1.7; mid.castShadow = true; group.add(mid);
    const plume = new THREE.Mesh(plumeGeo, water); plume.position.y = 2.5; group.add(plume);
    group.position.set(-13, 0, 1.5);
    this.group.add(group);
  }

  // tooTallSkyscraper — one comically tall skinny tower (tall box + tapered cap +
  // antenna) towering over the skyline as a sight gag. Backdrop -Z, no shadow.
  _lm_tooTallSkyscraper() {
    const p = this.palette;
    const shaftGeo = p.geo('lm.tootall.shaft', () => new THREE.BoxGeometry(3.2, 40, 3.2));
    const capGeo   = p.geo('lm.tootall.cap', () => new THREE.BoxGeometry(2.0, 4, 2.0));
    const antGeo   = p.geo('lm.tootall.ant', () => new THREE.CylinderGeometry(0.06, 0.1, 6, 8));
    const tipGeo   = p.geo('lm.tootall.tip', () => new THREE.SphereGeometry(0.2, 8, 6));
    const glass = p.mat(0x6F93C8, { roughness: 0.25, metalness: 0.3 });
    const glassDark = p.mat(0x4F6E9E, { roughness: 0.3, metalness: 0.3 });
    const tip = p.mat(0xC8392E, { roughness: 0.4, emissive: 0xC8392E, emissiveIntensity: 0.5 });

    const group = new THREE.Group();
    const shaft = new THREE.Mesh(shaftGeo, glass); shaft.position.y = 20; group.add(shaft);
    const cap = new THREE.Mesh(capGeo, glassDark); cap.position.y = 42; group.add(cap);
    const ant = new THREE.Mesh(antGeo, glassDark); ant.position.y = 47; group.add(ant);
    const tipM = new THREE.Mesh(tipGeo, tip); tipM.position.y = 50.2; group.add(tipM);

    group.traverse((o) => { if (o.isMesh) o.castShadow = false; });
    group.position.set(-8, 0, BACKDROP_Z - 8);
    this.group.add(group);
  }

  // --- oldsquare ---
  // stoneFountain — an ornate octagon-ish basin + carved plinth + statue bust +
  // a soft emissive water sphere. Warm cream stone, plaza-side.
  _lm_stoneFountain() {
    const p = this.palette;
    const basinGeo = p.geo('lm.stone.basin', () => new THREE.CylinderGeometry(2.2, 2.4, 0.6, 8));
    const plinthGeo = p.geo('lm.stone.plinth', () => new THREE.CylinderGeometry(0.5, 0.7, 1.6, 8));
    const bustGeo  = p.geo('lm.stone.bust', () => new THREE.BoxGeometry(0.6, 0.6, 0.5));
    const headGeo  = p.geo('lm.stone.head', () => new THREE.SphereGeometry(0.3, 12, 10));
    const waterGeo = p.geo('lm.stone.water', () => new THREE.SphereGeometry(0.45, 14, 10));
    const stone = p.mat(0xE2CFA6, { roughness: 0.9 });
    const stoneDark = p.mat(0xCBB68A, { roughness: 0.9 });
    const water = p.mat(0x9FD0F2, { roughness: 0.2, transparent: true, opacity: 0.7, emissive: 0x6FA0D6, emissiveIntensity: 0.3 });

    const group = new THREE.Group();
    const basin = new THREE.Mesh(basinGeo, stone); basin.position.y = 0.3; basin.castShadow = true; basin.receiveShadow = true; group.add(basin);
    const plinth = new THREE.Mesh(plinthGeo, stoneDark); plinth.position.y = 1.4; plinth.castShadow = true; group.add(plinth);
    const bust = new THREE.Mesh(bustGeo, stone); bust.position.y = 2.4; bust.castShadow = true; group.add(bust);
    const head = new THREE.Mesh(headGeo, stone); head.position.y = 2.9; head.castShadow = true; group.add(head);
    const wsphere = new THREE.Mesh(waterGeo, water); wsphere.position.y = 0.7; wsphere.scale.y = 0.5; group.add(wsphere);
    group.position.set(-12, 0, 1.5);
    this.group.add(group);
  }

  // bellTower — a square stone body with an arched open belfry (smaller box with a
  // dark bell inside) and a tiled cone roof. Terracotta + cream. Set back a bit.
  _lm_bellTower() {
    const p = this.palette;
    const bodyGeo = p.geo('lm.bell.body', () => new THREE.BoxGeometry(2.6, 10, 2.6));
    const belfryGeo = p.geo('lm.bell.belfry', () => new THREE.BoxGeometry(2.2, 2.4, 2.2));
    const bellGeo = p.geo('lm.bell.bell', () => new THREE.SphereGeometry(0.6, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2));
    const roofGeo = p.geo('lm.bell.roof', () => new THREE.ConeGeometry(2.0, 2.4, 4));
    const cream = p.mat(0xE8D9B5, { roughness: 0.9 });
    const stone = p.mat(0xCF9E78, { roughness: 0.9 });
    const roof = p.mat(0xC0563A, { roughness: 0.8 });
    const bell = p.mat(0x6B5236, { roughness: 0.5, metalness: 0.4 });

    const group = new THREE.Group();
    const body = new THREE.Mesh(bodyGeo, cream); body.position.y = 5; body.castShadow = true; body.receiveShadow = true; group.add(body);
    const belfry = new THREE.Mesh(belfryGeo, stone); belfry.position.y = 11.2; belfry.castShadow = true; group.add(belfry);
    const bellM = new THREE.Mesh(bellGeo, bell); bellM.rotation.x = Math.PI; bellM.position.y = 11.8; group.add(bellM);
    const roofM = new THREE.Mesh(roofGeo, roof); roofM.rotation.y = Math.PI / 4; roofM.position.y = 13.6; group.add(roofM);
    group.position.set(13, 0, -10);
    this.group.add(group);
  }

  // carousel — a wide low platform + a striped conical roof on a central pole,
  // with a few tiny box "horses" around the rim. Bright candy colors, plaza-side.
  _lm_carousel() {
    const p = this.palette;
    const baseGeo = p.geo('lm.carousel.base', () => new THREE.CylinderGeometry(2.4, 2.5, 0.4, 20));
    const poleGeo = p.geo('lm.carousel.pole', () => new THREE.CylinderGeometry(0.18, 0.18, 3.0, 12));
    const roofGeo = p.geo('lm.carousel.roof', () => new THREE.ConeGeometry(2.7, 1.6, 16));
    const horseGeo = p.geo('lm.carousel.horse', () => new THREE.BoxGeometry(0.35, 0.7, 0.7));
    const ridePoleGeo = p.geo('lm.carousel.ridepole', () => new THREE.CylinderGeometry(0.04, 0.04, 1.6, 6));
    const base = p.mat(0xE2CFA6, { roughness: 0.8 });
    const pole = p.mat(0xD9A441, { roughness: 0.5, metalness: 0.3 });
    const roofA = p.mat(0xC0392B, { roughness: 0.7 });
    const horseMats = [0x9FD0F2, 0xF2CC8F, 0x81B29A, 0xE07A5F];

    const group = new THREE.Group();
    const baseM = new THREE.Mesh(baseGeo, base); baseM.position.y = 0.2; baseM.castShadow = true; baseM.receiveShadow = true; group.add(baseM);
    const poleM = new THREE.Mesh(poleGeo, pole); poleM.position.y = 1.9; poleM.castShadow = true; group.add(poleM);
    const roofM = new THREE.Mesh(roofGeo, roofA); roofM.position.y = 4.0; roofM.castShadow = true; group.add(roofM);
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const r = 1.8;
      const hx = Math.cos(a) * r, hz = Math.sin(a) * r;
      const rp = new THREE.Mesh(ridePoleGeo, pole); rp.position.set(hx, 1.3, hz); group.add(rp);
      const horse = new THREE.Mesh(horseGeo, p.mat(horseMats[i % horseMats.length], { roughness: 0.7 }));
      horse.position.set(hx, 0.8, hz); horse.rotation.y = -a; horse.castShadow = true; group.add(horse);
    }
    group.position.set(-15, 0, -2.0);
    this.group.add(group);
  }

  // statuePlinth — a bronze figure (body box + head sphere + raised-arm box) on a
  // stacked-box pedestal, metalness for a bronze sheen. Plaza edge.
  _lm_statuePlinth() {
    const p = this.palette;
    const baseGeo = p.geo('lm.statue.base', () => new THREE.BoxGeometry(1.6, 0.5, 1.6));
    const colGeo  = p.geo('lm.statue.col', () => new THREE.BoxGeometry(1.1, 2.4, 1.1));
    const bodyGeo = p.geo('lm.statue.body', () => new THREE.BoxGeometry(0.6, 1.4, 0.45));
    const headGeo = p.geo('lm.statue.head', () => new THREE.SphereGeometry(0.28, 12, 10));
    const armGeo  = p.geo('lm.statue.arm', () => new THREE.BoxGeometry(0.16, 1.0, 0.16));
    const stone = p.mat(0xD8C39A, { roughness: 0.9 });
    const bronze = p.mat(0x7C5E3B, { roughness: 0.35, metalness: 0.85 });

    const group = new THREE.Group();
    const base = new THREE.Mesh(baseGeo, stone); base.position.y = 0.25; base.castShadow = true; base.receiveShadow = true; group.add(base);
    const col = new THREE.Mesh(colGeo, stone); col.position.y = 1.7; col.castShadow = true; group.add(col);
    const body = new THREE.Mesh(bodyGeo, bronze); body.position.y = 3.6; body.castShadow = true; group.add(body);
    const head = new THREE.Mesh(headGeo, bronze); head.position.y = 4.5; head.castShadow = true; group.add(head);
    const arm = new THREE.Mesh(armGeo, bronze);
    arm.position.set(0.35, 4.1, 0); arm.rotation.z = -0.9; arm.castShadow = true; group.add(arm);
    group.position.set(-17, 0, 2.0);
    this.group.add(group);
  }

  // --- stadium ---
  // stadiumBowl — the signature giant tiered bowl backdrop: a ring of stepped
  // box segments forming an open-top oval shell, in team colors, parked far back
  // in -Z behind the buildings. The biggest landmark → no shadow.
  _lm_stadiumBowl() {
    const p = this.palette;
    const segGeo = p.geo('lm.bowl.seg', () => new THREE.BoxGeometry(1, 1, 1));
    const tierMats = [
      p.mat(0x1F4FB0, { roughness: 0.85 }),
      p.mat(0x2A57B8, { roughness: 0.85 }),
      p.mat(0x3A63C0, { roughness: 0.85 }),
    ];

    const group = new THREE.Group();
    const segments = 28;       // boxes around the ring
    const rx = 30, rz = 18;    // oval radii (wide, set back)
    const tiers = 3;
    for (let t = 0; t < tiers; t++) {
      const tierR = 1 + t * 0.12;     // each tier leans outward
      const tierY = 2 + t * 2.4;
      const tierH = 3.0;
      for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        // only build the back/side arc (open toward the camera +Z) so it reads
        // as an open bowl, not a closed wall in front.
        const sz = Math.sin(a);
        if (sz > 0.55) continue; // skip the front-facing arc (toward camera)
        const x = Math.cos(a) * rx * tierR;
        const z = Math.sin(a) * rz * tierR;
        const seg = new THREE.Mesh(segGeo, tierMats[t]);
        seg.position.set(x, tierY, z);
        seg.rotation.y = -a + Math.PI / 2;
        seg.scale.set(7, tierH, 4);
        group.add(seg);
      }
    }
    group.traverse((o) => { if (o.isMesh) o.castShadow = false; });
    group.position.set(0, 0, BACKDROP_Z - 18);
    this.group.add(group);
  }

  // floodlightPylons — tall masts topped with an angled array of small emissive
  // "lamp" boxes, flanking the bowl. Backdrop -Z, no shadow (tall).
  _lm_floodlightPylons() {
    const p = this.palette;
    const mastGeo = p.geo('lm.pylon.mast', () => new THREE.CylinderGeometry(0.25, 0.4, 24, 10));
    const rackGeo = p.geo('lm.pylon.rack', () => new THREE.BoxGeometry(4.5, 2.0, 0.4));
    const lampGeo = p.geo('lm.pylon.lamp', () => new THREE.BoxGeometry(0.7, 0.7, 0.3));
    const mast = p.mat(0x6B6E72, { roughness: 0.6, metalness: 0.5 });
    const rack = p.mat(0x4A4D52, { roughness: 0.6, metalness: 0.5 });
    const lamp = p.mat(0xFFF7DC, { roughness: 0.3, emissive: 0xFFF7DC, emissiveIntensity: 1.0 });

    const group = new THREE.Group();
    for (const px of [-26, -10, 10, 26]) {
      const pyl = new THREE.Group();
      const mm = new THREE.Mesh(mastGeo, mast); mm.position.y = 12; pyl.add(mm);
      const rm = new THREE.Mesh(rackGeo, rack); rm.position.set(0, 24.5, 0.4); rm.rotation.x = 0.3; pyl.add(rm);
      // a 4×2 grid of little emissive lamps on the rack.
      for (let cx = 0; cx < 4; cx++) {
        for (let cy = 0; cy < 2; cy++) {
          const l = new THREE.Mesh(lampGeo, lamp);
          l.position.set(-1.5 + cx, 24.0 + cy * 0.9, 0.62);
          l.rotation.x = 0.3;
          pyl.add(l);
        }
      }
      pyl.position.set(px, 0, 0);
      group.add(pyl);
    }
    group.traverse((o) => { if (o.isMesh) o.castShadow = false; });
    group.position.set(0, 0, BACKDROP_Z - 10);
    this.group.add(group);
  }

  // mascotArch — a big inflatable entrance arch: two fat rounded pillars joined by
  // a curved top (torus arc), bright team colors, glossy inflatable look. Frames
  // the concourse far-left, clear of LAYOUT lanes.
  _lm_mascotArch() {
    const p = this.palette;
    const pillarGeo = p.geo('lm.arch.pillar', () => new THREE.CapsuleGeometry(0.9, 4.5, 6, 12));
    const baseGeo   = p.geo('lm.arch.base', () => new THREE.SphereGeometry(1.0, 14, 10));
    const topGeo    = p.geo('lm.arch.top', () => new THREE.TorusGeometry(3.0, 0.9, 10, 24, Math.PI));
    const matA = p.mat(0xC8392E, { roughness: 0.35, metalness: 0.1 });
    const matB = p.mat(0xF2B705, { roughness: 0.35, metalness: 0.1 });

    const group = new THREE.Group();
    for (const side of [-1, 1]) {
      const mat = side < 0 ? matA : matB;
      const base = new THREE.Mesh(baseGeo, mat); base.position.set(side * 3.0, 0.9, 0); base.castShadow = true; group.add(base);
      const pillar = new THREE.Mesh(pillarGeo, mat); pillar.position.set(side * 3.0, 4.0, 0); pillar.castShadow = true; group.add(pillar);
    }
    const top = new THREE.Mesh(topGeo, matB); top.position.set(0, 6.3, 0); top.castShadow = true; group.add(top);
    group.position.set(-17, 0, 0.5);
    this.group.add(group);
  }
}
