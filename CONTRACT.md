# Lemonade Stand Tycoon — Integration Contract (AUTHORITATIVE)

This file is the single integration contract for the whole game. Every module
must conform to the **exact** signatures, field names, event names, and
algorithms below so that independently-written files integrate without changes.

> When in doubt, READ the real files: `src/sim/balance.js` (all numeric
> constants & tables), `src/sim/EventBus.js` (the `Events` registry + `EventBus`
> class), `src/sim/rng.js` (the PRNG). Do **not** redefine those constants —
> import them.

---

## 0. Tech & conventions

- **Three.js r0.160.0 via native ES-module import map** (no bundler, no build).
  `index.html` declares:
  ```html
  <script type="importmap">
  { "imports": {
    "three": "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/"
  } }
  </script>
  ```
- All game code is native ES modules under `/src`. Import three as
  `import * as THREE from 'three';` and addons as
  `import { OrbitControls } from 'three/addons/controls/OrbitControls.js';`.
- **No external image/audio/font assets.** All 3D from primitives + canvas
  textures; all UI from CSS; all sound procedural (Web Audio).
- The game must run by serving the folder over http:// (e.g. `npx serve`).
- In the **browser** `Math.random`/`Date.now` are allowed (used only to seed the
  PRNG in `main.js`). The sim itself uses `state.rng` exclusively — never
  `Math.random` inside `src/sim/*`.
- Style: small focused modules, named exports, no default exports, no
  TypeScript. Match the tone of the already-written `balance.js`.

---

## 1. File manifest (write exactly these)

```
index.html                      entry: importmap, #app-canvas, DOM overlay skeleton, <script type=module src=./src/main.js>
styles/ui.css                   warm cream/lemon theme; canvas z0, #ui-root z10 pointer-events:none w/ per-widget auto
src/main.js                     bootstrap + the ONLY conductor that wires sim<->world<->ui (PHASE 4)
src/sim/balance.js              [DONE] constants & tables
src/sim/rng.js                  [DONE] mulberry32 PRNG
src/sim/EventBus.js             [DONE] Events registry + EventBus
src/sim/recipe.js               pure: idealIce, recipeScore, costPerGlass
src/sim/demand.js               pure: tempFactor, popularityFactor, wtpTempMult, wtpWeatherMult, willingness, priceFactor, dayCurve, nDay
src/sim/weather.js              pure-ish: rollWeatherDay, initWeather, advanceForecast, makeForecastShown, rollNews
src/sim/spoilage.js             applySpoilage(state)
src/sim/reputation.js           endOfDay(state, W)
src/sim/customerDecision.js     decide(...) ordered purchase pipeline
src/sim/GameState.js            (PHASE 2) the single mutable state + methods
src/sim/BusinessDay.js          (PHASE 3) the day lifecycle + per-step simulation, emits Events
src/sim/persistence.js          [iter2] PURE save (serialize/applySave/isContinuable); no window/localStorage/Date/random
src/engine/Renderer.js          createRenderer(canvas)
src/engine/SceneEnv.js          createSceneEnv(renderer) -> {scene,camera,controls,onResize}
src/engine/Lights.js            createLights(scene) -> {hemi,sun,ambient}
src/engine/Loop.js              Loop class: fixed-step accumulator
src/engine/Palette.js           Palette class: cached materials & geometries
src/world/Sky.js                Sky class
src/world/StreetScene.js        StreetScene class
src/world/LemonadeStand.js      LemonadeStand class (hero, chalkboard price)
src/world/Weather.js            WeatherFX class (clouds, rain Points, lightning)
src/world/DayNightCycle.js      DayNightCycle class (drives lights + sky from timeOfDay)
src/world/Customers.js          Customers class (pooled rigs, queue, walk/serve/reject anims)
src/world/VFX.js                VFX class (coin pops, toasts)
src/ui/format.js                formatters
src/ui/HUD.js                   initHUD(state, bus)
src/ui/SidePanel.js             initSidePanel(state, bus, controller)
src/ui/Modals.js                initModals(state, bus, controller)
src/ui/bindState.js             initUI(state, bus, controller) -> calls the three init* above
src/audio/Sfx.js                Sfx class: procedural Web Audio (sale ka-ching, pour, rain ambience) — [iter2] extended w/ more cues + volume/mute
src/audio/AudioControls.js      [iter2] initAudioControls(sfx): #btn-mute wiring + audio prefs (browser glue, no game logic)
```

`[DONE]` files already exist — import from them, never rewrite them.

---

## 2. GameState shape (the single mutable object)

`new GameState(rng)` produces an object with **exactly** these fields:

```js
{
  rng,                       // the seeded PRNG (rng() -> [0,1), plus .int/.range/.chance/.pick)
  cash,                      // dollars (start = START_CASH)
  day,                       // 1-based, starts at 1
  phase,                     // 'MORNING' | 'OPEN' | 'REPORT'
  timeOfDay,                 // 0..1 during OPEN (0 otherwise)
  speed,                     // 1 | 2 | 4

  inv: { lemons, sugar, ice, cups },   // lemons/sugar are DERIVED sums of the batch arrays
  lemonBatches: [{ qty, dayBought }],  // FIFO; consumed oldest-first
  sugarBatches: [{ qty, dayBought }],
  pitcher: { glassesLeft },            // 0..GLASSES_PER_PITCHER

  price,                     // dollars/glass
  recipe: { lemons, sugar, ice },      // per-PITCHER amounts
  adTier,                    // an AD_TIERS key, e.g. 'ad1'
  staff: { cashier, clown }, // booleans

  upgrades,                  // Set<string> of UPGRADE keys owned
  currentLocation,           // a LOCATIONS key, starts 'suburbs'
  unlockedLocations,         // Set<string>, starts {'suburbs'}
  locationRep: {             // per-location, both 0..100, both start 50
    [locKey]: { satisfaction, popularity }
  },

  weather: { key, temp },              // TODAY's true weather (key from WEATHER, temp °C int)
  forecastTrue: [{key,temp},{key,temp}],   // next 2 days, the REAL upcoming weather
  forecastShown: [{key,temp},{key,temp}],  // what the player is shown (80% accurate)
  news,                       // a NEWS entry chosen for today {key,text,trafficMult,patienceBonus,positive}

  today: {                    // per-day accumulators (reset each morning)
    served, glassesMade, revenue, cogs,
    lost: { OUT_OF_STOCK, LINE_TOO_LONG, TOO_PRICEY, BAD_RECIPE },
    rent, wages, adSpend,
    spoilage: { ice, lemon, sugar, pitcher },  // dollar values (filled at close)
    recipeScore,              // constant for the day (set at open)
    W,                        // willingness for the day (set at open)
    satisfactionStart,        // snapshot for report delta
    popularityStart
  },

  stadiumProfitableDays,      // counter for the win condition
  milestonesHit,              // Set<number> of MILESTONES.netWorth already announced
  won                         // boolean
}
```

### GameState methods (exact names & behavior)

