# 🍋 Citrus City

A fully playable **3D lemonade-stand tycoon** game. Build your empire from a sleepy
suburban driveway to a packed downtown, a tourist-filled old square, and a roaring
stadium — each location with its own scene, traffic, and celebrity vehicles.
Built with **Three.js** (a near-isometric orthographic diorama) over a pure-JavaScript
economic simulation. **No build step**: it loads Three.js from a CDN via a native ES-module
import map and runs straight from the folder.

![morning](tools/smoke-morning.png)

## Run it

Browsers block ES modules + import maps over `file://`, so serve the folder over HTTP:

```bash
npm start            # zero-dependency static server -> http://localhost:8137/
```

…then open <http://localhost:8137/>. Any static server works too
(`python -m http.server 8137`, `npx serve`, the VS Code Live Server extension, etc.).

> `npm install` is **only** needed for the automated tests below (it pulls `puppeteer-core`,
> which drives your installed Chrome). The game itself has **no runtime dependencies**.

## How to play

Each **day** runs in three phases:

1. **Morning (set up).** Check the weather + 2-day forecast and the news headline. Set your
   **recipe** (lemons / sugar / ice per pitcher — the ideal ice rises with temperature), set the
   **price**, **restock** ingredients in bulk (ice melts, lemons/sugar spoil, cups keep), and
   optionally buy **advertising**, **staff**, **upgrades**, or **relocate**. Press **Open Stand**.
2. **Open (watch).** Customers arrive on a midday-peaked curve and decide to buy based on price,
   recipe quality, the queue length, and your reputation — or walk away (and you'll see why). Use
   the **1× / 2× / 4×** speed buttons.
3. **Report (review).** See cups sold, revenue, COGS, spoilage, profit, and how your
   **satisfaction** and **popularity** moved. Press **Next Day**.

Grow your net worth to unlock **Downtown → Old Square → Stadium**. Reach **$10,000** net worth and
run the Stadium profitably to become a **Lemonade Mogul**. (Relocating resets that location's
reputation — popularity has to be re-earned.)

## Architecture

A strict split keeps the simulation deterministic and headless-testable, decoupled from rendering:

```
src/sim/      Pure JS, ZERO Three.js imports — the game's brain (unit/headless testable)
              balance.js (all tunable constants), rng.js (seedable PRNG), EventBus.js,
              recipe / demand / weather / spoilage / reputation / customerDecision,
              GameState.js (the single mutable state), BusinessDay.js (the day lifecycle)
src/engine/   Three.js plumbing: Renderer, SceneEnv (ortho camera + OrbitControls), Lights,
              Loop (fixed-step), Palette (cached materials/geometries)
src/world/    The diorama: Sky, StreetScene, LemonadeStand, Weather (rain/clouds/storm),
              DayNightCycle (owns day-arc + weather look), Customers (pooled rigs + queue), VFX
src/ui/       DOM overlay: HUD, SidePanel, Modals, bindState; format helpers
src/audio/    Sfx (procedural Web Audio — no asset files)
src/main.js   The single conductor: builds everything and wires the EventBus
```

The sim emits events; the world (driven by `main.js`) and the UI (self-subscribed) react. The sim
never imports Three, so the whole economy is testable in Node. See **`CONTRACT.md`** for the full
integration contract (state shape, event payloads, every module signature, the simulation
algorithm, scene/DOM conventions, and the art palette).

## Tests

```bash
npm test             # headless economy + contract conformance (pure Node, no browser)
npm run smoke        # loads the game in real Chrome: WebGL, HUD, interactivity, screenshots
node tools/playthrough.mjs    # full loop: buy -> open -> report -> next day -> shop (screenshots)
node tools/weathershots.mjs   # captures each weather via the ?weather=KEY dev hook
```

`npm test` verifies the spec's economic claims: Day-1 is solvable (~$10 profit), price has an
interior optimum (~$25/day peak around $0.90–$1.00, worse when cheaper *or* pricier), and a 10-day
run stays stable.

**Dev hook:** append `?weather=STORM` (or `SUNNY_HOT/SUNNY/CLOUDY/RAIN`, optional `&temp=NN`) to
force the opening weather for testing.
