// _verify_locations.mjs — throwaway BROWSER check for per-location scene switching.
// Boot never exercises downtown/oldsquare/stadium themes, their landmarks, or the
// new celebrity vehicle shapes (boot is suburbs). This harness constructs a
// throwaway StreetScene + Traffic against a private scene, drives setLocation()
// across all four locations, and reshapes every vehicle KIND found in the rosters
// — asserting no errors, no InstancedMesh (GPU) leak across relocations, and a
// clean teardown (suburbs rebuilds to the same mesh count).
//
// Run (server up on PORT): node tools/_verify_locations.mjs
import puppeteer from 'puppeteer-core';

const PORT = process.env.PORT || 8137;
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const URL = `http://127.0.0.1:${PORT}/?difficulty=normal&tutorial=0`;

const pageErrors = [], consoleErrors = [];
let fail = 0;
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); if (!c) fail++; };

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-gpu-blocklist',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--window-size=1280,800'],
});
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await new Promise((r) => setTimeout(r, 3500)); // let modules + import map settle

  const res = await page.evaluate(async () => {
    const out = { error: null, ctorKey: null, steps: [], shapeFailures: [], updateError: null, kindsTested: [] };
    try {
      const im = JSON.parse(document.querySelector('script[type="importmap"]').textContent).imports;
      const THREE = await import(im.three);
      const { Palette } = await import('/src/engine/Palette.js');
      const { StreetScene } = await import('/src/world/StreetScene.js');
      const { Traffic } = await import('/src/world/Traffic.js');
      const tm = await import('/src/world/locationThemes.js');
      const LOCATION_THEMES = tm.LOCATION_THEMES, RUNNING_GAG = tm.RUNNING_GAG;

      const scene = new THREE.Scene();
      const palette = new Palette();
      const count = () => { let i = 0, m = 0; scene.traverse((o) => { if (o.isInstancedMesh) i++; if (o.isMesh) m++; }); return { i, m }; };

      const street = new StreetScene(scene, palette);
      out.ctorKey = street._currentKey;
      const c0 = count(); out.steps.push({ key: '(ctor)', currentKey: street._currentKey, inst: c0.i, mesh: c0.m });
      for (const key of ['downtown', 'oldsquare', 'stadium', 'suburbs', 'downtown', 'suburbs']) {
        street.setLocation(key);
        const c = count();
        out.steps.push({ key, currentKey: street._currentKey, inst: c.i, mesh: c.m });
      }

      const traffic = new Traffic(scene, palette, { onCelebrity: () => {} });
      // SCENE-GRAPH check: every pooled rig must be PARENTED into the Traffic
      // group (which must be in the scene), or the cars never render even though
      // spawning/celeb toasts fire. (This is the bug the first version missed by
      // traversing each rig instead of the scene.)
      out.trafficGroupInScene = scene.children.includes(traffic.group);
      out.rigsParented = traffic._pool.filter((v) => v.rig.parent === traffic.group).length;
      out.poolSize = traffic._pool.length;

      const kinds = new Set(['bus', RUNNING_GAG.kind]);
      for (const k of Object.keys(LOCATION_THEMES)) {
        const t = LOCATION_THEMES[k].traffic;
        (t.regular || []).forEach((x) => kinds.add(x));
        (t.celebs || []).forEach((x) => kinds.add(x));
      }
      out.kindsTested = [...kinds];
      const v = traffic._pool[0];
      for (const k of kinds) {
        try { traffic._shape(v, k, 0xffcc33); } catch (e) { out.shapeFailures.push(k + ': ' + e.message); }
      }
      // drive the real spawn/update loop per location to ensure it never throws
      // AND that it produces a vehicle that is active, visible, on-screen, and
      // actually reachable from the scene root (not orphaned).
      out.spawnedOnScreenInScene = 0;
      try {
        for (const k of Object.keys(LOCATION_THEMES)) {
          traffic.setLocation(k);
          for (let i = 0; i < 600; i++) traffic.update(0.05, 6, 1);
          for (const veh of traffic._pool) {
            const reachable = veh.rig.parent === traffic.group && traffic.group.parent === scene;
            if (veh.active && veh.rig.visible && reachable && Math.abs(veh.rig.position.x) < 22) {
              out.spawnedOnScreenInScene++;
            }
          }
        }
      } catch (e) { out.updateError = e.message; }
    } catch (e) { out.error = e.message + '\n' + (e.stack || ''); }
    return out;
  });

  ok('no page errors during module exercise', pageErrors.length === 0, pageErrors.join(' | '));
  ok('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  ok('module exercise ran without throw', !res.error, res.error || '');
  ok('ctor built suburbs', res.ctorKey === 'suburbs', 'ctorKey=' + res.ctorKey);

  const seqSteps = res.steps.filter((s) => s.key !== '(ctor)');
  ok('every setLocation applied its key', seqSteps.every((s) => s.currentKey === s.key),
    JSON.stringify(seqSteps.map((s) => s.key + '->' + s.currentKey)));

  const instCounts = res.steps.map((s) => s.inst);
  ok('InstancedMesh count bounded across relocations (no GPU leak)', Math.max(...instCounts) <= 2,
    'inst per step=' + instCounts.join(','));

  const subMesh = res.steps.filter((s) => s.key === 'suburbs').map((s) => s.mesh);
  ok('suburbs rebuilds to identical mesh count (clean teardown)',
    subMesh.length < 2 || subMesh.every((c) => c === subMesh[0]), 'suburbs mesh counts=' + subMesh.join(','));

  ok('every vehicle KIND reshapes without error', res.shapeFailures.length === 0, res.shapeFailures.join(' | '));
  ok('spawn/update loop never throws at any location', !res.updateError, res.updateError || '');

  ok('Traffic group is in the scene', res.trafficGroupInScene === true, 'inScene=' + res.trafficGroupInScene);
  ok('every pooled rig is parented into the Traffic group (not orphaned)',
    res.rigsParented === res.poolSize, `parented ${res.rigsParented}/${res.poolSize}`);
  ok('spawning yields a visible, on-screen vehicle reachable from the scene root',
    res.spawnedOnScreenInScene > 0, 'count=' + res.spawnedOnScreenInScene);

  console.log('  steps:', JSON.stringify(res.steps));
  console.log('  kinds tested (' + res.kindsTested.length + '):', res.kindsTested.join(','));
} finally {
  await browser.close();
}
console.log(fail ? `\n❌ ${fail} CHECK(S) FAILED` : `\n✅ LOCATION-SWITCH CHECKS PASSED`);
process.exit(fail ? 1 : 0);