- `rep()` → `this.locationRep[this.currentLocation]` (the active {satisfaction,popularity}).
- `derived()` → returns computed stats (recompute each call; cheap):
  ```
  serveTimeMult = has('take2') ? 0.5 : has('register') ? 0.6 : 1
  brewTimeMult  = has('take2') ? 0.2 : has('juicer2') ? 0.4 : has('juicer1') ? 0.7 : 1
  storageMult   = has('standLemon') ? 6 : has('standClassic') ? 3 : 1
  serveRateAdd  = has('standLemon') ? 1.25 : has('standClassic') ? 0.75 : 0
  cashierMult   = staff.cashier ? 1.5 : 1
  serveRate     = (SERVE_BASE / serveTimeMult) * cashierMult + serveRateAdd   // glasses/min
  brewTime      = BREW_TIME_BASE * brewTimeMult                               // minutes
  patience      = BASE_PATIENCE + locationPatienceBonus + (canopy?1:0)
                  + (standClassic||standLemon?1:0) + (staff.clown?1:0) + (news.patienceBonus||0)   // min 1
  noIceMelt     = has('iceomatic')
  noSpoil       = has('fridge')
  hotTempFactorMult = has('canopy') ? 1.10 : 1.0
  storageCap(key) = STORAGE_CAP[key] * storageMult
  ```
- `has(key)` → `this.upgrades.has(key)`.
- `costPerGlass()` → `recipe.costPerGlass(this.recipe)` (see §4).
- `canBrewPitcher()` → `inv.lemons>=recipe.lemons && inv.sugar>=recipe.sugar && inv.ice>=recipe.ice`.
- `brewPitcher()` → consume `recipe.lemons` (FIFO from lemonBatches), `recipe.sugar` (FIFO sugarBatches),
  `recipe.ice` (from inv.ice); set `pitcher.glassesLeft = GLASSES_PER_PITCHER`; `today.glassesMade += GLASSES_PER_PITCHER`.
  (Caller guarantees `canBrewPitcher()` first.) Recompute `inv.lemons/inv.sugar` from batches after.
- `serveGlass()` → precondition `pitcher.glassesLeft>0 && inv.cups>=1 && inv.ice>=ICE_PER_GLASS`;
  `inv.cups -= 1; inv.ice -= ICE_PER_GLASS; pitcher.glassesLeft -= 1;`.
- `syncInv()` → set `inv.lemons = sum(lemonBatches.qty)`, `inv.sugar = sum(sugarBatches.qty)`.
- `buyBulk(key, tierIndex)` → tier = BULK_TIERS[key][tierIndex]; if `cash < tier.price` return `{ok:false,reason:'cash'}`;
  if would exceed `storageCap(key)` return `{ok:false,reason:'cap'}`; else `cash -= tier.price`, add `tier.qty`
  (lemon/sugar → push `{qty,dayBought:day}` then syncInv; ice/cups → `inv[..]+=qty`). return `{ok:true}`.
- `setPrice(p)`, `setRecipe({lemons,sugar,ice})`, `setAd(key)`, `setStaff('cashier'|'clown', bool)` — plain setters
  (clamp recipe to RECIPE min/max, price ≥ 0).
- `buyUpgrade(key)` → if already owned or `cash < cost` return `{ok:false}`; `cash -= cost; upgrades.add(key)`; return `{ok:true}`.
- `relocate(key)` → set `currentLocation=key`; ensure `locationRep[key]` exists; set it to
  `{satisfaction: RELOCATE_REP_FLOOR, popularity: RELOCATE_REP_FLOOR}`; (no cash cost; rent applies daily).
- `netWorth()` → `cash + UPGRADE_RESALE * sum(cost of owned upgrades)`.
- `locationPatienceBonus` → `LOCATION_BY_KEY[currentLocation].patienceBonus`.
- `resetToday()` → zero all `today.*` (lost map, spoilage map too).
- `advanceDay()` → **ONLY**: `day += 1; weather.advanceForecast(this); weather.rollNews(this); resetToday(); timeOfDay=0; phase='MORNING'`.
  (Spoilage & reputation are applied at **close**, see §7 — NOT here, so the end-of-day report can show them.)

---

## 3. Events (see `EventBus.js` for the registry)

Emitters: `BusinessDay` and `GameState`-driven flows in `main.js`. Subscribers: world (via main) and ui.
Payloads (already documented in `EventBus.js`):

| Event | When | Payload |
|---|---|---|
| `Events.DAY_START` | entering MORNING | `{ day, weather, forecast, news, location, state }` |
| `Events.OPEN` | stand opens | `{}` |
| `Events.TIME` | throttled during OPEN (~10/s) | `{ timeOfDay, minutes, clock }` |
| `Events.CUSTOMER_SPAWN` | a customer appears | `{ id }` |
| `Events.CUSTOMER_SERVED` | bought a glass | `{ id, price, profit, recipeScore }` |
| `Events.CUSTOMER_REJECTED` | balked | `{ id, reason }` (reason ∈ REASON) |
| `Events.CUSTOMER_LEAVE` | despawn after served/rejected anim | `{ id }` |
| `Events.SALE` | each sale (audio + cash pop) | `{ price, profit }` |
| `Events.CASH` | cash changed | `{ cash, delta }` |
| `Events.INVENTORY` | inventory/pitcher changed | `{ inv, pitcher }` |
| `Events.WEATHER` | weather set for the day | `{ weather }` (`{key,temp}`) |
| `Events.PRICE` | price changed | `{ price }` |
| `Events.RECIPE` | recipe changed | `{ recipe, recipeScore }` |
| `Events.REPUTATION` | rep updated (close) | `{ satisfaction, popularity }` |
| `Events.STOCKOUT` | first stockout of a kind | `{ what }` ('cups'|'ice'|'ingredients') |
| `Events.DAY_END` | day closed, report ready | `{ report }` (see §7) |
| `Events.MILESTONE` | net-worth milestone crossed | `{ text }` |
| `Events.WIN` | win condition met | `{ netWorth, day }` |
| `Events.PURCHASE` | [iter2] a player spend/commit succeeded | `{ kind: 'restock'\|'upgrade'\|'relocate' }` |
| `Events.DENIED` | [iter2] a player action was refused | `{ reason: 'cash'\|'cap'\|'owned' }` |

`main.js` is the conductor: it subscribes to customer/sale/weather/price/time events and calls the
appropriate **world** methods (world modules do NOT import the bus). UI modules DO take the bus and
self-subscribe.

---

## 4. Pure sim modules (Phase 1, depend only on balance.js)

### `recipe.js`
```
idealIce(temp)        = clamp(round(temp/7), 1, 8)
recipeScore(recipe, temp) = clamp(1 - RECIPE_PENALTY.lemon*abs(recipe.lemons-7)
                                    - RECIPE_PENALTY.sugar*abs(recipe.sugar-4)
                                    - RECIPE_PENALTY.ice*abs(recipe.ice-idealIce(temp)), 0.05, 1)
costPerGlass(recipe)  = (recipe.lemons*UNIT_COST.lemon + recipe.sugar*UNIT_COST.sugar
                         + recipe.ice*UNIT_COST.ice)/GLASSES_PER_PITCHER
                        + ICE_PER_GLASS*UNIT_COST.ice + UNIT_COST.cup
```
Export all three as named functions.

### `demand.js`
```
tempFactor(t)        = clamp(0.4 + 0.035*(t-12), 0.4, 1.6)
popularityFactor(p)  = 0.6 + 0.008*p
wtpTempMult(t)       = clamp(0.6 + 0.02*(t-15), 0.5, 1.4)
wtpWeatherMult(key)  = WEATHER_BY_KEY[key].wtpMult
willingness(state, weather) = LOCATION_BY_KEY[state.currentLocation].wtpBase
                              * wtpWeatherMult(weather.key) * wtpTempMult(weather.temp)
priceFactor(P, W)    = 1 / (1 + exp(PRICE_ELASTICITY_K * (P - W)))
dayCurve(tau)        = NORM * (0.6 + 1.2*exp(-((tau-0.5)/0.22)**2))
                       // NORM computed once at module load so mean over [0,1] == 1
                       // (numerically integrate raw curve on 0..1, NORM = 1/mean)
nDay(state, weather) = LOCATION_BY_KEY[loc].baseTraffic * WEATHER_BY_KEY[weather.key].trafficMult
                       * tempFactor(weather.temp) * (state.news?.trafficMult ?? 1)
                       * AD_BY_KEY[state.adTier].adFactor * popularityFactor(rep.popularity)
                       * (weather.key==='SUNNY_HOT' ? state.derived().hotTempFactorMult : 1)
```
Export all named. Compute & export `DAY_CURVE_NORM` if useful.

