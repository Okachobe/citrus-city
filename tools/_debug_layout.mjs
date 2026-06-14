import puppeteer from 'puppeteer-core';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,800'],
});

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
await page.goto('http://127.0.0.1:8137/?reset=1', { waitUntil: 'domcontentloaded', timeout: 30000 });
await new Promise(r => setTimeout(r, 5000));

// Advance to stock-up step: ropes -> recipe next -> price next
await page.evaluate(() => {
  const layer = document.getElementById('tutorial-layer');
  const card = layer && layer.querySelector('.tut-callout.tut-card');
  const btn = card && [...card.querySelectorAll('button')].find(b => /show me the ropes/i.test(b.textContent));
  if (btn) btn.click();
});
await new Promise(r => setTimeout(r, 600));
await page.evaluate(() => {
  const layer = document.getElementById('tutorial-layer');
  const callout = layer && layer.querySelector('.tut-callout--anchored');
  const nextBtn = callout && [...callout.querySelectorAll('button')].find(b => /^next$/i.test(b.textContent.trim()));
  if (nextBtn) nextBtn.click();
});
await new Promise(r => setTimeout(r, 400));
await page.evaluate(() => {
  const layer = document.getElementById('tutorial-layer');
  const callout = layer && layer.querySelector('.tut-callout--anchored');
  const nextBtn = callout && [...callout.querySelectorAll('button')].find(b => /^next$/i.test(b.textContent.trim()));
  if (nextBtn) nextBtn.click();
});
await new Promise(r => setTimeout(r, 600));

const info = await page.evaluate(() => {
  const panel = document.getElementById('side-panel');
  const scroll = document.querySelector('.panel-scroll');
  const openSec = document.querySelector('.panel-open');
  const lemonBtn = document.querySelector('#restock-list .restock-btn[data-bulk-key="lemon"][data-tier-index="1"]');
  const btnOpen = document.getElementById('btn-open');

  const r = el => el ? { top: Math.round(el.getBoundingClientRect().top), bottom: Math.round(el.getBoundingClientRect().bottom), left: Math.round(el.getBoundingClientRect().left), right: Math.round(el.getBoundingClientRect().right), scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, offsetHeight: el.offsetHeight } : null;

  const cs = el => el ? { overflow: getComputedStyle(el).overflow, overflowY: getComputedStyle(el).overflowY, display: getComputedStyle(el).display, flexDir: getComputedStyle(el).flexDirection, height: getComputedStyle(el).height, position: getComputedStyle(el).position } : null;

  return {
    panel: r(panel),
    panelCS: cs(panel),
    scroll: r(scroll),
    scrollCS: cs(scroll),
    openSec: r(openSec),
    openSecCS: cs(openSec),
    lemonBtn: r(lemonBtn),
    btnOpen: r(btnOpen),
    topEl1004_747: (() => { const el = document.elementFromPoint(1004, 747); return el ? { tag: el.tagName, id: el.id, cls: el.className } : null; })(),
  };
});

console.log(JSON.stringify(info, null, 2));
await browser.close();
