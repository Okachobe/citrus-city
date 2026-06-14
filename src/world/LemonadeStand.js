// LemonadeStand.js — the hero stand the whole diorama is built around.
//
// Pure presentation (Phase 1 world layer): it depends only on three + the
// Palette cache and is driven by main.js through plain methods (it never
// touches the EventBus). Everything is built from primitives + one CanvasTexture
// (the chalkboard price sign) per the contract §6 / §9 — no external assets.
//
// Coordinate convention (contract §6): ground at y=0, stand near the origin
// facing the camera. Customers enter from screen-right (+X) and queue toward the
// counter; we expose `servicePoint` (~ (1.6,0,4.9)) and `queueDir` (~ +X) so the
// Customers module can place its rigs without knowing our geometry.
//
// The whole stand group is nudged toward the street by STAND_FORWARD_Z (Issue
// #9 — "the lemonade stand could move a little closer to the street"). Because
// main.js reads `servicePoint`/`queueDir` off this instance (and clones the coin
// anchor from it) AFTER construction, shifting the group + servicePoint by the
// SAME delta keeps customers, the queue, the coin pops and the VFX anchor all
// locked together — no main.js edit is needed.

import * as THREE from 'three';

// How far toward the street (+Z, toward the sidewalk at z=6.0) the whole stand
// is pushed from its authored origin. Front counter edge lands at ~z=3.3,
// leaving a comfortable grass strip before the sidewalk while staying fully on
// the orthographic diorama camera (LOOK_AT origin, VIEW_SIZE=14).
const STAND_FORWARD_Z = 2.5;

// Art palette (contract §9). Kept as a small local table so the look stays in
// one place; the numeric tuning constants still live in balance.js (none are
// needed here — the stand is purely cosmetic).
const HEX = {
  WOOD_COUNTER: 0xB5651D,
  AWNING_RED: 0xD94A3D,
  AWNING_CREAM: 0xFBF3E0,
  SIGN_YELLOW: 0xFFD23F,
  LEMONADE: 0xFFE14D,
  LEMON: 0xFFD93B,
  CHALKBOARD: 0x2E2E2E,
  CHALK: 0xFBF3E0,
  GLASS: 0xCFE8FF,
  POST: 0x8A5A2B,
  TEXT_BROWN: 0x5A3E1B,
  // The vendor manning the stand: a friendly low-poly clerk.
  VENDOR_SKIN: 0xF1C27D,   // warm skin tone (matches §9 customer-skin set)
  VENDOR_APRON: 0xD94A3D,  // red apron tying into the awning stripe
  VENDOR_SHIRT: 0xFBF3E0,  // cream sleeves under the apron
  VENDOR_VISOR: 0x2ECC71,  // cheery green sun-visor brim
  VENDOR_HAIR: 0x5A3E1B,   // soft brown hair
};

export class LemonadeStand {
  /**
   * @param {THREE.Scene} scene  scene to attach the stand group to
   * @param {object} palette     Palette instance: mat(color,props)/geo(key,factory)
   */
  constructor(scene, palette) {
    this.palette = palette;
    this.group = new THREE.Group();
    this.group.name = 'LemonadeStand';
    // Nudge the whole stand toward the street (Issue #9). All child geometry is
    // authored around a local origin, so a single group offset moves the counter,
    // awning, vendor, etc. in lockstep.
    this.group.position.z = STAND_FORWARD_Z;

    // Interface points for the Customers module (contract §6). These are WORLD
    // positions, so the same STAND_FORWARD_Z offset is baked in here too — that
    // is what keeps the queue / coin pops / VFX anchor (all read off this
    // instance by main.js) aligned with the relocated counter.
    this.servicePoint = new THREE.Vector3(1.6, 0, 2.4 + STAND_FORWARD_Z);
    this.queueDir = new THREE.Vector3(1, 0, 0);

    // Chalkboard texture handles, wired up in _buildSign / redrawn by setPrice.
    this._boardCanvas = null;
    this._boardCtx = null;
    this._boardTexture = null;
    this._price = 0;

    // Vendor (the clerk behind the counter) + its idle-animation clock.
    // `_vendor` is filled in by _buildVendor; `_vendorTime` accumulates real
    // seconds passed to update(dt) so the idle bob/sway is frame-rate
    // independent and allocation-free (no Date.now per CONTRACT §7 spirit).
    this._vendor = null;
    this._vendorTime = 0;

    // Pitcher juice fill, wired up in _buildPitcher and driven by
    // setPitcherFill (called by main.js off Events.INVENTORY). Kept on `this`
    // so the fill mesh can be re-scaled/re-anchored per serve; the world stays
    // bus-free (CONTRACT §6) — main is the only conductor.
    this._juice = null;
    this._juiceFullHeight = 0;
    this._juiceBaseY = 0;

    this._build();
    scene.add(this.group);

    // Paint an initial price so the board never shows blank before main wires
    // the PRICE event; main will immediately overwrite it with the real value.
    this.setPrice(this._price);
  }