### `weather.js` (uses `state.rng`)
```
rollWeatherDay(rng) -> { key, temp }   // rng.pick(WEATHER) by .weight; temp = rng.int(tempMin,tempMax)
initWeather(state)  -> sets state.weather = rollWeatherDay; forecastTrue = [roll, roll];
                       forecastShown = makeForecastShown(forecastTrue, rng); rollNews(state)
advanceForecast(state) -> state.weather = forecastTrue.shift(); forecastTrue.push(rollWeatherDay(rng));
                          forecastShown = makeForecastShown(forecastTrue, rng)
makeForecastShown(forecastTrue, rng) -> map each true day: 80% show it accurately, else show a
                          different random WEATHER key (and temp jittered ±4) — display only
rollNews(state) -> state.news = rng.pick(NEWS by weight); if state.weather.key==='STORM' and news.positive:
                          clamp trafficMult to <=1.0 and patienceBonus to <=0 (storm suppresses good news)
```

### `customerDecision.js`
```
decide({ hasStock, stockReason, queueLength, patience, priceFactor, raf, rng }) ->
   if (!hasStock)                  return { accept:false, reason: REASON.OUT_OF_STOCK, stockReason }
   if (queueLength >= patience)    return { accept:false, reason: REASON.LINE_TOO_LONG }
   if (rng() >= priceFactor)       return { accept:false, reason: REASON.TOO_PRICEY }
   if (rng() >= raf)               return { accept:false, reason: REASON.BAD_RECIPE }
   return { accept:true }
   // raf (recipe-accept factor) = 0.4 + 0.6*recipeScore, computed by caller (constant for the day)
```

### `spoilage.js`
```
applySpoilage(state) -> mutates state, fills state.today.spoilage (dollar values), returns that object:
  ICE:   if !derived.noIceMelt: spoilage.ice = inv.ice * UNIT_COST.ice; inv.ice = 0
  LEMON/SUGAR: if !derived.noSpoil: for each batch with (state.day - dayBought) >= SHELF_LIFE[kind]:
               spoilage[kind] += qty*UNIT_COST[kind]; drop the batch. Then syncInv().
               (SHELF_LIFE.lemon=2, sugar=3; a batch bought on day D spoils when day-D >= shelfLife.)
  PITCHER: if pitcher.glassesLeft>0: spoilage.pitcher =
               (recipe.lemons*UNIT_COST.lemon + recipe.sugar*UNIT_COST.sugar + recipe.ice*UNIT_COST.ice)
               * (pitcher.glassesLeft / GLASSES_PER_PITCHER); pitcher.glassesLeft = 0
```

### `reputation.js`
```
endOfDay(state, W) -> mutates state.rep():
  const t = state.today
  servedFrac   = t.served / max(1, t.served + totalLost)   // totalLost = sum of t.lost
  priceFairness= clamp(1 - max(0,(state.price - W)/W), 0, 1)
  S_target     = 100*(0.45*t.recipeScore + 0.25*priceFairness + 0.30*servedFrac)
  rep.satisfaction = clamp(rep.satisfaction + 0.35*(S_target - rep.satisfaction), 0, 100)
  rep.popularity   = clamp(rep.popularity + 1.5 + 0.04*(rep.satisfaction-50)
                           + AD_BY_KEY[state.adTier].popBonus, 0, 100)
```

---

## 5. Engine (Phase 1, depend on three + balance + EventBus)

- **`Renderer.js`** — `createRenderer(canvas)` returns a `THREE.WebGLRenderer({canvas, antialias:true})`
  configured: `outputColorSpace=SRGBColorSpace`, `useLegacyLights=false`,
  `toneMapping=ACESFilmicToneMapping`, `toneMappingExposure≈1.0`, `shadowMap.enabled=true`,
  `shadowMap.type=PCFSoftShadowMap`, `setPixelRatio(Math.min(devicePixelRatio,2))`,
  `setSize(innerWidth, innerHeight)`.
- **`SceneEnv.js`** — `createSceneEnv(renderer)` → `{ scene, camera, controls, onResize(w,h) }`.
  - `scene.background` = null (Sky owns the look); add subtle `scene.fog = new THREE.Fog(...)`.
  - **OrthographicCamera** near-isometric "diorama": `viewSize=14`; frustum =
    `(-viewSize*aspect/2, +.., +viewSize/2, -viewSize/2, 0.1, 200)`; position `(16,14,16)`;
    `lookAt(0,1.5,0)`.
  - `controls = new OrbitControls(camera, renderer.domElement)`: `target=(0,1.5,0)`, `enablePan=false`,
    `enableDamping=true`, clamp `minPolarAngle≈0.6`, `maxPolarAngle≈1.25`, `minZoom≈0.7`,`maxZoom≈2.2`.
  - `onResize(w,h)` recomputes the ortho frustum from new aspect and `controls.update()` friendly.
- **`Lights.js`** — `createLights(scene)` → `{ hemi, sun, ambient }`:
  `HemisphereLight(sky,ground,~0.6)`, `DirectionalLight(white,~2.0)` casting shadows
  (`shadow.mapSize=2048`, ortho shadow cam ±20, `shadow.bias=-0.0005`), small `AmbientLight(~0.15)`.
  Return the handles so `DayNightCycle` can animate color/intensity/position.
- **`Loop.js`** — `class Loop { constructor({ renderer, scene, camera, onFixed, onFrame }) }`:
  fixed-step accumulator with `FIXED_DT` (import from balance), accumulator clamp 0.1s;
  each rAF: `acc += min(realDt,0.1)`; `while(acc>=FIXED_DT){ onFixed(FIXED_DT); acc-=FIXED_DT }`;
  then `onFrame(realDt)`; then `renderer.render(scene,camera)`. `start()/stop()`. Pause when
  `document.hidden` (skip stepping, keep last frame). Use `performance.now()` for timing.
- **`Palette.js`** — `class Palette`:
  - `mat(color, props={})` → cached `MeshStandardMaterial`, key = `color + JSON(props)`.
  - `geo(key, factory)` → cached geometry (factory creates it once).
  - Provide a few named convenience colors via a `COLORS` export (see §9) but the cache key is the color.

---

## 6. World (Phase 1 — depend on three + Palette + balance; driven by main via methods, NOT the bus)

Coordinate convention: ground plane y=0; the stand sits near the origin facing the camera
(toward +X/+Z). Customers enter from screen-right (+X, around x=+11), queue along +X toward the
counter. Service point ≈ `(1.6, 0, 2.4)`, queue direction ≈ +X with ~1.1 spacing.

- **`Sky.js`** — `class Sky { constructor(scene); group; setWeather(key); setSky({topColor,bottomColor,sunDir,sunColor,sunIntensity}); }`
  Inward `BackSide` sphere (radius ~120) with a two-color vertical gradient (vertex colors or shader);
  a sun-disc `Sprite` positioned along `sunDir`. `setSky` lerps the two gradient colors and moves/tints
  the sun. `setWeather` adjusts base palette (gray for RAIN/STORM).
