// _verify_responsive.mjs — visual + structural check of the Citrus Dock mobile
// redesign across phone / tablet / desktop viewports. For each size it lands a
// fresh game in MORNING, opens a sheet, stocks up, captures a modal, then OPENs
// the stand — screenshotting each state and asserting the relocated DOM contract
// still resolves. Run with the static server up on PORT:
//   node tools/serve.mjs &      (or PORT=8137 node tools/serve.mjs)
//   node tools/_verify_responsive.mjs
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT || 8137;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) fail++; };

const VIEWPORTS = [
  { name: 'iphone', w: 390, h: 844, desktop: false },
  { name: 'tablet', w: 768, h: 1024, desktop: false },
  { name: 'desktop', w: 1440, h: 900, desktop: true },
];

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1440,900'],
});

try {
  for (const vp of VIEWPORTS) {
    const tag = vp.name;
    const errs = [];
    const page = await browser.newPage();
    await page.setViewport({ width: vp.w, height: vp.h }); // BEFORE goto
    page.on('pageerror', (e) => errs.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errs.push('console:' + m.text()); });

    // Fresh new game (reset wipes save → difficulty picker), no tutorial in shots.
    await page.goto(`${BASE}/?reset=1&tutorial=0`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(4500);

    // Dismiss the difficulty picker (pick Normal) if it's up.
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

    // ---- structural assertions (the relocated DOM contract) ----
    const dom = await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      const inside = (childSel, parentSel) => {
        const c = q(childSel); const p = q(parentSel);
        return !!(c && p && p.contains(c));
      };
      return {
        rail: !!q('#control-rail'),
        pills: document.querySelectorAll('#cmd-dock .cc-pill').length,
        footerHasOpen: inside('#btn-open', '#cmd-footer'),
        footerHasCapacity: inside('#capacity-readout', '#cmd-footer'),
        footerHasMeters: inside('.hud-meters', '#cmd-footer'),
        footerHasPitcher: inside('#hud-pitcher', '#cmd-footer'),
        floatHasSpeed: inside('#speed-1', '#float-controls'),
        floatHasShop: inside('#btn-shop', '#float-controls'),
        floatHasMute: inside('#btn-mute', '#float-controls'),
        sidePanelRetired: !!q('#side-panel.cc-retired'),
        bodyDesktop: document.body.classList.contains('cc-desktop'),
        bodyMobile: document.body.classList.contains('cc-mobile'),
        recipeInRail: !!q('#recipe-lemons'),       // still queryable after relocation
        restockInRail: !!q('#restock-list .restock-btn'),
        tickerFloating: !!q('#hud-ticker.cc-ticker'),
      };
    });
    ok(`[${tag}] #control-rail built`, dom.rail);
    ok(`[${tag}] dock has 2 page pills (Setup, Marketing)`, dom.pills === 2, `found ${dom.pills}`);
    ok(`[${tag}] #btn-open lives in the always-visible footer`, dom.footerHasOpen);
    ok(`[${tag}] #capacity-readout in footer`, dom.footerHasCapacity);
    ok(`[${tag}] meters relocated to footer`, dom.footerHasMeters);
    ok(`[${tag}] pitcher gauge relocated to footer`, dom.footerHasPitcher);
    ok(`[${tag}] speed/shop/mute in float cluster`, dom.floatHasSpeed && dom.floatHasShop && dom.floatHasMute);
    ok(`[${tag}] old side-panel retired`, dom.sidePanelRetired);
    ok(`[${tag}] correct mode class`, vp.desktop ? dom.bodyDesktop : dom.bodyMobile, `desktop=${dom.bodyDesktop} mobile=${dom.bodyMobile}`);
    ok(`[${tag}] recipe + restock controls still queryable`, dom.recipeInRail && dom.restockInRail);
    ok(`[${tag}] milestone ticker is a floating toast`, dom.tickerFloating);

    await page.screenshot({ path: `tools/resp-${tag}-morning.png` });

    // ---- canvas keeps OrbitControls: with NO sheet open, a point in the diorama
    // must hit-test to the canvas (pointer-events:none lets clicks fall through). --
    const canvasReachable = await page.evaluate(() => {
      const x = Math.round(window.innerWidth * 0.35);
      const y = Math.round(window.innerHeight * 0.45);
      const elx = document.elementFromPoint(x, y);
      return { tag: elx?.tagName, id: elx?.id, isCanvas: elx?.id === 'app-canvas' };
    });
    ok(`[${tag}] diorama center stays interactive (canvas hit, not blanketed)`, canvasReachable.isCanvas, JSON.stringify(canvasReachable));

    // ---- top-right controls: ☰ hamburger on phone, inline on desktop ----
    const opacity = (id) => page.evaluate((i) => {
      const el = document.getElementById(i);
      return el ? { disp: getComputedStyle(el).display, op: parseFloat(getComputedStyle(el).opacity) } : null;
    }, id);
    if (vp.desktop) {
      const tog = await opacity('float-toggle');
      const menu = await opacity('float-menu');
      ok(`[${tag}] ☰ hidden on desktop; controls inline`, tog?.disp === 'none' && menu?.op > 0.5, JSON.stringify({ tog, menu }));
      // collapse caret: visible and fully clear of the dock tabs (the prior bug)
      const caret = await page.evaluate(() => {
        const c = document.querySelector('.cc-collapse'); const dk = document.getElementById('cmd-dock');
        if (!c || !dk) return null;
        const cr = c.getBoundingClientRect(), dr = dk.getBoundingClientRect();
        return { shown: getComputedStyle(c).display !== 'none', clearOfTabs: cr.right <= dr.left + 1, cr: [Math.round(cr.left), Math.round(cr.right)], dl: Math.round(dr.left) };
      });
      ok(`[${tag}] collapse caret visible + clear of the tabs`, caret?.shown && caret?.clearOfTabs, JSON.stringify(caret));
      await page.evaluate(() => document.querySelector('.cc-collapse')?.click());
      await sleep(300);
      await page.screenshot({ path: `tools/resp-${tag}-collapsed.png` });
      await page.evaluate(() => document.querySelector('.cc-collapse')?.click()); // expand back
      await sleep(200);
    } else {
      const togBefore = await opacity('float-toggle');
      const menuBefore = await opacity('float-menu');
      ok(`[${tag}] ☰ shown + controls menu collapsed by default`, togBefore?.disp !== 'none' && menuBefore?.op < 0.5, JSON.stringify({ togBefore, menuBefore }));
      await page.evaluate(() => document.getElementById('float-toggle')?.click());
      await sleep(250);
      const menuAfter = await opacity('float-menu');
      ok(`[${tag}] ☰ opens the controls menu`, menuAfter?.op > 0.5, JSON.stringify(menuAfter));
      await page.screenshot({ path: `tools/resp-${tag}-floatmenu.png` });
      await page.evaluate(() => document.getElementById('float-toggle')?.click()); // close
      await sleep(200);
    }

    // ---- open the Setup page (recipe+price+stock; already shown on desktop) ----
    await page.evaluate(() => document.querySelector('#cmd-dock .cc-pill[data-page="setup"]')?.click());
    await sleep(450);
    const setupShown = await page.evaluate(() => {
      const body = document.getElementById('sheet-body');
      const has = (c) => !!body?.querySelector(c);
      const r = document.querySelector('#recipe-lemons');
      const box = r?.getBoundingClientRect();
      return {
        recipeVisible: !!box && box.width > 0 && box.height > 0 && box.top < window.innerHeight && box.bottom > 0,
        combined: has('.panel-recipe') && has('.panel-price') && has('.panel-restock'),
      };
    });
    ok(`[${tag}] Setup page combines Recipe + Price + Stock`, setupShown.combined, JSON.stringify(setupShown));
    ok(`[${tag}] Recipe controls visible on the Setup page`, setupShown.recipeVisible);
    await page.screenshot({ path: `tools/resp-${tag}-sheet.png` });

    // switching to Marketing must swap the mounted sections (no stacking): the
    // sheet body should now hold ops and NOT recipe/price/restock.
    await page.evaluate(() => document.querySelector('#cmd-dock .cc-pill[data-page="marketing"]')?.click());
    await sleep(350);
    const swapped = await page.evaluate(() => {
      const body = document.getElementById('sheet-body');
      const has = (c) => !!body?.querySelector(c);
      return { hasOps: has('.panel-ops'), leftoverSetup: has('.panel-recipe') || has('.panel-price') || has('.panel-restock') };
    });
    ok(`[${tag}] switching to Marketing swaps pages cleanly (no stacking)`, swapped.hasOps && !swapped.leftoverSetup, JSON.stringify(swapped));
    // back to Setup for the stock-buy step below
    await page.evaluate(() => document.querySelector('#cmd-dock .cc-pill[data-page="setup"]')?.click());
    await sleep(300);

    // on phone an open sheet raises the scrim over the diorama (focus); on desktop
    // there is no scrim (the rail is docked, scene stays fully interactive).
    const scrim = await page.evaluate(() => {
      const x = Math.round(window.innerWidth * 0.35);
      const y = Math.round(window.innerHeight * 0.40);
      const elx = document.elementFromPoint(x, y);
      const s = document.getElementById('sheet-scrim');
      return { hit: elx?.id || elx?.className?.toString?.().slice(0, 30), scrimShown: !!(s && !s.hidden) };
    });
    if (vp.desktop) {
      ok(`[${tag}] desktop: no scrim — scene stays interactive with the rail open`, !scrim.scrimShown, JSON.stringify(scrim));
    } else {
      ok(`[${tag}] phone: open sheet raises the scrim`, scrim.scrimShown, JSON.stringify(scrim));
    }

    // ---- stock up so Open enables (Setup page is open; buy each ingredient via
    // its single Buy button — the amount <select> defaults to the recommended tier)
    await page.evaluate(() => {
      const byKey = (k) => document.querySelector(`#restock-list .restock-btn[data-bulk-key="${k}"]`);
      for (const k of ['lemon', 'sugar', 'ice', 'cup']) byKey(k)?.click();
    });
    await sleep(500);
    const canOpen = await page.evaluate(() => {
      const b = document.getElementById('btn-open');
      return { disabled: !!b?.disabled, cap: (document.getElementById('capacity-readout')?.textContent || '').trim() };
    });
    ok(`[${tag}] Open enabled after stocking up`, !canOpen.disabled, canOpen.cap);

    // ---- shop modal renders within the viewport ----
    await page.evaluate(() => document.getElementById('btn-shop')?.click());
    await sleep(450);
    const modal = await page.evaluate(() => {
      const m = document.querySelector('#modal-layer .modal-backdrop:not([hidden]) .modal') || document.querySelector('#modal-layer .modal');
      if (!m) return { open: false };
      const b = m.getBoundingClientRect();
      return { open: true, w: Math.round(b.width), right: Math.round(b.right), overflowR: b.right > window.innerWidth + 1, overflowL: b.left < -1 };
    });
    ok(`[${tag}] shop modal opens`, modal.open);
    ok(`[${tag}] modal fits viewport width`, modal.open && !modal.overflowR && !modal.overflowL, JSON.stringify(modal));
    await page.screenshot({ path: `tools/resp-${tag}-modal.png` });

    // close the modal: Modals' close is a .modal-close (✕) button — backdrop/Esc
    // don't dismiss it, so target that (fall back to any ✕/close-text button).
    await page.evaluate(() => {
      const m = document.querySelector('#modal-layer .modal-backdrop:not([hidden])');
      if (!m) return;
      const btn = m.querySelector('.modal-close')
        || [...m.querySelectorAll('button')].find((b) => /✕|×|close|done|back|got it|continue/i.test(b.textContent || ''));
      btn?.click();
    });
    await sleep(350);
    const modalClosed = await page.evaluate(() => !document.querySelector('#modal-layer .modal-backdrop:not([hidden])'));
    ok(`[${tag}] shop modal closes via ✕`, modalClosed);

    // ---- OPEN the stand → running-day layout (dock hides on phone; syncPhase
    // closes any open sheet automatically) ----
    await page.evaluate(() => document.getElementById('btn-open')?.click());
    await sleep(1600);
    const open = await page.evaluate(() => ({
      phase: window.__cc_phase || null,
      running: document.body.classList.contains('cc-running'),
      footerOpenPhase: !!document.querySelector('#cmd-footer.phase-open'),
    }));
    ok(`[${tag}] entered OPEN (footer live-read mode)`, open.running && open.footerOpenPhase, JSON.stringify(open));
    await page.screenshot({ path: `tools/resp-${tag}-open.png` });

    ok(`[${tag}] no uncaught/console errors`, errs.length === 0, errs.slice(0, 4).join(' | '));
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(`\n${fail === 0 ? '✅ RESPONSIVE VERIFY PASSED' : `❌ ${fail} CHECK(S) FAILED`}  (shots: tools/resp-<vp>-{morning,sheet,modal,open}.png)`);
process.exit(fail === 0 ? 0 : 1);
