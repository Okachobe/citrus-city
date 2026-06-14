// playthrough.mjs — full-loop verification: buy stock -> open -> run a whole day
// -> confirm the end-of-day REPORT modal -> NEXT DAY -> open the SHOP modal.
// Screenshots each modal so the freshly-fixed Modals.js/ui.css can be eyeballed.
// Run (server on PORT): node tools/playthrough.mjs
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT || 8137;
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const pageErrors = [];
let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) fail++; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,800'],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  page.on('pageerror', e => pageErrors.push(String(e)));
  // difficulty=normal skips the New-Game difficulty picker; tutorial=0 suppresses
  // the first-run tour so the restock/open flow below isn't intercepted.
  await page.goto(`http://127.0.0.1:${PORT}/?difficulty=normal&tutorial=0`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(4000);

  // 1) Buy a sensible Day-1 stock by clicking restock buttons (unique labels).
  const bought = await page.evaluate(() => {
    const want = ['+24 $7.20', '+20 $7.00', '+200 $3.00', '+75 $1.00']; // lemon, sugar, ice, cups
    const btns = [...document.querySelectorAll('#restock-list button')];
    let n = 0;
    for (const w of want) {
      const b = btns.find(b => b.textContent.replace(/\s+/g, ' ').includes(w));
      if (b) { b.click(); n++; }
    }
    return { clicked: n, cash: (document.getElementById('hud-cash')?.textContent || '').trim() };
  });
  ok('clicked 4 restock tiers', bought.clicked === 4, `cash now ${bought.cash}`);

  // 2) Open the stand at 4x and let a FULL day run; poll for the report modal.
  await page.click('#speed-4').catch(() => {});
  await page.click('#btn-open').catch(e => pageErrors.push('open: ' + e));
  let reportUp = false;
  for (let i = 0; i < 60 && !reportUp; i++) {
    await sleep(1000);
    reportUp = await page.evaluate(() => !!document.querySelector('#modal-layer .modal-backdrop:not([hidden])'));
  }
  ok('end-of-day report modal appeared', reportUp);
  await page.screenshot({ path: 'tools/play-report.png' });

  const report = await page.evaluate(() => {
    const m = document.querySelector('#modal-layer .modal-backdrop:not([hidden])');
    return { text: (m?.innerText || '').replace(/\s+/g, ' ').slice(0, 400), hasNextDay: !![...(m?.querySelectorAll('button') || [])].find(b => /next day/i.test(b.textContent)) };
  });
  console.log('      report says:', report.text);
  ok('report shows sold/revenue/profit content', /sold|revenue|profit|glass/i.test(report.text));
  ok('report has a NEXT DAY button', report.hasNextDay);

  // 3) NEXT DAY -> back to morning of day 2.
  const advanced = await page.evaluate(() => {
    const m = document.querySelector('#modal-layer .modal-backdrop:not([hidden])');
    const b = [...(m?.querySelectorAll('button') || [])].find(b => /next day/i.test(b.textContent));
    if (b) { b.click(); return true; } return false;
  });
  await sleep(800);
  const day2 = await page.evaluate(() => (document.getElementById('hud-day')?.textContent || '').trim());
  ok('NEXT DAY advanced to Day 2', advanced && /2/.test(day2), `day="${day2}"`);

  // 4) Open the Shop modal and confirm upgrades render.
  await page.click('#btn-shop').catch(e => pageErrors.push('shop: ' + e));
  await sleep(700);
  const shop = await page.evaluate(() => {
    const m = document.querySelector('#modal-layer .modal-backdrop:not([hidden])');
    return { open: !!m, text: (m?.innerText || '').replace(/\s+/g, ' ').slice(0, 300) };
  });
  ok('shop modal opened', shop.open);
  ok('shop lists upgrades/locations', /juicer|register|fridge|stand|downtown|suburbs|ice-?o-?matic|upgrade|relocat/i.test(shop.text), shop.text.slice(0, 120));
  await page.screenshot({ path: 'tools/play-shop.png' });

  ok('no uncaught errors during full playthrough', pageErrors.length === 0, pageErrors.slice(0, 4).join(' | '));
} finally {
  await browser.close();
}
console.log(`\n${fail === 0 ? '✅ PLAYTHROUGH PASSED' : `❌ ${fail} PLAYTHROUGH CHECK(S) FAILED`}  (screenshots: tools/play-report.png, tools/play-shop.png)\n`);
process.exit(fail === 0 ? 0 : 1);