- **`StreetScene.js`** — `class StreetScene { constructor(scene, palette); group; }` + `export const LAYOUT`
  Grass ground plane, a sidewalk strip and road, curb; **one `InstancedMesh`** of a unit box for
  ~10–16 backdrop buildings (varied scale/color via `setMatrixAt`/`setColorAt`); a few props (lamp post,
  bench, tree, trash can) from `palette`. All shadow-receiving/casting sensibly.
  Now exports `LAYOUT` (`Object.freeze`d) — the single source of truth for sidewalk/walk-lane/road
  geometry: sidewalk z∈[6.0,9.0], stand-side prop edge z=6.5, walk-lane centerline z≈7.95, road lanes
  z≈11.6 (−X dir) and z≈16.1 (+X dir), roadSpanX≈[−14,14], offscreenX≈26. `Customers.js` and `Traffic.js`
  import `LAYOUT`. Lampposts + trash can now sit on the stand-side sidewalk edge (z=6.5); the bench is
  rotated to face the street.
- **`LemonadeStand.js`** — `class LemonadeStand { constructor(scene, palette); group; servicePoint:Vector3; queueDir:Vector3; setPrice(price); setPitcherFill(frac01); }`
  Hero stand from primitives: wood counter, red/white striped awning, a sign, a big pitcher + stacked
  cups, and a **chalkboard plane** whose `CanvasTexture` is (re)drawn in `setPrice` to show
  `"LEMONADE  $X.XX"`. Expose `servicePoint`/`queueDir` for Customers. `setPitcherFill(frac01)` scales &
  re-anchors the pitcher juice mesh to `frac01∈[0,1]` (drains from the top) — pure presentation, no bus;
  main wires it from `INVENTORY` (the pitcher is a live gauge now, no longer pure decoration).
  The stand group moved +Z toward the street (`STAND_FORWARD_Z=2.5`); `servicePoint` is now
  `(1.6, 0, 4.9)` (was `(1.6,0,2.4)`); `queueDir` unchanged (+X). main reads these off the instance, so
  the move needs no wiring change.
- **`Weather.js`** — `class WeatherFX { constructor(scene, palette, lights); setWeather(key); update(dt); }`
  Instanced drifting clouds (count by weather), a **single pooled `THREE.Points`** rain system (update
  only the position attribute; toggle `.visible`), and for STORM an occasional lightning flash via a
  brief `lights.sun`/ambient intensity pulse. `update(dt)` animates clouds + rain fall.
- **`DayNightCycle.js`** — `class DayNightCycle { constructor(lights, sky); update(timeOfDay); }`
  Maps `timeOfDay∈[0,1]` to a sun angle `theta=(timeOfDay-0.25)*2π`, computes `sunDir`, elevation,
  warm-to-cool color lerps and `intensity = clamp(sin(elevation),0,1)*base`; applies to `lights.sun`
  (position+color+intensity), `lights.hemi`, fog tint, and calls `sky.setSky({...})`. Called every frame
  by main with `state.timeOfDay`. During MORNING/REPORT pass a fixed mid-morning value (~0.18).
- **`Customers.js`** — `class Customers { constructor(scene, palette, { servicePoint, queueDir, onServed }); spawn(id); serve(id); reject(id, reason); leave(id); update(dt, speed=1, liveliness=0); }`
  Pool ≤ `MAX_VISIBLE_CUSTOMERS` (=24) boxy low-poly humanoid rigs (body + head + 2 legs). State machine per
  rig: `WALK_IN → QUEUE(slot) → at-counter dwell (QUEUE_MIN_DWELL) → (SERVED happy bob + coin | REJECTED shrug + colored puff
  by reason) → WALK_OUT → DESPAWN`. `serve`/`reject` do NOT react instantly — they stash `pendingOutcome`; the
  rig only plays its reaction once it shuffles to slot 0 and accrues the at-counter dwell, so a standing line forms.
  The `onServed` callback fires inside the served beat AT THE COUNTER (never while `WALK_IN`); main routes
  `vfx.coinPop`/`sfx.sale`/`sfx.pour` through it (these no longer fire off the `CUSTOMER_SERVED`/`SALE` bus events).
  `spawn` makes a rig walk in to the next queue slot; sin-driven leg swing while walking. If the pool is
  exhausted, silently skip visuals (sim is the source of truth). Imports `LAYOUT` from `StreetScene`. The crowd now
  has DISTINCT lanes (approach / queue / a distinct service-spot off the queue ray / exit / ambient) so no two rigs
  share a position (fixes the buyer/first-in-line overlap): interested customers approach along the sidewalk and peel
  off to the stand, while balked/rejected customers (keyed off `CUSTOMER_REJECTED.reason`) do a "glance and continue
  along the sidewalk" beat instead of marching to the counter to shrug. `update(dt, speed=1, liveliness=0)` advances
  all rigs; it raises the dt clamp and sub-steps so high `speed` doesn't teleport rigs, and shortens the react/dwell
  beats by `speed`. The new read-only `liveliness∈[0,1]` arg ONLY scales a separate pooled AMBIENT-pedestrian layer
  (decorative strollers on the sidewalk, NOT sim customers). `constructor`/`spawn`/`serve`/`reject`/`leave`/`onServed`
  signatures are UNCHANGED. Still bus-free, pooled, read-only on state; sim `decide()`/ledger untouched.
- **`Traffic.js`** — `class Traffic { constructor(scene, palette, { onCelebrity }); update(dt, speed, liveliness); }`
  A bus-free, POOLED (no per-frame allocation), read-only street-vehicle layer. Drives a variety of ~5 ordinary car
  archetypes (sedan/hatchback/pickup/van/bus) plus 3 RARE celebrity vehicles (pizza-rocket box truck, angular
  cyber-wedge, raised monster truck — evoked via shapes/colors, no trademarks) along the road lanes from
  `StreetScene`'s exported `LAYOUT`, spawning/despawning off-screen. Cadence/speed scale gently with the read-only
  `liveliness∈[0,1]` arg. Celebrity sightings are a low-probability roll (module const `CELEB_CHANCE≈0.04`), one at a
  time, announced via the injected `onCelebrity(kind, label)` callback (Traffic stays bus-free — main routes it to
  `vfx.toast` + `sfx.celebChime`). Tuning consts live in `Traffic.js`, NOT `balance.js`.
- **`VFX.js`** — `class VFX { constructor(scene, palette, { anchor }); coinPop(pos); toast(text); update(dt); }`
  Pooled coin/“+$” sprites that arc up & fade on each sale; a small toast anchor for stockout warnings.
  Reuse pooled objects; never allocate per frame.

All world classes add their meshes to `scene` in the constructor and expose `update(dt)` where animated.

---

## 7. BusinessDay (Phase 3) — the simulation core

`class BusinessDay { constructor(state, bus) }`. Public API:

- `init()` — at game start: emit DAY_START + WEATHER + PRICE + RECIPE + CASH + INVENTORY + REPUTATION so
  the UI/world paint the initial MORNING.
- `open()` — MORNING→OPEN. Validate cash ≥ rent+wages+adCost (UI guards too). Deduct
  `today.rent=location.rent`, `today.wages=(cashier?20:0)+(clown?15:0)`, `today.adSpend=AD.cost` from cash
  (emit CASH). Snapshot `today.satisfactionStart/popularityStart`. Compute & store
  `today.W = willingness(state, weather)`, `today.recipeScore = recipeScore(recipe, temp)`; the per-day
  constants `priceFactor = priceFactor(price, W)`, `raf = 0.4+0.6*recipeScore`, `nDay = nDay(state,weather)`.
  Roll storm wash-out: if weather.key==='STORM' and `rng()<STORM_WASHOUT_CHANCE`, set `washoutPending=true`.
  Reset `serviceAccrued=0, brewTimer=0, nextId`. `phase='OPEN'`; emit OPEN + RECIPE(recipeScore).
