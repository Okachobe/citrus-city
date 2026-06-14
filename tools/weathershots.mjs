// weathershots.mjs — capture the scene under each weather via the ?weather dev
// hook so the weather-visual fix can be eyeballed. Run (server up): node tools/weathershots.mjs
import puppeteer from 'puppeteer-core';
const PORT = process.env.PORT || 8137;
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const CASES = [
  { key: 'SUNNY', temp: 26 }, { key: 'CLOUDY', temp: 20 },
  { key: 'RAIN', temp: 14 }, { key: 'STORM', temp: 12 },
];
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,800'],
});
try {
  for (const c of CASES) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    await page.goto(`http://127.0.0.1:${PORT}/?weather=${c.key}&temp=${c.temp}&difficulty=normal&tutorial=0`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(3500);
    const seen = await page.evaluate(() => ({ w: (document.getElementById('hud-weather')?.textContent || '').trim(), t: (document.getElementById('hud-temp')?.textContent || '').trim() }));
    await page.screenshot({ path: `tools/weather-${c.key}.png` });
    console.log(`${c.key}: hud="${seen.w} ${seen.t}" errors=${errs.length}`);
    await page.close();
  }
} finally { await browser.close(); }
console.log('\nscreenshots: tools/weather-SUNNY.png CLOUDY RAIN STORM\n');
