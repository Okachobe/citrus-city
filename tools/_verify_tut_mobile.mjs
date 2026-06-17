// _verify_tut_mobile.mjs — drives the first-run tutorial on a PHONE viewport to
// prove the Citrus Dock revealSection() bridge lifts the right bottom sheet under
// each anchored step (the highest-risk coupling: the no-Next Stock/Open steps
// hang if their control isn't on-screen). Run with the static server up.
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT || 8137;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) fail++; };

// click a tutorial callout button (welcome / Next) by visible text
const clickTutBtn = (page, src) => page.evaluate((s) => {
  const rx = new RegExp(s, 'i');
  const btn = [...document.querySelectorAll('#tutorial-layer button')].find((b) => rx.test(b.textContent || ''));
  if (btn) { btn.click(); return true; }
  return false;
}, src);

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=390,844'],
});
const errs = [];
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844 });
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console:' + m.text()); });

  // Fresh game + force the tour.
  await page.goto(`${BASE}/?reset=1&tutorial=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(4500);

  // dismiss difficulty picker if present (pick Normal)
  await page.evaluate(() => {
    const m = document.querySelector('#modal-layer .modal-difficulty:not([hidden])');
    if (!m) return;
    for (const b of m.querySelectorAll('button')) {
      const row = b.closest('.shop-item') || b.parentElement;
      const label = (row?.querySelector('.shop-name')?.textContent || row?.textContent || '');
      if (/\bnormal\b/i.test(label) && !/easy|hard/i.test(label)) { b.click(); return; }
    }
  });
  await sleep(1200);

  // Welcome card → start the tour
  const started = await clickTutBtn(page, 'show me|ropes|start');
  ok('mobile: welcome card shown + started tour', started);
  await sleep(700);

  // Recipe step: the recipe sheet must be revealed (mounted + on-screen)
  const recipeVis = await page.evaluate(() => {
    const r = document.getElementById('recipe-lemons');
    if (!r) return false;
    const b = r.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && b.bottom > 0 && b.top < window.innerHeight;
  });
  ok('mobile: Recipe step reveals the recipe sheet on-screen', recipeVis);
  await page.screenshot({ path: 'tools/_tut_shots/m1-recipe.png' });
  await clickTutBtn(page, 'next');
  await sleep(700);

  // Price step
  const priceVis = await page.evaluate(() => {
    const r = document.getElementById('price-input');
    if (!r) return false;
    const b = r.getBoundingClientRect();
    return b.width > 0 && b.bottom > 0 && b.top < window.innerHeight;
  });
  ok('mobile: Price step reveals the price sheet on-screen', priceVis);
  await clickTutBtn(page, 'next');
  await sleep(800);

  // Stock step (NO Next): the lemon tier button must be on-screen + the spotlight
  // hole must sit over it (the element at its centre is the button, not a scrim).
  const stock = await page.evaluate(() => {
    const sel = '#restock-list .restock-btn[data-bulk-key="lemon"]';
    const btn = document.querySelector(sel);
    if (!btn) return { found: false };
    const b = btn.getBoundingClientRect();
    const onScreen = b.width > 0 && b.height > 0 && b.top >= 0 && b.bottom <= window.innerHeight;
    const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
    const top = document.elementFromPoint(cx, cy);
    const hit = !!btn.contains(top) || btn === top;
    return { found: true, onScreen, hit, topTag: top?.tagName, topCls: top?.className?.toString?.().slice(0, 40) };
  });
  ok('mobile: Stock step — lemon button found', stock.found);
  ok('mobile: Stock step — lemon button fully on-screen', stock.found && stock.onScreen, JSON.stringify(stock));
  ok('mobile: Stock step — spotlight hole exposes the button (clickable)', stock.found && stock.hit, JSON.stringify(stock));
  await page.screenshot({ path: 'tools/_tut_shots/m2-stock.png' });

  // real-click the spotlit lemon button → should advance the no-Next step
  await page.evaluate(() => document.querySelector('#restock-list .restock-btn[data-bulk-key="lemon"]')?.click());
  await sleep(700);
  const advanced = await page.evaluate(() => {
    // after buying lemons the tour moves to the sugar sub-step
    const sugar = document.querySelector('#restock-list .restock-btn[data-bulk-key="sugar"]');
    const b = sugar?.getBoundingClientRect();
    const cx = b ? b.left + b.width / 2 : 0, cy = b ? b.top + b.height / 2 : 0;
    const top = b ? document.elementFromPoint(cx, cy) : null;
    return { hasSugarBtn: !!sugar, sugarHit: !!(sugar && (sugar.contains(top) || sugar === top)) };
  });
  ok('mobile: buying lemons advances to the next stock sub-step', advanced.hasSugarBtn && advanced.sugarHit, JSON.stringify(advanced));

  ok('mobile: zero console/page errors', errs.length === 0, errs.slice(0, 4).join(' | '));
} finally {
  await browser.close();
}
console.log(`\n${fail === 0 ? '✅ MOBILE TUTORIAL PASSED' : `❌ ${fail} CHECK(S) FAILED`}  (shots: tools/_tut_shots/m1-recipe.png, m2-stock.png)`);
process.exit(fail === 0 ? 0 : 1);