- `step(dtRealSeconds)` — only when phase==='OPEN'. Fixed-step from Loop. Algorithm:
  ```
  const d = state.derived()
  const dTime = dtRealSeconds * state.speed / DAY_REAL_SECONDS     // fraction of the day
  const dMin  = dTime * OPEN_MINUTES                                // in-game minutes elapsed
  state.timeOfDay = min(1, state.timeOfDay + dTime)

  // ICE MELT (during the day)
  if (!d.noIceMelt) { meltRate = ICE_MELT_BASE*max(0,(temp-10)/10); inv.ice = max(0, inv.ice - meltRate*dMin) }

  // ARRIVALS (Poisson). arrivalRate(t) is per real-second @1x.
  arrivalRate = (this.nDay / DAY_REAL_SECONDS) * dayCurve(state.timeOfDay)
  let expected = arrivalRate * dtRealSeconds * state.speed
  while (expected > 0) { if (expected >= 1 || rng() < expected) this._spawn(); expected -= 1 }

  // SERVING (single-server service time — see _serve)
  this._serve(d, dMin)

  // CLOCK (throttle to ~10/s of real time)
  emit TIME { timeOfDay, minutes: timeOfDay*OPEN_MINUTES, clock }  // throttled

  // STORM washout at noon
  if (washoutPending && state.timeOfDay >= 0.5) { /* destroy ice + open pitcher counted in close */ this._close() }
  if (state.timeOfDay >= 1) this._close()
  ```
- `_spawn()` — `id=nextId++`; emit CUSTOMER_SPAWN{id}. Evaluate stock preliminarily:
  `hasStock = inv.cups>=1 && inv.ice>=ICE_PER_GLASS && (pitcher.glassesLeft>0 || brewTimer>0 || canBrewPitcher())`;
  pick stockReason if not. Call `decide({hasStock, stockReason, queueLength:this.queue.length, patience:d.patience,
  priceFactor:this.priceFactor, raf:this.raf, rng})`. If `accept` → `this.queue.push(id)`. Else
  `today.lost[reason]++`; emit CUSTOMER_REJECTED{id,reason}; (first stockout of a kind → emit STOCKOUT).
- `_serve(d, dMin)` — **single-server service-time model (replaces the old `serveCredit` budget).** The
  front customer is served over `serviceMinutes = SERVICE_TIME_BASE / d.serveRate` in-game minutes
  (`SERVICE_TIME_BASE` in balance.js). Bank time each step (`serviceAccrued += dMin`, capped at one
  glass-worth, i.e. `min(serviceAccrued, serviceMinutes)`, so a long brew stall can't unleash a catch-up
  burst), then drain the queue front while `serviceAccrued >= serviceMinutes` and `queue.length>0`:
  ```
  if (pitcher.glassesLeft===0) {
     if (brewTimer>0) { brewTimer = max(0, brewTimer - dMin); if(brewTimer>0) break; else brewPitcher()→fill }
        // NOTE: brew was STARTED earlier; when timer hits 0, set pitcher.glassesLeft=GLASSES_PER_PITCHER
     else if (canBrewPitcher()) { brewPitcher() consumes ingredients; brewTimer = d.brewTime; break }
     else { // out of ingredients: everyone waiting leaves
        id=queue.shift(); today.lost.OUT_OF_STOCK++; emit REJECTED{id,OUT_OF_STOCK}; continue }
  }
  // pitcher has glasses:
  if (inv.cups<1 || inv.ice<ICE_PER_GLASS) { id=queue.shift(); today.lost.OUT_OF_STOCK++; emit REJECTED; continue }
  serveGlass(); cash += price; today.served++; today.revenue += price; today.cogs += costPerGlass();
  serviceAccrued -= serviceMinutes; id = queue.shift();
  emit CUSTOMER_SERVED{id, price, profit: price-costPerGlass(), recipeScore}; emit SALE; emit CASH; emit INVENTORY
  ```
  **Throughput calibration:** at `SERVICE_TIME_BASE=1.0` the per-day glass ceiling is
  `OPEN_MINUTES / serviceMinutes = OPEN_MINUTES * serveRate` — algebraically identical to the retired
  `serveCredit` cap (`serveRate * dMin` summed over the day) at EVERY `serveRate`, so the economy is
  unchanged while serve-rate upgrades/staff (cashierMult, register, stand bonuses) now visibly speed the
  line. The sale completes/emits at service-completion time (counter arrival), NOT in the spawn tick, which
  is what lets the world play the served beat at the kiosk (via Customers `onServed`).
  IMPORTANT: separate the "brew start" from "brew finish" so brewing genuinely stalls for `brewTime`
  minutes. A clean way: keep `brewTimer` ticking inside `step` (decrement by dMin each step regardless),
  and in `_serve` only START a brew (set brewTimer) when pitcher empty & timer==0 & canBrew; when
  `brewTimer` transitions to 0 with a pending brew, fill the pitcher. Choose one consistent scheme and
  document it in a comment. Avoid infinite loops (the out-of-ingredients branch shifts the queue).
- `_close()` — guard against double-close. `applySpoilage(state)` (fills today.spoilage; honors washout/iceomatic).
  `reputation.endOfDay(state, today.W)`; emit REPUTATION. Assemble **report** and emit DAY_END:
  ```
  report = {
    day, location: LOCATION_BY_KEY[loc].label, weather: {...}, news: news.text,
    served, glassesMade,
    revenue, cogs, rent, wages, adSpend,
    spoilageTotal = ice+lemon+sugar+pitcher, spoilage: {...},
    profit = revenue - cogs - rent - wages - adSpend - spoilageTotal,
    lost: {...}, lostTotal,
    satisfaction, popularity, dSatisfaction, dPopularity,
    forecastAccuracyNote: string,
    netWorth, washout: bool
  }
  ```
  `phase='REPORT'`. Then milestone/win checks: for each MILESTONES not in milestonesHit with
  `netWorth>=m.netWorth` → add + emit MILESTONE; unlock locations whose `unlockNetWorth<=netWorth`.
  If `loc==='stadium' && profit>0` → `stadiumProfitableDays++`. The win bar is difficulty-scaled via the
  DIFFICULTY table (`winNetWorth`/`stadiumWinDays` per mode: easy 7000/3, normal 10000/5, hard 13000/6);
  the `WIN_NET_WORTH`/`STADIUM_WIN_DAYS` constants are only the Normal-mode defaults. If
  `netWorth>=winNetWorth && stadiumProfitableDays>=stadiumWinDays && !won` → `won=true`; emit WIN.
- `startNewDay()` — REPORT→MORNING: `state.advanceDay()`; then emit DAY_START + WEATHER + PRICE + RECIPE +
  CASH + INVENTORY (so the new morning paints). (Does not auto-open.)

`BusinessDay` imports the pure modules (recipe, demand, weather, spoilage, reputation, customerDecision)
and balance + EventBus. The day's `priceFactor/raf/nDay/W/recipeScore` are computed once in `open()` and
stored on the instance/`today` (they are constant within a day).

---

## 8. UI (Phase 1/2 — DOM, take the bus and self-subscribe)