  // ---- geometry/material helpers -----------------------------------------
  // Geometries are cached in the Palette so multiple instances (and other world
  // modules) share them; materials are cached by color+props.
  _mat(color, props) { return this.palette.mat(color, props); }
  _geo(key, factory) { return this.palette.geo(key, factory); }

  _mesh(geo, mat, { cast = true, receive = true } = {}) {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast;
    m.receiveShadow = receive;
    return m;
  }

  // ---- build -------------------------------------------------------------
  _build() {
    this._buildCounter();
    this._buildAwning();
    this._buildSign();      // the chalkboard price plane
    this._buildPitcher();
    this._buildCups();
    this._buildVendor();    // the friendly clerk manning the stand
  }

  // Chunky wooden counter: a base box, a slightly overhanging top, and a
  // decorative front kick panel. Stand footprint is centered near origin.
  _buildCounter() {
    const woodMat = this._mat(HEX.WOOD_COUNTER, { roughness: 0.85, metalness: 0.0 });
    const woodTopMat = this._mat(HEX.WOOD_COUNTER, { roughness: 0.7, metalness: 0.0 });

    // Main body (the bulk the customer leans on).
    const bodyGeo = this._geo('stand.counterBody', () => new THREE.BoxGeometry(3.0, 1.1, 1.4));
    const body = this._mesh(bodyGeo, woodMat);
    body.position.set(0, 0.55, 0);
    this.group.add(body);

    // Overhanging top surface.
    const topGeo = this._geo('stand.counterTop', () => new THREE.BoxGeometry(3.3, 0.16, 1.6));
    const top = this._mesh(topGeo, woodTopMat);
    top.position.set(0, 1.18, 0);
    this.group.add(top);

    // Front kick panel (a touch proud of the body) for a bit of depth.
    const panelGeo = this._geo('stand.counterPanel', () => new THREE.BoxGeometry(2.7, 0.7, 0.08));
    const panelMat = this._mat(HEX.AWNING_CREAM, { roughness: 0.9 });
    const panel = this._mesh(panelGeo, panelMat, { cast: false });
    panel.position.set(0, 0.5, 0.74);
    this.group.add(panel);
  }

  // Red/white striped awning above the counter: a shallow tent of alternating
  // colored slats sitting on two posts. Built once, slats reuse one geometry.
  _buildAwning() {
    const redMat = this._mat(HEX.AWNING_RED, { roughness: 0.8 });
    const creamMat = this._mat(HEX.AWNING_CREAM, { roughness: 0.8 });
    const postMat = this._mat(HEX.POST, { roughness: 0.8 });

    // Two support posts at the front corners.
    const postGeo = this._geo('stand.post', () => new THREE.CylinderGeometry(0.07, 0.07, 2.4, 10));
    for (const sx of [-1, 1]) {
      const post = this._mesh(postGeo, postMat);
      post.position.set(sx * 1.5, 1.2, 0.7);
      this.group.add(post);
    }

    // The awning canopy: a group of thin slats, slightly tilted forward, that
    // together read as a striped tent. Each slat is the same thin box.
    const awning = new THREE.Group();
    const slatCount = 7;
    const slatW = 0.5;             // along X
    const totalW = slatCount * slatW;
    const slatGeo = this._geo('stand.awningSlat', () => new THREE.BoxGeometry(slatW, 0.06, 1.7));
    for (let i = 0; i < slatCount; i++) {
      const slat = this._mesh(slatGeo, i % 2 === 0 ? redMat : creamMat, { receive: false });
      slat.position.x = -totalW / 2 + slatW * (i + 0.5);
      awning.add(slat);
    }
    // A scalloped front valance hanging off the leading edge.
    const valGeo = this._geo('stand.awningValance', () => new THREE.BoxGeometry(totalW, 0.32, 0.06));
    const valance = this._mesh(valGeo, redMat, { receive: false });
    valance.position.set(0, -0.2, 0.85);
    awning.add(valance);

    awning.position.set(0, 2.45, 0.05);
    awning.rotation.x = -0.18; // tilt the front edge down toward the customer
    this.group.add(awning);
  }

