// VFX.js — lightweight, pooled sprite effects layered over the diorama.
//
// Two flavors of feedback, both built from CanvasTexture `Sprite`s so they
// always face the ortho camera and read clearly at the diorama scale:
//   • coinPop(pos)  — a golden "+$" coin that pops out of a sale, arcs up,
//                     drifts, and fades. One per glass sold.
//   • toast(text)   — a short warning banner near the stand (e.g. "Out of
//                     cups!") used for stockout alerts; only one is visible at
//                     a time so warnings don't stack into noise.
//
// Everything is pooled and pre-built in the constructor: textures, materials
// and sprites are created once, then recycled by flipping `.visible` and
// resetting per-effect timers. `update(dt)` only mutates existing object
// transforms/opacity — it never allocates, so a busy sales minute stays
// garbage-free. Driven by `main.js` (CONTRACT §10), not the EventBus.
//
// Depends only on three + Palette + balance (CONTRACT §6). No sim imports,
// no randomness, no external assets — the coin and toast art are drawn into
// offscreen canvases at construction time.

import * as THREE from 'three';
import { COLORS } from '../engine/Palette.js';

// ---- pool sizing & motion tuning ---------------------------------------
// Coins are short-lived (~COIN_LIFE s); the pool only needs to cover the most
// glasses that can visibly overlap in flight. Serving tops out around a couple
// per second even fully upgraded, so a modest pool recycles comfortably.
const COIN_POOL = 24;          // max simultaneous coin sprites
const COIN_LIFE = 1.1;         // seconds a coin lives (rise + fade)
const COIN_RISE = 1.9;         // initial upward speed (world units / s)
const COIN_GRAVITY = 2.6;      // downward accel so the coin arcs over (u/s^2)
const COIN_DRIFT = 0.35;       // gentle sideways drift toward the camera (u/s)
const COIN_SIZE = 0.9;         // sprite world height at full size
const COIN_FADE_START = 0.55;  // fraction of life before opacity starts dropping

const TOAST_LIFE = 2.4;        // seconds a stockout toast stays up
const TOAST_RISE = 0.45;       // slow upward float (world units / s)
const TOAST_SIZE_H = 0.9;      // toast world height
const TOAST_Y_OFFSET = 3.4;    // height above the anchor the toast hovers at

// Canvas resolutions for the generated textures (kept modest; these are tiny
// billboards). Powers-of-two-ish, generous enough to stay crisp when zoomed.
const COIN_TEX_PX = 128;
const TOAST_TEX_W = 512;
const TOAST_TEX_H = 128;

// Convert a 0xRRGGBB hex int to a "#rrggbb" css string for canvas drawing.
function hexCss(hex) {
  return '#' + (hex & 0xffffff).toString(16).padStart(6, '0');
}

export class VFX {
  // constructor(scene, palette, { anchor })
  //   scene   — the THREE.Scene to attach the sprite groups to.
  //   palette — shared Palette (unused for sprites, kept for signature parity
  //             and future primitive props; sprites need their own
  //             SpriteMaterial, which Palette does not cache).
  //   anchor  — a Vector3 the toasts hover above (the stand's servicePoint).
  //             A clone is stored so later mutation by the caller is harmless.
  constructor(scene, palette, { anchor } = {}) {
    this.scene = scene;
    this.palette = palette;
    this.anchor = (anchor ? anchor.clone() : new THREE.Vector3(1.6, 0, 2.4));

    // Group everything so the whole VFX layer can be toggled/removed at once.
    this.group = new THREE.Group();
    this.group.name = 'VFX';
    scene.add(this.group);

    // --- coin pool -------------------------------------------------------
    // One CanvasTexture shared by every coin; each coin gets its OWN material
    // so opacities can fade independently (materials are cheap; the texture is
    // the heavy resource and it is shared).
    this._coinTex = this._makeCoinTexture();
    this._coins = [];
    for (let i = 0; i < COIN_POOL; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this._coinTex,
        transparent: true,
        depthTest: false,   // always draw over the scene; these are HUD-ish
        depthWrite: false,
        opacity: 1,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.scale.setScalar(COIN_SIZE);
      sprite.renderOrder = 10; // on top of world geometry
      this.group.add(sprite);
      // Per-coin runtime state lives alongside the sprite, reused on each pop.
      this._coins.push({
        sprite,
        mat,
        active: false,
        t: 0,            // elapsed life seconds
        vy: 0,           // current vertical velocity
        driftX: 0,       // sideways drift this pop
        driftZ: 0,
      });
    }
    this._coinCursor = 0; // round-robin pointer for the next free coin

    // --- toast (single, reused) -----------------------------------------
    // The toast redraws its texture on each call (text changes), so it owns a
    // dedicated CanvasTexture we repaint in place rather than a shared one.
    this._toastCanvas = document.createElement('canvas');
    this._toastCanvas.width = TOAST_TEX_W;
    this._toastCanvas.height = TOAST_TEX_H;
    this._toastCtx = this._toastCanvas.getContext('2d');
    this._toastTex = new THREE.CanvasTexture(this._toastCanvas);
    this._toastTex.colorSpace = THREE.SRGBColorSpace;
    this._toastMat = new THREE.SpriteMaterial({
      map: this._toastTex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      opacity: 1,
    });
    this._toastSprite = new THREE.Sprite(this._toastMat);
    this._toastSprite.visible = false;
    this._toastSprite.renderOrder = 11;
    // Aspect-correct scale: keep height fixed, widen by the texture aspect.
    this._toastSprite.scale.set(TOAST_SIZE_H * (TOAST_TEX_W / TOAST_TEX_H), TOAST_SIZE_H, 1);
    this.group.add(this._toastSprite);
    this._toastT = 0;       // elapsed toast life
    this._toastActive = false;
  }