`index.html` must contain (at minimum) these IDs so the JS can bind without guessing:

```
#app-canvas                         the WebGL canvas (z0, fixed, fullscreen)
#ui-root                            overlay container (z10, pointer-events:none)
  #hud                              top bar
    #hud-cash #hud-day #hud-clock #hud-weather #hud-temp #hud-pitcher
    #hud-sat-bar #hud-sat-fill  #hud-pop-bar #hud-pop-fill
    #speed-1 #speed-2 #speed-4     (speed buttons; .active class on current)
    #hud-ticker                    milestone ticker text
  #side-panel                       right column (MORNING controls)
    #forecast  #news-line
    #recipe-lemons #recipe-sugar #recipe-ice   (range inputs) + #recipe-score readout
    #price-input  (range or number) + #price-accept readout
    #restock-list  (buttons injected per ingredient/tier) + per-ingredient on-hand counts
    #ad-select  (buttons/select) ; #staff-cashier #staff-clown (toggles)
    #capacity-readout  ; #btn-open  (OPEN STAND)
  #modal-layer                      modal host (z20)
    (report modal, shop modal, win modal injected here)
```

- **`format.js`** — `money(n)→"$1.23"`, `pct(x01)→"57%"`, `temp(c)→"79°F"` (the sim
  stores temperature in CELSIUS; `temp()` converts to FAHRENHEIT for display only — do
  not change the sim's °C thresholds), `clock(minutes)→"HH:MM"` (09:00 + minutes),
  `weatherGlyph(key)`, `dollarsSigned(n)`.
- **`HUD.js`** — `initHUD(state, bus)`: bind cash/day/clock/weather/temp; satisfaction & popularity bars
  (width % of fills); 3 speed buttons set `state.speed` and toggle `.active`; milestone ticker on MILESTONE.
  On INVENTORY it also paints the `#hud-pitcher` gauge ("Pitcher N/8" + fill bar) from `pitcher.glassesLeft`
  / `GLASSES_PER_PITCHER` (always-on, unlike the MORNING-only side-panel readout).
  Subscribes CASH, TIME, REPUTATION, DAY_START, INVENTORY, MILESTONE.
- **`SidePanel.js`** — `initSidePanel(state, bus, controller)`: wire recipe sliders (write
  `state.setRecipe`, show live `recipeScore` for today's temp, emit RECIPE via controller helper or
  directly recompute), price slider (write `state.setPrice`, show live estimated acceptance using
  `priceFactor(price, willingness(state,weather))`), restock buttons (call `state.buyBulk`, refresh
  counts + cash), ad selector (`state.setAd`), staff toggles (`state.setStaff`), capacity readout
  (max glasses current stock supports), and the **OPEN** button → `controller.open()`. Disable controls
  when phase!=='MORNING'. Re-render its readouts on DAY_START / INVENTORY / CASH. Also paints (programmatic,
  not in index.html): `#staff-readout` (live MORNING wage/effect readout), `#ops-phase-hint` ("available
  before you Open" when disabled), and `#fresh-note` (ingredient freshness / "expires in N days" + at-risk
  warning, sibling after `#ice-note`). No new bus events (ad/staff toggles still emit nothing — §728).
- **`Modals.js`** — `initModals(state, bus, controller)`: on DAY_END show the end-of-day report
  (all report fields, lost-reason breakdown, spoilage lines, sat/pop deltas) with a **NEXT DAY** button →
  `controller.startNewDay()`. A **Shop** button (in HUD or side panel) opens the upgrade/relocation modal
  (list UPGRADES with cost/desc/buy via `state.buyUpgrade`; locations via `state.relocate` with a
  "reputation resets to 40" confirm (`RELOCATE_REP_FLOOR`), gated by `unlockedLocations`). **Location moves
  are phase-gated to MORNING** — the "Move here" buttons render disabled with a "Move between days" hint
  during OPEN/REPORT (mirrors the SidePanel gate at §8), so a mid-OPEN relocate can't desync the running
  day's locked constants or mis-credit the report header / Stadium win counter. Upgrades stay live during
  OPEN (BusinessDay re-reads `derived()` every step). On WIN show a win screen with an "endless mode" continue.
- **`bindState.js`** — `initUI(state, bus, controller)`: query the DOM, call `initHUD`, `initSidePanel`,
  `initModals`. Single UI entry point used by main.

`controller` (built in main) exposes: `open()`, `startNewDay()`, and `recomputeRecipeScore()` helpers as
needed — concretely it is just the `BusinessDay` instance plus a couple of closures. Keep UI's knowledge
of it to `controller.open()` and `controller.startNewDay()`.

---

## 9. Art direction & palette (hex)

Warm, sunny, friendly early-2000s tycoon look; chunky rounded shapes; readable at the ortho diorama scale.

```
SKY_DAY_TOP   #4FA4E0   SKY_DAY_BOTTOM #FFF3C4   SKY_DUSK #F4A259   SKY_NIGHT #1B2A4A
SUN           #FFF1B8
GRASS         #8CC152   SIDEWALK #D9D2C0   ROAD #4A4A4A   CURB #BDB6A6
WOOD_COUNTER  #B5651D   AWNING_RED #D94A3D   AWNING_CREAM #FBF3E0   SIGN_YELLOW #FFD23F
LEMONADE      #FFE14D   LEMON #FFD93B   CHALKBOARD #2E2E2E   CHALK #FBF3E0
BUILDINGS     [#E8C39E,#C9B7A0,#B0C4B1,#D6A0A0,#A9B7C9,#E2CFA6]
CUSTOMER_SKIN [#F1C27D,#E0AC69,#C68642,#8D5524,#FFDBAC]
CUSTOMER_WEAR [#E74C3C,#3498DB,#2ECC71,#9B59B6,#F39C12,#1ABC9C,#E91E63]
```
UI CSS theme: panel bg `#FFF7E6`, accent `#FFD23F`, text `#5A3E1B`, action green `#6BBF59`,
danger `#D94A3D`, info `#4FA4E0`. Rounded 14px corners, soft shadows, chunky buttons.

Feedback bubble glyphs (Customers/VFX): served 😋, BAD_RECIPE 🍋, OUT_OF_STOCK 🚫, LINE_TOO_LONG ⏳,
TOO_PRICEY 💸.

---

## 10. main.js wiring order (Phase 4)

```
1. canvas = #app-canvas; renderer = createRenderer(canvas)
2. { scene, camera, controls, onResize } = createSceneEnv(renderer)
3. lights = createLights(scene); palette = new Palette()
4. world: sky=new Sky(scene); street=new StreetScene(scene,palette);
   stand=new LemonadeStand(scene,palette); weatherFX=new WeatherFX(scene,palette,lights);
   dayNight=new DayNightCycle(lights, sky);
   customers=new Customers(scene,palette,{servicePoint:stand.servicePoint, queueDir:stand.queueDir});
   vfx=new VFX(scene,palette,{anchor:stand.servicePoint}); sfx=new Sfx();
   traffic=new Traffic(scene,palette,{ onCelebrity:(kind,label)=>{ vfx.toast(label); sfx.celebChime(); } });
5. rng = mulberry32((Date.now()^(Math.random()*1e9))>>>0)
6. state = new GameState(rng); initWeather(state); // seed day 1 weather/news
7. bus = new EventBus(); businessDay = new BusinessDay(state, bus)
8. controller = businessDay (UI uses .open()/.startNewDay())
9. initUI(state, bus, controller)
10. subscribe bus -> world:
    WEATHER   -> sky.setWeather(w.key); weatherFX.setWeather(w.key)
    PRICE     -> stand.setPrice(p)
    INVENTORY -> stand.setPitcherFill(pitcher.glassesLeft / GLASSES_PER_PITCHER)   // live pitcher gauge
    CUSTOMER_SPAWN/SERVED/REJECTED/LEAVE -> customers.*
    STOCKOUT  -> vfx.toast(...)
    // NOTE: the +$ coin / ka-ching / pour are NO LONGER fired off SERVED/SALE here — they are routed
    // through Customers' onServed callback so they land AT THE COUNTER (the rig's served beat), not on entry.
11. loop = new Loop({ renderer, scene, camera,
      onFixed: dt => businessDay.step(dt),
      onFrame: dt => { const simDt = state.phase==='OPEN' ? dt*state.speed : dt;   // world tracks speed while OPEN
                       const liveliness = clamp01(businessDay.nDay/400);           // READ-ONLY; main never writes state
                       dayNight.update(state.phase==='OPEN'?state.timeOfDay:0.18);
                       weatherFX.update(simDt); customers.update(simDt, state.speed, liveliness);
                       traffic.update(simDt, state.speed, liveliness); vfx.update(simDt);
                       stand.update(simDt); sky animation; controls.update(dt /* real time */); } })
    // liveliness∈[0,1] from businessDay.nDay (already folds in location baseTraffic × weather trafficMult);
    // gently scales the ambient-pedestrian layer (Customers) + traffic cadence/speed. Read-only — no state writes.
12. window resize -> renderer.setSize + onResize(w,h)
13. businessDay.init(); loop.start()
```

Persistence (localStorage) + sound polish are specified authoritatively in **§12** (iteration 2).
The boot sequence above (§10.13) is replaced by §12.2: `loop.start()` first, then a save-aware
decision that either shows a "Continue / New Game" modal or starts fresh. Persistence stays behind
`try/catch` and never breaks a fresh run; the sim core (`src/sim/*`) remains free of `window`/
`localStorage`/`Date`/`Math.random`.

---

## 11. Definition of done (each agent)

- The file imports only from the import-map (`three`, `three/addons/`) and relative `../sim|engine|world|ui`.
- No `Math.random`/`Date.now` inside `src/sim/*`. No external asset URLs anywhere.
- Exact export names/signatures as above. No console errors on load.
- Pure sim modules are side-effect free (except `weather/spoilage/reputation` which explicitly mutate
  the passed `state`).

---

## 12. Save/Continue & Sound Polish (iteration 2 — AUTHORITATIVE)

This iteration adds (a) localStorage save/continue and (b) a richer procedural-audio layer with a
mute control. It touches a handful of existing files and adds two new ones. **Preserve all existing
behavior**; everything here is additive. The economy/sim math is unchanged.

### 12.1 `src/sim/persistence.js` — PURE save (new; headless-testable)

Imports ONLY from `balance.js` (for key-validation tables). Uses **no** `window`/`localStorage`/
`Date`/`Math.random` (so it round-trips in Node). Exports:

- `SAVE_VERSION = 2` — bump when the snapshot shape changes.
- `SAVE_KEY = 'lst.save'` — the localStorage key (single source of truth; main.js does the I/O).
- `serializeState(state) -> snapshot` — return a JSON-safe plain object of ONLY persistent progress
  (schema below). Convert `Set`→array; deep-copy nested objects/arrays (never alias `state`). Never throws.
- `applySave(state, snapshot) -> boolean` — mutate a freshly-constructed `GameState` to match `snapshot`.
  Returns **false and mutates nothing** if `snapshot` is falsy, `snapshot.v !== SAVE_VERSION`, or a
  required field is missing/wrong-typed. On success: restore every persistent field; rebuild
  `upgrades`/`unlockedLocations` as `Set`s **filtered to keys that still exist** in `UPGRADE_BY_KEY`/
  `LOCATION_BY_KEY` (drop unknown keys defensively); rebuild `milestonesHit` as `Set<number>`; deep-copy
  nested objects; ensure `currentLocation ∈ unlockedLocations` (else fall back to `'suburbs'` and add it);
  call `state.syncInv()`; set `state.timeOfDay = 0`, `state.speed = 1`, `state.resetToday()`, and
  `state.phase = snapshot.phase`. Return true.
- `isContinuable(snapshot) -> boolean` — `!!snapshot && snapshot.v === SAVE_VERSION && (snapshot.phase
  === 'REPORT' || snapshot.day > 1)` (i.e. at least one completed day; a brand-new day-1 morning is not).

Snapshot schema (exactly what `serializeState` returns):
```
{ v: SAVE_VERSION, phase: 'MORNING'|'REPORT',
  day, cash, price, recipe:{lemons,sugar,ice}, adTier, staff:{cashier,clown},
  inv:{lemons,sugar,ice,cups},
  lemonBatches:[{qty,dayBought}], sugarBatches:[{qty,dayBought}], pitcher:{glassesLeft},
  upgrades:[key...], currentLocation, unlockedLocations:[key...],
  locationRep:{ [key]:{satisfaction,popularity} },
  weather:{key,temp}, forecastTrue:[{key,temp},{key,temp}], forecastShown:[{key,temp},{key,temp}], news,
  stadiumProfitableDays, milestonesHit:[number...], won }
```
**Persist inventory** (`inv`/`lemonBatches`/`sugarBatches`/`pitcher`/cups): in this game stock carries
across days (cups roll over; lemon/sugar batches age by `dayBought`), so it is genuine progress.
**Do NOT persist** `rng` (reseeded fresh — only affects weather rolls ≥3 days out, invisible to the
player since the restored `forecastTrue` supplies the next two days), `today`, `timeOfDay`, `speed`.

### 12.2 main.js — autosave + save-aware boot (conductor)

- **Autosave:** `const writeSave = () => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(serializeState(state))); } catch (_) {} };`
  subscribe it to BOTH `Events.DAY_START` and `Events.DAY_END` (the two day-commit points). Attach in
  the §10 subscription block, before any `init()`/`startNewDay()`.
- **Reset hook:** extend `applyWeatherDevHook` (or add alongside it) so `?reset=1` does
  `try { localStorage.removeItem(SAVE_KEY); } catch (_) {}` BEFORE the save is read (hard wipe for tests
  / manual reset).
- **Boot decision** (replaces the unconditional `businessDay.init()` at the old §10.13):
  ```js
  const ui = initUI(state, bus, controller);   // now returns { showStartModal }
  // ...attach writeSave + audio + sfx subscriptions...
  loop.start();                                  // render the lit (empty) diorama behind any modal
  let snap = null;
  try { const raw = localStorage.getItem(SAVE_KEY); if (raw) snap = JSON.parse(raw); } catch (_) {}
  const startFresh = () => { initWeather(state); applyWeatherDevHook(state); businessDay.init(); };
  const resume = () => {
    if (!applySave(state, snap)) { startFresh(); return; }
    if (state.phase === 'REPORT') businessDay.startNewDay(); // advance into next morning (keep finished day)
    else businessDay.init();                                 // repaint the restored morning
  };
  if (snap && isContinuable(snap) && ui && typeof ui.showStartModal === 'function') {
    ui.showStartModal({ snapshot: snap, onContinue: resume,
      onNewGame: () => { try { localStorage.removeItem(SAVE_KEY); } catch (_) {} startFresh(); } });
  } else { startFresh(); }
  ```
  Two resume paths matter: a `MORNING` snapshot re-enters that morning via `init()`; a `REPORT` snapshot
  (player closed on the report screen) advances via `startNewDay()` so the completed day is never lost or
  replayed. `startNewDay()` requires `phase==='REPORT'` (which `applySave` set) and uses the fresh rng to
  roll only the new forecast tail + news. A brand-new player has no continuable save → no modal → the
  first-run experience is unchanged.

### 12.3 `src/audio/Sfx.js` — extend (preserve `resume/sale/pour/setRain` exactly)

Add a master volume/mute layer + new cues. Every new method is guarded (`try/catch`, fail-silent),
builds throwaway nodes routed through `this._master`, and never throws.

- **Volume/mute:** track `_volume` (0..1, default **0.6** to preserve current loudness) and `_muted`
  (default false). Effective master gain = `_muted ? 0 : _volume`. Apply it where the master is created
  in `_ensure()`, and immediately in the setters when the ctx exists (ramp over ~0.05 s to avoid clicks).
  - `setVolume(v01)` (clamp 0..1, store, apply) · `setMuted(bool)` · `toggleMute() -> bool` ·
    `isMuted() -> bool` · `getVolume() -> number`.
- **New cues** (procedural; exact synthesis at the agent's discretion — keep tasteful, non-fatiguing):
  - `purchase()` — bright ascending two-note confirm (~660→880 Hz triangle), peak ~0.16.
  - `error()` — short low "denied" buzz (~150–180 Hz square, ~0.14 s), peak ~0.12.
  - `reject(reason)` — quiet descending two-tone for a balked customer. **MUST self-throttle** (ignore
    calls within ~220 ms of the last `reject`) and stay low (peak ~0.05) — rejections are frequent at 4×.
    `reason` may subtly vary pitch (optional).
  - `milestone()` — celebratory ascending triad/arpeggio (3–4 notes, ~0.5 s, peak ~0.18).
  - `win()` — larger fanfare (arpeggio over ~1–1.5 s, a little shimmer).
  - `dayChime()` — gentle mellow morning bell (soft sine, ~0.6 s decay, peak ~0.1).
  - `openCue()` — short upbeat "open!" blip (~0.3 s).
  - `dayEnd()` — soft descending closing cue (~0.4 s).
  - `thunder()` — low filtered-noise rumble that swells then tails (~1 s); define it regardless, wiring
    is optional (see 12.5).
  - `celebChime()` — a soft celebratory chime for celebrity-vehicle sightings (routed from
    `Traffic`'s `onCelebrity`; see §6 `Traffic.js` and §10).
  `src/audio/*` is browser-only and MAY use `performance.now()` / `ctx.currentTime` for throttling
  (the no-`Date.now` rule is for `src/sim/*` only).

### 12.4 `src/audio/AudioControls.js` (new) + DOM

- `export function initAudioControls(sfx)` — browser glue (DOM + localStorage), fully guarded:
  - Pref key `lst.audio` → `{ muted:boolean, volume:number }`. Load (try/catch); apply
    `sfx.setVolume(pref.volume ?? 0.6)` then `sfx.setMuted(pref.muted ?? false)`.
  - Query `#btn-mute`; if absent, return quietly. Set its initial icon (🔊 / 🔇), `aria-pressed`, and
    `.muted` class to match. On click: `const m = sfx.toggleMute()`; update icon/aria/class; persist
    `{ muted:m, volume: sfx.getVolume() }`.
- `index.html` — add inside `.hud-controls` (next to `#btn-shop`):
  `<button id="btn-mute" class="btn btn-mute" type="button" aria-pressed="false" title="Mute sound">🔊</button>`
- `styles/ui.css` — style `.btn-mute` to match the HUD button language + a dimmed `.btn-mute.muted`
  state; and style the start modal (12.7) reusing the existing `.modal` classes.
- main.js calls `initAudioControls(sfx)` once after `sfx` exists. The existing first-gesture
  `sfx.resume()` unlock stays; a mute click is also a gesture, so audio unlocks on first toggle.

### 12.5 New event wiring (main.js bus → sfx), in the §10 subscription block

```
Events.CUSTOMER_REJECTED -> sfx.reject(reason)
Events.PURCHASE          -> sfx.purchase()
Events.DENIED            -> sfx.error()
Events.MILESTONE         -> sfx.milestone()
Events.WIN               -> sfx.win()
Events.DAY_START         -> sfx.dayChime()   (DAY_START also runs writeSave)
Events.OPEN              -> sfx.openCue()
Events.DAY_END           -> sfx.dayEnd()     (DAY_END also runs writeSave)
```
Optional STORM thunder: add an `onFlash` callback option to `WeatherFX`
(`new WeatherFX(scene, palette, lights, { onFlash })`) invoked at each lightning pulse; main passes
`() => sfx.thunder()`. ONLY if it can be added without disturbing the existing flash logic; otherwise
skip (leave `thunder()` defined but unwired). Existing `sfx.sale()`/`sfx.pour()`/`sfx.setRain()` wiring
is unchanged.

### 12.6 New events — ADD to `src/sim/EventBus.js` `Events` (append, don't rewrite the file)

- `PURCHASE: 'purchase'` — payload `{ kind: 'restock'|'upgrade'|'relocate' }`.
- `DENIED:   'denied'`   — payload `{ reason: 'cash'|'cap'|'owned' }`.

### 12.7 UI emit sites & the start modal

- **`SidePanel.js`** — restock button handler: after `state.buyBulk(key, tierIndex)`, if `res.ok` emit
  `PURCHASE {kind:'restock'}` (in addition to the existing CASH/INVENTORY refresh); else emit
  `DENIED {reason: res.reason}`. (Ad/staff toggles emit nothing new.)
- **`Modals.js`** — shop: `buyUpgrade` ok ⇒ emit `PURCHASE {kind:'upgrade'}`, fail ⇒ emit
  `DENIED {reason: state.has(key) ? 'owned' : 'cash'}`; relocate confirm ⇒ emit `PURCHASE {kind:'relocate'}`.
- **`Modals.js`** — add `showStartModal({ snapshot, onContinue, onNewGame })`: render a modal in
  `#modal-layer` reusing the `.modal`/backdrop/`.open`-refcount infra of the report/shop modals, with the
  game title, a primary **Continue** button labeled with the resume day and cash
  (`resumeDay = snapshot.phase === 'REPORT' ? snapshot.day + 1 : snapshot.day`; show `money(snapshot.cash)`),
  and a secondary **New Game** button (subtle "erases saved game" affordance). Continue → `hideModal` then
  `onContinue()`; New Game → `hideModal` then `onNewGame()`.
- **`bindState.js`** — `initModals` returns `{ showStartModal }`; `initUI` returns that object so main can
  call `ui.showStartModal(...)`. `initHUD`/`initSidePanel` returns are unchanged.

### 12.8 Definition of done (this iteration)

- `npm test` still passes (economy unchanged) AND a new save round-trip assertion passes:
  `serialize → JSON → parse → applySave` reproduces every persistent field; `isContinuable` is correct;
  a `SAVE_VERSION` mismatch is rejected (returns false, no mutation).
- No console errors on load, across a full day, on save→continue, or when toggling mute.
- A returning player (save with a completed day) sees the start modal; **Continue** resumes the correct
  day & cash (inventory/upgrades/reputation intact); **New Game** wipes the save and starts Day 1.
- A brand-new player sees **no** modal (unchanged first run).
- The mute button toggles ALL sound (including rain) and the preference persists across reloads.
- Existing puppeteer tools still pass (a fresh ephemeral browser profile has no save → no modal); tools
  needing a clean slate may append `?reset=1`.