  // Sign assembly: a yellow header board with the stand name plus the dark
  // chalkboard price plane (a CanvasTexture redrawn in setPrice). Mounted on a
  // back post so it stands above the awning, readable at the diorama scale.
  _buildSign() {
    // Back mast holding the sign up behind the counter.
    const mastGeo = this._geo('stand.signMast', () => new THREE.BoxGeometry(0.12, 1.5, 0.12));
    const mastMat = this._mat(HEX.POST, { roughness: 0.85 });
    const mast = this._mesh(mastGeo, mastMat);
    mast.position.set(0, 3.05, -0.55);
    this.group.add(mast);

    // Yellow "LEMONADE STAND" header board (static canvas text).
    const headerTex = this._makeHeaderTexture();
    const headerMat = new THREE.MeshStandardMaterial({
      map: headerTex, roughness: 0.6, metalness: 0.0,
    });
    const headerGeo = this._geo('stand.signHeader', () => new THREE.BoxGeometry(2.6, 0.7, 0.08));
    const header = this._mesh(headerGeo, headerMat, { receive: false });
    header.position.set(0, 4.0, -0.5);
    this.group.add(header);

    // The chalkboard price plane. Texture is created here and (re)painted by
    // setPrice(); we keep the 2D context around so redraws are cheap.
    const w = 512, h = 256;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this._boardCanvas = canvas;
    this._boardCtx = ctx;
    this._boardTexture = tex;

    // Dark frame just behind the board for a "hung chalkboard" look.
    const frameGeo = this._geo('stand.boardFrame', () => new THREE.BoxGeometry(2.2, 1.2, 0.08));
    const frameMat = this._mat(HEX.WOOD_COUNTER, { roughness: 0.9 });
    const frame = this._mesh(frameGeo, frameMat, { receive: false });
    frame.position.set(0, 3.35, -0.46);
    this.group.add(frame);

    const boardMat = new THREE.MeshStandardMaterial({
      map: tex, roughness: 0.95, metalness: 0.0,
    });
    const boardGeo = this._geo('stand.boardFace', () => new THREE.PlaneGeometry(2.0, 1.0));
    const board = this._mesh(boardGeo, boardMat, { cast: false, receive: false });
    board.position.set(0, 3.35, -0.41);
    this.group.add(board);
  }

  // Big lemonade pitcher sitting on the counter top: a tall slightly tapered
  // cylinder filled with translucent lemonade, plus a small handle and a couple
  // of lemon slices bobbing on top for charm.
  _buildPitcher() {
    const glassMat = this._mat(HEX.GLASS, {
      roughness: 0.1, metalness: 0.0, transparent: true, opacity: 0.45,
    });
    const juiceMat = this._mat(HEX.LEMONADE, {
      roughness: 0.4, metalness: 0.0, transparent: true, opacity: 0.85,
    });
    const lemonMat = this._mat(HEX.LEMON, { roughness: 0.6 });

    const pitcher = new THREE.Group();

    const bodyGeo = this._geo('stand.pitcherBody', () => new THREE.CylinderGeometry(0.32, 0.28, 0.8, 18));
    const glass = this._mesh(bodyGeo, glassMat, { receive: false });
    pitcher.add(glass);

    // Juice fill, slightly smaller so the glass reads as a shell around it.
    // Stored on `this` (with its full height + base Y) so setPitcherFill can
    // drain it from the top as glasses sell. The geometry is authored at full
    // height (scale.y = 1 = full pitcher); the fill level is applied purely via
    // scale + a Y re-anchor so the liquid surface drops while the base stays put.
    const juiceFullHeight = 0.62;
    const juiceBaseY = -0.05;
    const juiceGeo = this._geo('stand.pitcherJuice', () => new THREE.CylinderGeometry(0.29, 0.25, juiceFullHeight, 18));
    const juice = this._mesh(juiceGeo, juiceMat, { cast: false, receive: false });
    juice.position.y = juiceBaseY;
    pitcher.add(juice);
    this._juice = juice;
    this._juiceFullHeight = juiceFullHeight;
    this._juiceBaseY = juiceBaseY;

    // Handle: a thin torus on one side.
    const handleGeo = this._geo('stand.pitcherHandle', () => new THREE.TorusGeometry(0.16, 0.035, 8, 16));
    const handle = this._mesh(handleGeo, glassMat, { receive: false });
    handle.position.set(0.34, 0.02, 0);
    handle.rotation.y = Math.PI / 2;
    pitcher.add(handle);

    // Two lemon-slice discs floating on the surface.
    const sliceGeo = this._geo('stand.lemonSlice', () => new THREE.CylinderGeometry(0.1, 0.1, 0.04, 12));
    for (const [dx, dz] of [[-0.08, 0.06], [0.1, -0.05]]) {
      const slice = this._mesh(sliceGeo, lemonMat, { receive: false });
      slice.position.set(dx, 0.42, dz);
      pitcher.add(slice);
    }

    pitcher.position.set(-0.7, 1.66, 0.1);
    this.group.add(pitcher);
  }

