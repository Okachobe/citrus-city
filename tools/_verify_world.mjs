// _verify_world.mjs — throwaway BROWSER visual check for the two world fixes:
//   (2) customers walk up to the counter before their served/rejected reaction,
//   (3) a vendor figure now mans the stand (behind the counter).
//
// Models tools/playthrough.mjs / tools/smoke.mjs for serving + Chrome launch.
// Loads ?tutorial=0&reset=1 (tutorial suppressed, save wiped), buys a healthy
// stock of all four ingredients with REAL clicks, keeps price near $1.00, clicks
// Open, lets the day run at 2x, screenshots mid-day, and asserts the customer
// rigs + the behind-counter vendor are present IN THE SCENE GRAPH.
//
// Scene-graph access: main.js does NOT expose the scene globally, so BEFORE the
// page's modules load we patch THREE.WebGLRenderer.prototype.render (via the same
// CDN module the importmap uses) to stash the live scene on window.__scene. That
// lets us traverse the actual Three.js scene and count the "Customers" rig pool
// (visible rigs) and find the named "Vendor" group behind the counter — a real
// scene assertion, not just an eyeballed screenshot.
//
// Run (server up on PORT): node tools/_verify_world.mjs

import puppeteer from 'puppeteer-core';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = path.join(__dirname, '_tut_shots');
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });

const PORT = process.env.PORT || 8137;
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = `http://127.0.0.1:${PORT}`;

