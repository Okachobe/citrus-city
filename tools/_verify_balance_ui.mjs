// _verify_balance_ui.mjs — visual + behavioral check of the 2026-06 balance/UX
// pass: the New-Game difficulty picker, Fahrenheit HUD, the ice-insight line,
// and the clickable "?" info tooltips. Screenshots each so they can be eyeballed.
// Run with the static server up on PORT: node tools/_verify_balance_ui.mjs
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT || 8137;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const errs = [];
let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) fail++; };

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1320,860'],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1320, height: 860 });
  page.on('pageerror', e => errs.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errs.push('console:' + m.text()); });

  // Brand-new player (reset wipes save) WITHOUT the difficulty hook -> the picker
  // should appear. tutorial=0 keeps the first-run tour out of the shot.
  await page.goto(`${BASE}/?reset=1&tutorial=0`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(4500);

  const diff = await page.evaluate(() => {
    const m = document.querySelector('#modal-layer .modal-difficulty:not([hidden])');
    const txt = (m?.innerText || '').replace(/\s+/g, ' ');
    return { open: !!m, hasAll: /easy/i.test(txt) && /normal/i.test(txt) && /hard/i.test(txt), txt: txt.slice(0, 200) };
  });
  ok('difficulty picker appears for a new game', diff.open);
  ok('picker offers Easy / Normal / Hard', diff.hasAll, diff.txt);
  await page.screenshot({ path: 'tools/vshot-difficulty.png' });

  // Pick Normal precisely: iterate the row elements that DIRECTLY contain a
  // button (a row, not the whole list container) and match the visible label.
  const picked = await page.evaluate(() => {
    const m = document.querySelector('#modal-layer .modal-difficulty:not([hidden])');
    const btns = [...(m?.querySelectorAll('button') || [])];
    for (const b of btns) {
      // the row is the button's parent chain up to the first element whose text
      // names a single difficulty; use the closest .shop-item if present.
      const row = b.closest('.shop-item') || b.parentElement;
      const label = (row?.querySelector('.shop-name')?.textContent || row?.textContent || '');
      if (/\bnormal\b/i.test(label) && !/easy|hard/i.test(label)) { b.click(); return true; }
    }
    return false;
  });
  ok('clicked the Normal difficulty', picked);
  await sleep(1500);

  // HUD temperature should now read Fahrenheit, the picker gone, and the chosen
  // mode's starting cash ($25 for Normal) reflected on the HUD.
  const hud = await page.evaluate(() => ({
    temp: (document.getElementById('hud-temp')?.textContent || '').trim(),
    cash: (document.getElementById('hud-cash')?.textContent || '').trim(),
    pickerGone: !document.querySelector('#modal-layer .modal-difficulty:not([hidden])'),
  }));
  ok('difficulty picker closed after choosing', hud.pickerGone);
  ok('HUD temperature is in Fahrenheit (°F)', /°F/.test(hud.temp), `temp="${hud.temp}"`);
  ok('Normal start cash applied ($25.00)', hud.cash === '$25.00', `cash="${hud.cash}"`);

  // Buy a pile of ice so the over-buy warning fires, then read the ice note.
  await page.evaluate(() => {
    // New restock UI: one Buy button + an amount <select> per ingredient.
    const buy = (k) => document.querySelector(`#restock-list .restock-btn[data-bulk-key="${k}"]`)?.click();
    // recommended-default amounts of lemon/sugar/cups so the stand can serve something
    buy('lemon'); buy('sugar'); buy('cup');
    // ice: switch the dropdown to the biggest tier (500) then buy → trips the surplus warning
    const iceSel = document.querySelector('#restock-list .restock-amount[aria-label="Ice amount to buy"]');
    if (iceSel) { iceSel.value = '2'; iceSel.dispatchEvent(new Event('change', { bubbles: true })); }
    buy('ice');
  });
  await sleep(600);
  const ice = await page.evaluate(() => {
    const n = document.getElementById('ice-note');
    return { present: !!n, hidden: n?.hidden, warn: n?.className.includes('ice-note--warn'), text: (n?.textContent || '').trim() };
  });
  ok('ice-insight line is present & visible', ice.present && !ice.hidden, ice.text);
  ok('ice over-buy warning fires after buying 500 ice', ice.warn, ice.text);

  // Info tooltips: count the "?" buttons and open one.
  const tips = await page.evaluate(() => document.querySelectorAll('.info-tip-btn').length);
  ok('info "?" tips are wired into the panel', tips >= 4, `found ${tips}`);
  await page.screenshot({ path: 'tools/vshot-panel.png' });

  const popOpen = await page.evaluate(() => {
    // open the staff (cashier) tip if findable, else the first tip
    const btns = [...document.querySelectorAll('.info-tip-btn')];
    const cashier = btns.find(b => /cashier/i.test(b.getAttribute('aria-label') || ''));
    (cashier || btns[0])?.click();
    const pop = document.querySelector('.info-pop');
    return { visible: pop && !pop.hidden, text: (pop?.innerText || '').replace(/\s+/g, ' ').slice(0, 160) };
  });
  await sleep(300);
  ok('clicking a "?" opens the info popover', popOpen.visible, popOpen.text);
  await page.screenshot({ path: 'tools/vshot-tooltip.png' });

  ok('no uncaught/console errors during the run', errs.length === 0, errs.slice(0, 5).join(' | '));
} finally {
  await browser.close();
}
console.log(`\n${fail === 0 ? '✅ UI VERIFY PASSED' : `❌ ${fail} UI CHECK(S) FAILED`}  (shots: tools/vshot-difficulty.png, vshot-panel.png, vshot-tooltip.png)`);
process.exit(fail === 0 ? 0 : 1);