  // A little pyramid of stacked paper cups on the other end of the counter.
  _buildCups() {
    const cupMat = this._mat(HEX.AWNING_CREAM, { roughness: 0.8 });
    const cupGeo = this._geo('stand.cup', () => new THREE.CylinderGeometry(0.11, 0.085, 0.22, 14));

    // Bottom row of three, then two, then one — a tidy 3-2-1 stack.
    const layout = [
      [-0.24, 0], [0, 0], [0.24, 0],
      [-0.12, 0.001], [0.12, 0.001],
      [0, 0.002],
    ];
    const yByLayer = [1.39, 1.61, 1.83];
    const layerOf = [0, 0, 0, 1, 1, 2];
    layout.forEach(([dx], i) => {
      const cup = this._mesh(cupGeo, cupMat, { receive: false });
      cup.position.set(0.8 + dx, yByLayer[layerOf[i]], 0.05);
      this.group.add(cup);
    });
  }

  // A chunky low-poly vendor standing BEHIND the counter so the stand reads as
  // staffed and alive. Built from primitives in the same boxy spirit as the
  // Customers rigs (torso box + head box + two arms), but with a cheerful apron
  // and a sun-visor. Legs are omitted on purpose — they'd sit below the counter
  // top and never be seen — so we anchor the figure on a short hidden base.
  //
  // Placement (CONTRACT §6 coordinates): the counter body spans x∈[-1.5,1.5] at
  // z≈0 with its top at y≈1.18; the customer/camera side is +Z. The vendor
  // therefore stands on the back (−Z) side at z≈-0.95 — clear of the counter
  // back face (z=-0.7) so nothing clips — facing the customers (+Z). The torso
  // is lifted so the chest and head sit well above the counter top.
  _buildVendor() {
    // Materials are local (per CONTRACT they may be) but still flow through the
    // Palette cache so identical color+props requests are shared with the rest
    // of the diorama.
    const skinMat = this._mat(HEX.VENDOR_SKIN, { roughness: 0.9, metalness: 0.0 });
    const apronMat = this._mat(HEX.VENDOR_APRON, { roughness: 0.85, metalness: 0.0 });
    const shirtMat = this._mat(HEX.VENDOR_SHIRT, { roughness: 0.85, metalness: 0.0 });
    const visorMat = this._mat(HEX.VENDOR_VISOR, { roughness: 0.7, metalness: 0.0 });
    const hairMat = this._mat(HEX.VENDOR_HAIR, { roughness: 0.9, metalness: 0.0 });

    // Root group: animating this (a gentle bob) keeps the idle cheap.
    const root = new THREE.Group();
    root.name = 'Vendor';

    // Torso: a chunky apron-fronted box. Centered so its top reads above the
    // counter (top at y≈1.18). Torso center at y≈1.46 -> spans ~1.10..1.82.
    const torsoGeo = this._geo('stand.vendorTorso', () => new THREE.BoxGeometry(0.62, 0.72, 0.34));
    const torso = this._mesh(torsoGeo, apronMat, { receive: false });
    torso.position.y = 1.46;
    root.add(torso);

    // A cream shirt collar peeking above the apron for a layered look.
    const collarGeo = this._geo('stand.vendorCollar', () => new THREE.BoxGeometry(0.5, 0.16, 0.36));
    const collar = this._mesh(collarGeo, shirtMat, { receive: false });
    collar.position.y = 1.86;
    root.add(collar);

    // Head: a friendly box on top of the collar.
    const headGeo = this._geo('stand.vendorHead', () => new THREE.BoxGeometry(0.36, 0.38, 0.36));
    const head = this._mesh(headGeo, skinMat, { receive: false });
    head.position.y = 2.16;
    root.add(head);

    // A little hair cap across the back/top of the head.
    const hairGeo = this._geo('stand.vendorHair', () => new THREE.BoxGeometry(0.4, 0.16, 0.4));
    const hair = this._mesh(hairGeo, hairMat, { receive: false });
    hair.position.set(0, 2.33, -0.02);
    head.add(hair);

    // Sun-visor: a band around the head plus a forward brim shading the eyes.
    const bandGeo = this._geo('stand.vendorVisorBand', () => new THREE.BoxGeometry(0.4, 0.1, 0.4));
    const band = this._mesh(bandGeo, visorMat, { receive: false });
    band.position.set(0, 2.27, 0);
    head.add(band);
    const brimGeo = this._geo('stand.vendorVisorBrim', () => new THREE.BoxGeometry(0.42, 0.05, 0.18));
    const brim = this._mesh(brimGeo, visorMat, { receive: false });
    brim.position.set(0, 2.24, 0.26);
    head.add(brim);

    // Arms: two boxes pivoted at the shoulder so the idle can sway them gently.
    // Each arm is a small pivot group with the arm box hanging below it; the
    // shoulders sit just inside the torso width, slightly forward toward the
    // customers as if resting hands near the counter.
    const armGeo = this._geo('stand.vendorArm', () => new THREE.BoxGeometry(0.16, 0.56, 0.16));
    const shoulderY = 1.72;
    const armHalf = 0.28; // half the arm length, so the box hangs from the pivot

    const armL = new THREE.Group();
    armL.position.set(-0.39, shoulderY, 0.04);
    const armLMesh = this._mesh(armGeo, shirtMat, { receive: false });
    armLMesh.position.y = -armHalf;
    armL.add(armLMesh);
    // Tip the arms slightly inward/forward so they don't poke straight down.
    armL.rotation.z = -0.12;
    root.add(armL);

    const armR = new THREE.Group();
    armR.position.set(0.39, shoulderY, 0.04);
    const armRMesh = this._mesh(armGeo, shirtMat, { receive: false });
    armRMesh.position.y = -armHalf;
    armR.add(armRMesh);
    armR.rotation.z = 0.12;
    root.add(armR);

    // Hands: small skin boxes at the end of each arm for a finished silhouette.
    const handGeo = this._geo('stand.vendorHand', () => new THREE.BoxGeometry(0.18, 0.16, 0.18));
    for (const arm of [armL, armR]) {
      const hand = this._mesh(handGeo, skinMat, { receive: false });
      hand.position.y = -0.58;
      arm.add(hand);
    }

    // Position the whole vendor behind the counter, facing the customers (+Z).
    // The figure's geometry is authored at world-ish heights already, so we
    // only offset in Z (and keep y=0 as the root so the bob reads cleanly).
    root.position.set(0, 0, -0.95);

    this.group.add(root);

    // Stash the parts the idle animation needs; remember base transforms so the
    // per-frame update is a pure assignment (no accumulation drift).
    this._vendor = {
      root,
      head,
      armL,
      armR,
      baseY: root.position.y,
      armLBaseZ: armL.rotation.z,
      armRBaseZ: armR.rotation.z,
      headBaseY: head.position.y,
    };
  }

