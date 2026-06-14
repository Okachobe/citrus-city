// Palette.js — shared material/geometry cache + named color table.
// World modules build everything from primitives, so the same handful of
// materials and geometries are requested over and over. The Palette keeps one
// instance of each (keyed by color+props for materials, by an explicit string
// key for geometries) so a few thousand meshes share a tiny pool of GPU
// resources instead of allocating a fresh material/geometry per mesh.
//
// Depends only on three (per CONTRACT §5). No sim imports, no randomness.

import * as THREE from 'three';

// ---- named colors (CONTRACT §9 palette hexes) ---------------------------
// Convenience handles for the warm, sunny tycoon look. These are plain hex
// numbers; pass them straight to `mat()`. Where the contract lists an array of
// hexes (buildings, customer skin/wear) we expose the array so callers can
// index/pick per instance.
export const COLORS = {
  // sky / sun
  SKY_DAY_TOP: 0x4FA4E0,
  SKY_DAY_BOTTOM: 0xFFF3C4,
  SKY_DUSK: 0xF4A259,
  SKY_NIGHT: 0x1B2A4A,
  SUN: 0xFFF1B8,

  // ground / street
  GRASS: 0x8CC152,
  SIDEWALK: 0xD9D2C0,
  ROAD: 0x4A4A4A,
  CURB: 0xBDB6A6,

  // the hero stand
  WOOD_COUNTER: 0xB5651D,
  AWNING_RED: 0xD94A3D,
  AWNING_CREAM: 0xFBF3E0,
  SIGN_YELLOW: 0xFFD23F,

  // product
  LEMONADE: 0xFFE14D,
  LEMON: 0xFFD93B,
  CHALKBOARD: 0x2E2E2E,
  CHALK: 0xFBF3E0,

  // varied sets (index/pick per instance)
  BUILDINGS: [0xE8C39E, 0xC9B7A0, 0xB0C4B1, 0xD6A0A0, 0xA9B7C9, 0xE2CFA6],
  CUSTOMER_SKIN: [0xF1C27D, 0xE0AC69, 0xC68642, 0x8D5524, 0xFFDBAC],
  CUSTOMER_WEAR: [0xE74C3C, 0x3498DB, 0x2ECC71, 0x9B59B6, 0xF39C12, 0x1ABC9C, 0xE91E63],
};

export class Palette {
  constructor() {
    // color+JSON(props) -> MeshStandardMaterial
    this._materials = new Map();
    // string key -> BufferGeometry
    this._geometries = new Map();
  }

  // mat(color, props={}) -> a cached MeshStandardMaterial.
  // `color` is anything THREE.Color accepts (hex number, css string, Color).
  // `props` are extra MeshStandardMaterial fields (roughness, metalness,
  // emissive, transparent, opacity, side, flatShading, ...). The cache key is
  // the color plus a stable JSON of props, so identical requests reuse one
  // material. Mutating the returned material affects all of its sharers — that
  // is intentional (e.g. tinting all of a kind at once); callers that need a
  // per-object color should request a distinct `color` instead.
  mat(color, props = {}) {
    const key = color + JSON.stringify(props);
    let m = this._materials.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color, ...props });
      this._materials.set(key, m);
    }
    return m;
  }

  // geo(key, factory) -> a cached geometry. The factory runs exactly once per
  // key, the first time the key is requested; subsequent calls return the
  // stored geometry and never invoke the factory. Use stable, descriptive keys
  // (e.g. 'box1x1x1', 'cylR0.4H1', 'planeAwning') that encode the geometry's
  // parameters so two callers wanting the same shape share it.
  geo(key, factory) {
    let g = this._geometries.get(key);
    if (!g) {
      g = factory();
      this._geometries.set(key, g);
    }
    return g;
  }

  // dispose() -> free every cached GPU resource. Optional; useful for teardown
  // or hot-reload. After disposal the caches are empty and will lazily rebuild.
  dispose() {
    for (const m of this._materials.values()) m.dispose();
    for (const g of this._geometries.values()) g.dispose();
    this._materials.clear();
    this._geometries.clear();
  }
}
