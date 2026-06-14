// save-continue.mjs — end-to-end verification of the iter2 localStorage save/
// continue flow (CONTRACT §12.1/§12.2/§12.7) in headless Chrome.
//
// Assumes the static server is ALREADY running on PORT (same as smoke/playthrough;
// `npm start` in another terminal). Run: node tools/save-continue.mjs
//
// Flow:
//   (a) /?reset=1 -> play one FULL fast day -> NEXT DAY -> assert Day 2.
//   (b) read localStorage 'lst.save' -> assert it JSON-parses with day>=2.
//   (c) reload WITHOUT reset -> assert a Continue start-modal appears -> click it
//       -> assert HUD shows the resumed day & non-zero cash -> screenshot.
//   (d) reload again -> click New Game -> assert HUD resets to Day 1.
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT || 8137;
const CHROME = process.env.CHROME ||
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = `http://127.0.0.1:${PORT}`;

const pageErrors = [];
let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) fail++; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Exact launch args from smoke.mjs (SwiftShader headless WebGL).
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-gpu-blocklist',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--window-size=1280,800'],
});

// --- small DOM helpers shared by all phases --------------------------------
const hudDay = (page) => page.evaluate(() => (document.getElementById('hud-day')?.textContent || '').trim());
const hudCash = (page) => page.evaluate(() => (document.getElementById('hud-cash')?.textContent || '').trim());
// A modal is "up" when a non-hidden backdrop is in #modal-layer (same selector
// the report/shop/start modals share — see Modals.js).
const modalUp = (page) =>
  page.evaluate(() => !!document.querySelector('#modal-layer .modal-backdrop:not([hidden])'));