  // ---- canvas textures ---------------------------------------------------

  // Static yellow header board reading "LEMONADE STAND".
  _makeHeaderTexture() {
    const w = 512, h = 160;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#FFD23F';
    ctx.fillRect(0, 0, w, h);
    // thin brown border
    ctx.strokeStyle = '#5A3E1B';
    ctx.lineWidth = 10;
    ctx.strokeRect(6, 6, w - 12, h - 12);

    ctx.fillStyle = '#5A3E1B';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 64px Georgia, "Times New Roman", serif';
    ctx.fillText('LEMONADE STAND', w / 2, h / 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  // ---- public API --------------------------------------------------------

  /**
   * Repaint the chalkboard to show the current price, e.g. "LEMONADE  $1.25".
   * Called by main on every Events.PRICE. Cheap: redraws one cached canvas and
   * flags the texture for re-upload.
   * @param {number} price dollars/glass (>= 0)
   */
  setPrice(price) {
    this._price = Number.isFinite(price) ? Math.max(0, price) : 0;
    const ctx = this._boardCtx;
    if (!ctx) return; // not built yet (shouldn't happen; build runs first)

    const w = this._boardCanvas.width;
    const h = this._boardCanvas.height;

    // Chalkboard fill + a soft chalk-dusted border.
    ctx.fillStyle = '#2E2E2E';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(251,243,224,0.55)';
    ctx.lineWidth = 8;
    ctx.strokeRect(16, 16, w - 32, h - 32);

    ctx.fillStyle = '#FBF3E0'; // chalk
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Heading line.
    ctx.font = 'bold 64px "Comic Sans MS", "Segoe Print", Georgia, serif';
    ctx.fillText('LEMONADE', w / 2, h * 0.34);

    // Price line, always two decimals: "$X.XX".
    ctx.font = 'bold 92px "Comic Sans MS", "Segoe Print", Georgia, serif';
    ctx.fillText('$' + this._price.toFixed(2), w / 2, h * 0.70);

    this._boardTexture.needsUpdate = true;
  }

  /**
   * Set how full the lemonade pitcher looks, draining it from the top as
   * glasses sell and refilling on a brew. Pure presentation: main.js calls this
   * off Events.INVENTORY with pitcher.glassesLeft / GLASSES_PER_PITCHER — the
   * world never touches the bus (CONTRACT §6).
   *
   * The full-height juice cylinder is centered at _juiceBaseY; scaling scale.y
   * about that center would shrink it symmetrically (liquid floating mid-air).
   * Instead we anchor the BOTTOM (top of the counter side) in place and lower
   * only the surface: keep the base edge fixed and push the center down by half
   * the height we removed.
   * @param {number} frac01 fill fraction in [0,1] (0 = empty, 1 = full)
   */
  setPitcherFill(frac01) {
    if (!this._juice) return; // not built yet (shouldn't happen; build runs first)

    // Clamp to [0,1] and avoid a zero scale (degenerate matrix / z-fight); a
    // hair of fill at "empty" still reads as a drained-but-present pitcher.
    let f = Number.isFinite(frac01) ? frac01 : 0;
    if (f < 0) f = 0;
    else if (f > 1) f = 1;
    const scaleY = f < 0.001 ? 0.001 : f;

    // Base edge stays at (_juiceBaseY - fullHeight/2); re-center so the surface
    // drops as the fill shrinks.
    const fullHeight = this._juiceFullHeight;
    const bottomY = this._juiceBaseY - fullHeight / 2;
    this._juice.scale.y = scaleY;
    this._juice.position.y = bottomY + (fullHeight * scaleY) / 2;
  }

  /**
   * Advance the vendor's friendly idle. Called once per frame by main.js with
   * real seconds. Gives the clerk a subtle, slow vertical bob plus a gentle arm
   * sway (and a faint head nod) so the stand looks staffed and alive without
   * stealing focus. Cheap and allocation-free: a couple of sin() reads off an
   * internally accumulated clock, written straight onto cached transforms.
   * @param {number} dt elapsed seconds since the last frame
   */
  update(dt) {
    const v = this._vendor;
    if (!v) return; // not built yet (shouldn't happen; build runs first)

    // Clamp dt so a tab-restore frame can't snap the idle phase across a jump.
    const d = dt > 0.1 ? 0.1 : dt;
    this._vendorTime += d;
    const t = this._vendorTime;

    // Gentle vertical bob of the whole figure (slow, small amplitude).
    v.root.position.y = v.baseY + Math.sin(t * 1.6) * 0.03;

    // Slight, out-of-phase arm sway around their resting tilt so the clerk
    // reads as relaxed-but-attentive rather than frozen.
    const sway = Math.sin(t * 1.2) * 0.06;
    v.armL.rotation.z = v.armLBaseZ - sway;
    v.armR.rotation.z = v.armRBaseZ + sway;

    // A faint head nod layered on top for a touch of life.
    v.head.position.y = v.headBaseY + Math.sin(t * 1.6 + 0.5) * 0.012;
  }
}