  // coinPop(pos) — launch a "+$" coin from world position `pos` (the spot a
  // sale happened). Picks the next free coin from the pool round-robin; if all
  // are busy it reuses the oldest, so a burst of sales never silently drops
  // feedback. `pos` is read, never retained.
  coinPop(pos) {
    const x = pos?.x ?? this.anchor.x;
    const y = pos?.y ?? this.anchor.y;
    const z = pos?.z ?? this.anchor.z;

    const coin = this._acquireCoin();
    coin.active = true;
    coin.t = 0;
    coin.vy = COIN_RISE;
    // A little deterministic spread based on the pool slot so simultaneous
    // coins don't perfectly overlap; no RNG needed (and none allowed in sim,
    // though this is world-side it stays allocation- and Math.random-free).
    const slot = this._coins.indexOf(coin);
    const phase = (slot % 4) - 1.5;        // -1.5 .. +1.5
    coin.driftX = COIN_DRIFT + phase * 0.08;
    coin.driftZ = phase * 0.05;

    coin.sprite.position.set(x, y + 1.4, z); // start a bit above the counter
    coin.sprite.scale.setScalar(COIN_SIZE);
    coin.mat.opacity = 1;
    coin.sprite.visible = true;
  }

  // toast(text) — show a stockout/warning banner above the stand for a few
  // seconds. Repaints the shared toast canvas with `text` and (re)starts its
  // life. A new call interrupts any in-flight toast (latest warning wins).
  toast(text) {
    this._drawToast(String(text ?? ''));
    this._toastTex.needsUpdate = true;
    this._toastActive = true;
    this._toastT = 0;
    this._toastMat.opacity = 1;
    this._toastSprite.position.set(this.anchor.x, this.anchor.y + TOAST_Y_OFFSET, this.anchor.z);
    this._toastSprite.visible = true;
  }

  // update(dt) — advance every active effect by real-seconds `dt`. Pure
  // mutation of existing sprites: positions, scale, opacity, visibility. No
  // allocation, so this is safe to call every frame indefinitely.
  update(dt) {
    if (dt > 0.1) dt = 0.1; // clamp after a tab stall so coins don't teleport

    // --- coins: arc up under gravity, drift, fade out, then retire --------
    for (let i = 0; i < this._coins.length; i++) {
      const c = this._coins[i];
      if (!c.active) continue;

      c.t += dt;
      if (c.t >= COIN_LIFE) {
        c.active = false;
        c.sprite.visible = false;
        continue;
      }

      // Vertical motion: launch up, gravity pulls it into an arc.
      c.vy -= COIN_GRAVITY * dt;
      const p = c.sprite.position;
      p.y += c.vy * dt;
      p.x += c.driftX * dt;
      p.z += c.driftZ * dt;

      // Opacity: full until COIN_FADE_START of life, then linearly to 0.
      const frac = c.t / COIN_LIFE;
      if (frac > COIN_FADE_START) {
        const fadeFrac = (frac - COIN_FADE_START) / (1 - COIN_FADE_START);
        c.mat.opacity = 1 - fadeFrac;
      } else {
        c.mat.opacity = 1;
      }

      // A subtle pop-in scale at the very start for a tactile feel.
      const grow = Math.min(1, c.t / 0.12);
      c.sprite.scale.setScalar(COIN_SIZE * (0.6 + 0.4 * grow));
    }

    // --- toast: float gently upward and fade in the last third -----------
    if (this._toastActive) {
      this._toastT += dt;
      if (this._toastT >= TOAST_LIFE) {
        this._toastActive = false;
        this._toastSprite.visible = false;
      } else {
        this._toastSprite.position.y += TOAST_RISE * dt;
        const frac = this._toastT / TOAST_LIFE;
        // Quick fade-in over the first 12% then hold, fade out over last 30%.
        let op = 1;
        if (frac < 0.12) op = frac / 0.12;
        else if (frac > 0.7) op = 1 - (frac - 0.7) / 0.3;
        this._toastMat.opacity = Math.max(0, Math.min(1, op));
      }
    }
  }