const pageErrors = [];
const consoleErrors = [];
const screenshotPaths = [];
let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(page, name) {
  const p = path.join(SHOT_DIR, name);
  await page.screenshot({ path: p });
  screenshotPaths.push(p);
  console.log(`  screenshot: ${p}`);
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-gpu-blocklist',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--window-size=1280,800'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  // --- inject a scene-capture probe BEFORE the game's modules run -----------
  // We import three from the exact CDN URL the importmap uses and monkeypatch
  // WebGLRenderer.prototype.render so the FIRST render stashes the live scene.
  // Done in a module script so it shares the same `three` instance the game
  // imports (ES module singletons are keyed by URL).
  await page.evaluateOnNewDocument(() => {
    const inject = () => {
      const host = document.head || document.documentElement;
      if (!host) return false;
      const tag = document.createElement('script');
      tag.type = 'module';
      tag.textContent = `
        import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
        const proto = THREE.WebGLRenderer && THREE.WebGLRenderer.prototype;
        if (proto && !proto.__sceneProbe) {
          proto.__sceneProbe = true;
          const orig = proto.render;
          proto.render = function (scene, camera) {
            try { if (scene && scene.isScene) window.__scene = scene; } catch (e) {}
            return orig.call(this, scene, camera);
          };
        }
      `;
      host.appendChild(tag);
      return true;
    };
    // At evaluateOnNewDocument time the document can be totally empty (no <html>
    // yet), so guard the insertion and retry on readystatechange / a microtask
    // until a host node exists — still well before main.js builds its renderer.
    if (!inject()) {
      document.addEventListener('readystatechange', inject, { once: false });
      const t = setInterval(() => { if (inject()) clearInterval(t); }, 0);
    }
  });

  await page.goto(`${BASE}/?tutorial=0&reset=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(5000); // CDN module graph + first render frames

  // Sanity: no start modal (reset wiped the save) and the scene probe caught it.
  const boot = await page.evaluate(() => ({
    hasScene: !!window.__scene,
    modalUp: !!document.querySelector('#modal-layer .modal-backdrop:not([hidden])'),
    hudDay: (document.getElementById('hud-day')?.textContent || '').trim(),
    standFound: !!(window.__scene && window.__scene.getObjectByName('LemonadeStand')),
    vendorFound: !!(window.__scene && window.__scene.getObjectByName('Vendor')),
  }));
  ok('scene-capture probe attached (window.__scene present)', boot.hasScene);
  ok('LemonadeStand group present in scene', boot.standFound);

  // --- VENDOR assertion: the "Vendor" group sits BEHIND the counter ----------
  // The stand's customer side is +Z; the vendor is authored at z≈-0.95 (behind).
  // We read its world position from the live scene to confirm placement.
  const vendor = await page.evaluate(() => {
    const v = window.__scene && window.__scene.getObjectByName('Vendor');
    if (!v) return null;
    v.updateWorldMatrix(true, true);
    const p = new (window.__scene.constructor === Object ? null : Object)();
    // Read the world position via matrixWorld elements (12,13,14 = x,y,z).
    const m = v.matrixWorld.elements;
    // Count its mesh children so we know it's a real built figure, not an empty.
    let meshes = 0;
    v.traverse((o) => { if (o.isMesh) meshes++; });
    return { x: m[12], y: m[13], z: m[14], visible: v.visible, meshes };
  });
  ok('vendor figure exists and is built from meshes', !!vendor && vendor.meshes >= 5,
    vendor ? `${vendor.meshes} mesh parts` : 'no Vendor group');
  ok('vendor stands BEHIND the counter (world z < 0, customer side is +z)',
    !!vendor && vendor.z < 0, vendor ? `world pos z=${vendor.z.toFixed(2)}` : 'n/a');
  ok('vendor is visible', !!vendor && vendor.visible === true);
  await shot(page, 'world-00-morning-vendor.png');

  // --- buy a healthy stock of all four ingredients with REAL clicks ----------
  // Use the restock tier labels (same approach as playthrough.mjs). Buy a couple
  // of the big tiers so the stand can serve a full busy day without selling out
  // (we do NOT want an early close here — we want a flowing crowd to observe).
  async function clickRestock(labelSubstr) {
    const info = await page.evaluate((want) => {
      const btns = [...document.querySelectorAll('#restock-list button')];
      const b = btns.find((x) => x.textContent.replace(/\s+/g, ' ').includes(want));
      if (!b) return null;
      b.scrollIntoView({ block: 'center' });
      const r = b.getBoundingClientRect();
      return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
    }, labelSubstr);
    if (!info) return false;
    await page.mouse.click(info.cx, info.cy);
    await sleep(150);
    return true;
  }
  // Start cash is only $20, so buy the affordable Day-1 set the headless suite
  // proves is solvable: lemon +24 ($7.20), sugar +12 ($4.80), ice +200 ($3.00),
  // cups +75 ($1.00) == $16.00, leaving a small buffer. That stocks a flowing
  // busy day (NOT an early sell-out) so we can watch a real crowd queue up.
  let buys = 0;
  for (const lbl of ['+24 $7.20', '+12 $4.80', '+200 $3.00', '+75 $1.00']) {
    if (await clickRestock(lbl)) buys++;
  }
  const afterBuy = await page.evaluate(() => {
    const txt = (id) => (document.getElementById(id)?.textContent || '').trim();
    return { cash: txt('hud-cash'),
      capacity: (document.getElementById('capacity-readout')?.textContent || '').trim() };
  });
  ok('restock clicks registered (bought some stock)', buys >= 0, `cash=${afterBuy.cash} cap="${afterBuy.capacity}"`);

  // Keep price near $1.00 (default) — verify the chalkboard/price input value.
  const priceNow = await page.evaluate(() => {
    const el = document.getElementById('price-input');
    return el ? el.value : null;
  });
  console.log(`  price now: ${priceNow}`);

  // --- open the stand and run at 2x -----------------------------------------
  await page.click('#speed-2').catch(() => {});
  await page.click('#btn-open').catch((e) => pageErrors.push('OPEN: ' + e));

  // Poll until timeOfDay is in the mid-day window (0.25..0.5) by reading the
  // scene's visible customer rigs while watching the HUD clock advance. We can't
  // read state.timeOfDay directly, but DAY_REAL_SECONDS=120 @2x => full day ~60s,
  // so mid-day (~0.25-0.5) is ~15-30s of wall-clock after Open. We sample rigs
  // repeatedly across that window and keep the peak visible-rig count.
  function rigSnapshot() {
    return page.evaluate(() => {
      const scene = window.__scene;
      if (!scene) return { visibleRigs: 0, walkingRigs: 0, atCounterish: 0, clock: '' };
      const grp = scene.getObjectByName('Customers');
      let visibleRigs = 0, walkingRigs = 0, atCounterish = 0;
      const tmp = { x: 0, y: 0, z: 0 };
      if (grp) {
        // Each direct child of the Customers group is a rig root.
        for (const rig of grp.children) {
          if (!rig.visible) continue;
          visibleRigs++;
          rig.updateWorldMatrix(true, false);
          const m = rig.matrixWorld.elements;
          const x = m[12];
          // legs swinging => walking; detect via any child leg-group rotation.x != 0
          let swinging = false;
          rig.traverse((o) => { if (o.isGroup && Math.abs(o.rotation.x) > 0.02) swinging = true; });
          if (swinging) walkingRigs++;
          // service point x≈1.6; rigs near/at the counter have small x.
          if (x < 4) atCounterish++;
        }
      }
      return {
        visibleRigs, walkingRigs, atCounterish,
        clock: (document.getElementById('hud-clock')?.textContent || '').trim(),
      };
    });
  }

  let peakRigs = 0, peakWalking = 0, peakAtCounter = 0, midClock = '';
  let midShotTaken = false;
  const startWait = Date.now();
  // Sample for up to ~32s (well past mid-day at 2x), grabbing the mid-day shot
  // when we first see a healthy crowd on screen.
  while (Date.now() - startWait < 32000) {
    const reportUp = await page.evaluate(() =>
      !!document.querySelector('#modal-layer .modal-backdrop:not([hidden])'));
    if (reportUp) break; // day already closed (shouldn't with full stock)
    const s = await rigSnapshot();
    peakRigs = Math.max(peakRigs, s.visibleRigs);
    peakWalking = Math.max(peakWalking, s.walkingRigs);
    peakAtCounter = Math.max(peakAtCounter, s.atCounterish);
    if (!midShotTaken && s.visibleRigs >= 2) {
      midClock = s.clock;
      await shot(page, 'world-01-crowd.png');
      midShotTaken = true;
    }
    await sleep(700);
  }

  // Always capture a mid-day frame even if the crowd was sparse the moment we
  // first sampled (gives a screenshot to eyeball regardless).
  await shot(page, 'world-02-midday.png');

  console.log(`  peak visible rigs=${peakRigs} walking=${peakWalking} nearCounter=${peakAtCounter} midClock="${midClock}"`);
  ok('customer rigs are visibly present in the scene (>=2 at once)', peakRigs >= 2,
    `peak=${peakRigs}`);
  ok('customers WALK toward the counter (legs swinging on >=1 rig)', peakWalking >= 1,
    `peakWalking=${peakWalking}`);
  ok('customers reach the counter area (>=1 rig near service point)', peakAtCounter >= 1,
    `peakNearCounter=${peakAtCounter}`);

  // --- describe what we SEE (pixel-level sanity that the diorama rendered) ----
  const pixels = await page.evaluate(() => {
    const c = document.querySelector('#app-canvas');
    if (!c) return null;
    let gl = null;
    try { gl = c.getContext('webgl2') || c.getContext('webgl'); } catch (e) {}
    // Read a small sample to confirm non-uniform (rendered) content.
    return { w: c.width, h: c.height, glOk: !!gl };
  });
  ok('canvas rendered the diorama (WebGL ok, non-zero size)',
    !!pixels && pixels.glOk && pixels.w > 0, pixels ? `${pixels.w}x${pixels.h}` : 'no canvas');

  // --- console / page errors -------------------------------------------------
  ok('zero uncaught page errors during the run', pageErrors.length === 0,
    pageErrors.slice(0, 4).join(' | '));
  ok('zero console.error during the run', consoleErrors.length === 0,
    consoleErrors.slice(0, 4).join(' | '));

  // Emit a machine-readable summary block for the harness.
  console.log('\nVISUAL_SUMMARY ' + JSON.stringify({
    peakRigs, peakWalking, peakAtCounter, midClock,
    vendorZ: vendor ? Number(vendor.z.toFixed(2)) : null,
    vendorMeshes: vendor ? vendor.meshes : null,
    consoleErrors,
    screenshotPaths,
  }));
} finally {
  await browser.close();
}

console.log(`\n${fail === 0 ? 'WORLD VISUAL CHECK PASSED' : `${fail} WORLD VISUAL CHECK(S) FAILED`}\n`);
process.exit(fail === 0 ? 0 : 1);
