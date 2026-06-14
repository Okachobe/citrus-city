// smoke.mjs — load the real game in headless Chrome, capture runtime/console
// errors, confirm WebGL + UI initialized, drive one day, and screenshot.
// Run (after starting a static server on PORT): node tools/smoke.mjs
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT || 8137;
// difficulty=normal skips the New-Game difficulty picker; tutorial=0 suppresses
// the first-run tour — together they land straight on a clean, playable morning.
const URL = `http://127.0.0.1:${PORT}/?difficulty=normal&tutorial=0`;
const CHROME = process.env.CHROME ||
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const pageErrors = [];
const consoleErrors = [];
const failedRequests = [];
let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) fail++; };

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
  page.on('requestfailed', (r) => failedRequests.push(`${r.url()} (${r.failure()?.errorText})`));

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // give the CDN module graph + a few render frames time to settle
  await new Promise(r => setTimeout(r, 4500));

  const initial = await page.evaluate(() => {
    const c = document.querySelector('#app-canvas');
    let gl = null;
    try { gl = c && (c.getContext('webgl2') || c.getContext('webgl')); } catch (e) {}
    const txt = (id) => (document.getElementById(id)?.textContent || '').trim();
    return {
      hasCanvas: !!c, w: c?.width || 0, h: c?.height || 0, glOk: !!gl,
      btnOpen: !!document.getElementById('btn-open'),
      hudClock: txt('hud-clock'),
      hudCash: txt('hud-cash'), hudDay: txt('hud-day'), hudWeather: txt('hud-weather'),
      restockButtons: document.querySelectorAll('#restock-list button').length,
      uiChildren: document.getElementById('ui-root')?.childElementCount || 0,
      errorOverlay: !!document.querySelector('.boot-error,#boot-error'),
    };
  });

  ok('page reached domcontentloaded', true);
  ok('no uncaught page errors on load', pageErrors.length === 0, pageErrors.slice(0, 4).join(' | '));
  ok('no failed network requests (CDN modules loaded)', failedRequests.length === 0, failedRequests.slice(0, 4).join(' | '));
  ok('canvas present with non-zero size', initial.hasCanvas && initial.w > 0 && initial.h > 0, `${initial.w}x${initial.h}`);
  ok('WebGL context acquired', initial.glOk);
  ok('HUD shows cash', /\d/.test(initial.hudCash), `cash="${initial.hudCash}" day="${initial.hudDay}" weather="${initial.hudWeather}"`);
  ok('OPEN button exists', initial.btnOpen);
  ok('restock buttons rendered', initial.restockButtons > 0, `${initial.restockButtons} buttons`);
  ok('no visible boot-error overlay', !initial.errorOverlay);

  await page.screenshot({ path: 'tools/smoke-morning.png' });

  // The killer bug we fixed was a permanent scrim trapping all input. Verify the
  // OPEN button is genuinely the topmost element at its own center (not covered).
  const hit = await page.evaluate(() => {
    const b = document.getElementById('btn-open');
    if (!b) return { ok: false, tag: 'no #btn-open' };
    b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { ok: !!(top && (top === b || b.contains(top) || top.contains(b))), tag: top ? (top.id || top.className || top.tagName) : 'null' };
  });
  ok('OPEN button is clickable (topmost at its center — not under a scrim)', hit.ok, `topmost="${hit.tag}"`);

  // Buy a sensible day-1 stock so the stand has something to sell — OPEN is
  // (correctly) gated on having at least one servable glass, so an empty stand
  // can't open. Mirrors a real player's morning restock.
  await page.evaluate(() => {
    const want = ['+24 $7.20', '+20 $7.00', '+200 $3.00', '+75 $1.00']; // lemon, sugar, ice, cups
    const btns = [...document.querySelectorAll('#restock-list button')];
    for (const w of want) {
      const b = btns.find((b) => b.textContent.replace(/\s+/g, ' ').includes(w));
      if (b) b.click();
    }
  });
  await new Promise((r) => setTimeout(r, 500));

  // Drive a day with REAL mouse clicks (these get blocked by overlays, unlike .click()).
  await page.click('#speed-4').catch(() => {});
  await page.click('#btn-open').catch((e) => pageErrors.push('OPEN click failed: ' + e));
  await new Promise(r => setTimeout(r, 9000)); // let the day run at 4x

  const during = await page.evaluate(() => ({
    clock: (document.getElementById('hud-clock')?.textContent || '').trim(),
    cash: (document.getElementById('hud-cash')?.textContent || '').trim(),
    modalVisible: !!document.querySelector('#modal-layer .modal-backdrop:not([hidden])'),
  }));
  ok('OPEN actually started the day (clock advanced past start, or report shown)',
    (during.clock && during.clock !== initial.hudClock) || during.modalVisible,
    `clock "${initial.hudClock}" -> "${during.clock}" reportVisible=${during.modalVisible}`);
  ok('no uncaught errors after running a day', pageErrors.length === 0, pageErrors.slice(0, 4).join(' | '));
  console.log(`      post-day: clock="${during.clock}" cash="${during.cash}" reportVisible=${during.modalVisible}`);
  await page.screenshot({ path: 'tools/smoke-day.png' });

  if (consoleErrors.length) console.log(`\n  console.error output (${consoleErrors.length}):\n    ` + consoleErrors.slice(0, 8).join('\n    '));
} finally {
  await browser.close();
}
console.log(`\n${fail === 0 ? '✅ SMOKE PASSED' : `❌ ${fail} SMOKE CHECK(S) FAILED`}  (screenshots: tools/smoke-morning.png, tools/smoke-day.png)\n`);
process.exit(fail === 0 ? 0 : 1);