  // dispose() — release the GPU resources this layer owns (textures, sprite
  // materials) and detach from the scene. Optional; for teardown/hot-reload.
  dispose() {
    for (const c of this._coins) c.mat.dispose();
    this._coinTex.dispose();
    this._toastMat.dispose();
    this._toastTex.dispose();
    this.scene.remove(this.group);
    this._coins.length = 0;
  }

  // ---- internals --------------------------------------------------------

  // Pick the next coin to launch: prefer a free one (round-robin), otherwise
  // recycle the longest-lived active coin so a sales burst stays expressive.
  _acquireCoin() {
    const n = this._coins.length;
    for (let k = 0; k < n; k++) {
      const idx = (this._coinCursor + k) % n;
      if (!this._coins[idx].active) {
        this._coinCursor = (idx + 1) % n;
        return this._coins[idx];
      }
    }
    // All busy — steal the oldest (max elapsed t).
    let oldest = this._coins[0];
    for (let i = 1; i < n; i++) {
      if (this._coins[i].t > oldest.t) oldest = this._coins[i];
    }
    return oldest;
  }

  // Draw a golden coin stamped with "+$" into an offscreen canvas once, and
  // wrap it in a CanvasTexture. Colors come from the §9 palette (sign yellow
  // coin face, dark chalk lettering for contrast).
  _makeCoinTexture() {
    const px = COIN_TEX_PX;
    const canvas = document.createElement('canvas');
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d');
    const cx = px / 2;
    const cy = px / 2;
    const r = px * 0.42;

    // Outer rim (slightly darker) + bright face for a coin-y depth cue.
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = hexCss(COLORS.WOOD_COUNTER); // warm bronze rim
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.84, 0, Math.PI * 2);
    ctx.fillStyle = hexCss(COLORS.SIGN_YELLOW);  // gold face
    ctx.fill();

    // Inner ring highlight.
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.84, 0, Math.PI * 2);
    ctx.lineWidth = px * 0.03;
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.stroke();

    // "+$" lettering, dark for contrast against the gold.
    ctx.fillStyle = hexCss(COLORS.CHALKBOARD);
    ctx.font = `bold ${Math.round(px * 0.5)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('+$', cx, cy + px * 0.02);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // Repaint the toast canvas with `text`: a rounded warm-cream pill with a
  // danger-red border and brown text, matching the §9 UI theme. Called by
  // toast(); mutates the shared canvas in place (the texture is flagged dirty
  // by the caller).
  _drawToast(text) {
    const ctx = this._toastCtx;
    const w = TOAST_TEX_W;
    const h = TOAST_TEX_H;
    ctx.clearRect(0, 0, w, h);

    // Rounded-rect pill.
    const pad = 12;
    const x0 = pad;
    const y0 = pad;
    const x1 = w - pad;
    const y1 = h - pad;
    const rad = (y1 - y0) / 2;
    ctx.beginPath();
    ctx.moveTo(x0 + rad, y0);
    ctx.lineTo(x1 - rad, y0);
    ctx.arc(x1 - rad, y0 + rad, rad, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(x0 + rad, y1);
    ctx.arc(x0 + rad, y0 + rad, rad, Math.PI / 2, Math.PI * 1.5);
    ctx.closePath();

    ctx.fillStyle = hexCss(0xFFF7E6);          // panel cream
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = hexCss(COLORS.AWNING_RED); // danger red border
    ctx.stroke();

    // Warning text, brown, auto-shrunk to fit the pill width.
    const maxTextW = (x1 - x0) - rad * 2;
    let fontPx = Math.round(h * 0.42);
    ctx.fillStyle = hexCss(0x5A3E1B);          // theme text brown
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    do {
      ctx.font = `bold ${fontPx}px system-ui, sans-serif`;
      if (ctx.measureText(text).width <= maxTextW || fontPx <= 16) break;
      fontPx -= 2;
    } while (true);
    ctx.fillText(text, w / 2, h / 2);
  }
}