// Click the (first) button inside the visible modal whose label matches `re`.
// Returns true if a matching button was found and clicked.
const clickModalBtn = (page, reSource) =>
  page.evaluate((src) => {
    const re = new RegExp(src, 'i');
    const m = document.querySelector('#modal-layer .modal-backdrop:not([hidden])');
    const b = [...(m?.querySelectorAll('button') || [])].find((b) => re.test(b.textContent));
    if (b) { b.click(); return true; }
    return false;
  }, reSource);

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  // =========================================================================
  // (a) Fresh start (?reset=1) -> play one full fast day -> NEXT DAY -> Day 2.
  // =========================================================================
  await page.goto(`${BASE}/?reset=1&tutorial=0&difficulty=normal`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(4500); // CDN module graph + a few render frames

  const day1 = await hudDay(page);
  ok('fresh boot shows Day 1 (reset wiped any save)', /\b1\b/.test(day1), `day="${day1}"`);

  // Optionally buy restock by clicking buttons in #restock-list (unique labels,
  // same approach as playthrough.mjs). Skip silently if the buttons aren't there.
  const bought = await page.evaluate(() => {
    const want = ['+24 $7.20', '+20 $7.00', '+200 $3.00', '+75 $1.00']; // lemon, sugar, ice, cups
    const btns = [...document.querySelectorAll('#restock-list button')];
    let n = 0;
    for (const w of want) {
      const b = btns.find((b) => b.textContent.replace(/\s+/g, ' ').includes(w));
      if (b) { b.click(); n++; }
    }
    return n;
  });
  ok('bought day-1 restock tiers', bought > 0, `${bought} tiers clicked`);

  // Open at 4x and let a full day run; poll for the report modal.
  await page.click('#speed-4').catch(() => {});
  await page.click('#btn-open').catch((e) => pageErrors.push('open: ' + e));
  let reportUp = false;
  for (let i = 0; i < 60 && !reportUp; i++) {
    await sleep(1000);
    reportUp = await modalUp(page);
  }
  ok('end-of-day report modal appeared', reportUp);

  // Click NEXT DAY -> morning of day 2.
  const advanced = await clickModalBtn(page, 'next day');
  await sleep(900);
  const day2 = await hudDay(page);
  ok('NEXT DAY advanced HUD to Day 2', advanced && /\b2\b/.test(day2), `day="${day2}"`);

  // =========================================================================
  // (b) The autosave (DAY_START/DAY_END) must have written a parseable save.
  // =========================================================================
  const saveProbe = await page.evaluate(() => {
    try {
      const raw = localStorage.getItem('lst.save');
      if (!raw) return { present: false };
      const parsed = JSON.parse(raw);
      return { present: true, day: parsed.day, phase: parsed.phase, cash: parsed.cash, v: parsed.v };
    } catch (e) {
      return { present: false, error: String(e) };
    }
  });
  ok('localStorage lst.save is present and JSON-parses', saveProbe.present, saveProbe.error || '');
  ok('saved snapshot has day>=2', Number(saveProbe.day) >= 2,
    `day=${saveProbe.day} phase=${saveProbe.phase} v=${saveProbe.v} cash=${saveProbe.cash}`);

  // =========================================================================
  // (c) Reload WITHOUT reset -> Continue modal -> resume -> HUD consistent.
  // NOTE: we navigate to the CLEAN "/" (not page.reload()) on purpose — reload
  // re-uses the current URL, which still carries ?reset=1 from (a) and would wipe
  // the save we are trying to resume. "/" with no query keeps the save intact.
  // =========================================================================
  await page.goto(`${BASE}/?tutorial=0&difficulty=normal`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(4500);

  let startUp = false;
  for (let i = 0; i < 8 && !startUp; i++) { startUp = await modalUp(page); if (!startUp) await sleep(500); }
  ok('start modal appears for a returning player', startUp);

  const hasContinue = await page.evaluate(() => {
    const m = document.querySelector('#modal-layer .modal-backdrop:not([hidden])');
    return [...(m?.querySelectorAll('button') || [])].some((b) => /continue/i.test(b.textContent));
  });
  ok('start modal offers a Continue button', hasContinue);

  const clickedContinue = await clickModalBtn(page, 'continue');
  await sleep(1200);
  const resumeDay = await hudDay(page);
  const resumeCash = await hudCash(page);
  // The save was captured at Day 2 MORNING (phase MORNING re-enters that morning),
  // so the resumed HUD should show the saved day (>=2) and a non-zero/consistent cash.
  ok('Continue resumed the saved day (>=2)', clickedContinue && /\b([2-9]|\d{2,})\b/.test(resumeDay),
    `day="${resumeDay}"`);
  ok('resumed HUD cash is present and non-empty', /\d/.test(resumeCash), `cash="${resumeCash}"`);
  // Cross-check the HUD day against the persisted snapshot's resume day.
  const expectDay = saveProbe.phase === 'REPORT' ? Number(saveProbe.day) + 1 : Number(saveProbe.day);
  ok('resumed HUD day matches the snapshot resume day',
    new RegExp(`\\b${expectDay}\\b`).test(resumeDay), `expected ${expectDay}, hud="${resumeDay}"`);

  await page.screenshot({ path: 'tools/save-continue.png' });

  // =========================================================================
  // (d) Reload again (clean "/") -> New Game -> save wiped -> HUD back to Day 1.
  // (After Continue resumed at Day 2 MORNING, the autosave on DAY_START rewrote
  // the save, so a continuable save still exists and the start modal reappears.)
  // =========================================================================
  await page.goto(`${BASE}/?tutorial=0&difficulty=normal`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(4500);

  let startUp2 = false;
  for (let i = 0; i < 8 && !startUp2; i++) { startUp2 = await modalUp(page); if (!startUp2) await sleep(500); }
  ok('start modal appears again on the next reload', startUp2);

  const clickedNew = await clickModalBtn(page, 'new game');
  await sleep(1000);
  const newDay = await hudDay(page);
  ok('New Game reset HUD to Day 1', clickedNew && /\b1\b/.test(newDay), `day="${newDay}"`);
  const wiped = await page.evaluate(() => {
    try {
      const raw = localStorage.getItem('lst.save');
      if (!raw) return true; // removed entirely
      // Or a fresh day-1 save (autosave on the new DAY_START) — both acceptable.
      return JSON.parse(raw).day === 1;
    } catch (e) { return true; }
  });
  ok('New Game cleared/reset the saved game', wiped);

  ok('no uncaught page errors across the whole save/continue flow',
    pageErrors.length === 0, pageErrors.slice(0, 4).join(' | '));
} finally {
  await browser.close();
}

console.log(`\npageerror count: ${pageErrors.length}`);
console.log(`${fail === 0 ? '✅ SAVE/CONTINUE PASSED' : `❌ ${fail} SAVE/CONTINUE CHECK(S) FAILED`}  (screenshot: tools/save-continue.png)\n`);
process.exit(fail === 0 ? 0 : 1);
