# HANDOFF — Per-Location Scenes (Scene Switching, Themed Traffic & Celebrities)

**Date:** 2026-06-14
**Game:** Lemonade Stand Tycoon (`E:/Work Research Projects/ThreeJSGame`)
**Author:** handoff synthesis (4 grounded investigators: R1 location/relocation trigger, R2 scene re-theme mechanism, R3 per-location traffic/celebs/peds, R4 creative brief)
**Status:** READY TO EXECUTE — fan out implementation agents per the Execution Plan (§5). Investigation-only; no code was edited.
**Builds on:** the **gameplay-wiring pass** (`HANDOFF-gameplay-wiring.md`: sim-side service time, upgrade-scaled queue, at-counter `onServed`, speed-scaled world dt) and the **world-feel pass** (`HANDOFF-world-feel.md`: NEW `Traffic.js` pooled cars + 3 celebrity vehicles, `StreetScene`'s frozen `LAYOUT`, props moved to the sidewalk edge, stand moved toward the street → `servicePoint (1.6,0,4.9)`, ambient pedestrians scaled by a read-only `liveliness`, HUD on one row) — **both already shipped this session.** This pass extends those, it does not redo them.

## 1. Context

The owner has four playable LOCATIONS (`suburbs` / `downtown` / `oldsquare` / `stadium`) that the player unlocks by net worth and relocates to. Relocating already changes the SIM (rent, traffic, willingness-to-pay, patience) — that path is correct and verified end-to-end. **But the 3D scene never changes: the same `StreetScene`, the same `Traffic`, the same props appear at every location.** Four investigators traced the location system, the scene-construction/re-theme mechanism, the traffic/celebrity roster, and the creative direction through the *current* code. This document is the synthesized, **executable** result: a future orchestration session should be able to fan out implementation agents from §5 without re-investigating.

> **Owner's verbatim brief (2026-06-14):**
> "theres other locations but when i go to them the scene doesnt change to represent the new scene so we need a way to switch between the scenes ... write a handoff so i can get the next agent orchestrator started on implementing the different scenes for when the user unlocks new locations, it would be cool if they all had their own unique celebrities and traffic too to represent those scenes, this is our time to be creative and funny. but lets leave that to the next agent to do that sort of research into fun things to do for this game to kind of round it out a bit more too after all these gameplay loop improvements."

**Crucial architectural framing (do NOT violate — these are the same guardrails the prior two passes locked):**
- `src/world/*` modules (`StreetScene`, `Traffic`, `Customers`, `LemonadeStand`, `Sky`, `DayNightCycle`) stay **bus-free, pooled (no per-frame allocation), and READ-ONLY on sim state** (CONTRACT §6). They are driven ONLY by `src/main.js` calling their methods.
- **Do NOT change the deterministic sim** (`decide()` / the ledger / `BusinessDay`) and **do NOT touch `balance.js`.** This pass is **world/UI presentation only**, so `tools/balance-probe.mjs` output must stay **BYTE-IDENTICAL** to baseline (this is the proof the sim ledger was untouched).
- **WORLD-VISUAL theme data lives in WORLD modules, NOT `balance.js`.** `balance.js` is sim/economy-only and has no Three imports; the only thing that crosses the sim→world boundary is the **location KEY string** (`'suburbs'` / `'downtown'` / `'oldsquare'` / `'stadium'`), which already exists in `LOCATIONS` (`balance.js:152-161`).
- **Celebrities EVOKE via shape/color only — NO trademark logos or text** (locked in `HANDOFF-world-feel.md:26`; the existing `CELEB_LABEL` wording at `Traffic.js:91-95` is the deliberately-generic template).
- **The frozen `LAYOUT` geometry is the shared contract** (`StreetScene.js:74-96`): `servicePoint`, queue lanes, road lanes, sidewalk/walk-lane Z bands. `Traffic.js` and `Customers.js` import these at module load and will NOT re-read them. Re-theming may change **colors / building shapes / props / landmarks / sky tint / traffic rosters** — it must **NEVER** change `LAYOUT` geometry or the scene desyncs.

`CONTRACT.md` is the integration spec; all file:line anchors below were taken from the four investigators and **spot-verified against the working tree on 2026-06-14.**

> **Owner design decisions to settle BEFORE execution** — see §7. The owner has explicitly **delegated the creative content research to the implementing agent** (§6 is a SEED + an open mandate, not a fixed spec). The TECHNICAL SPINE (§4, the switch mechanism) is settled and should be built as written.

---

## 2. Executive summary

**One missing capability → one technical spine + one open creative track.** The sim already knows where the player is; the world has never been told. The fix is a small, sim-safe **trigger + a per-location re-theme mechanism** in the world modules, plus a per-location **theme table** that the implementing agent fills in with creative content.

### Shared root cause (this collapses the whole problem)

**NO `src/world/*` module reads `state.currentLocation`, and no event re-themes the world on relocate.** (Confirmed by grep over `src/world/*` — the only hits were the word "alloc**ation**".) Concretely:
- `StreetScene` builds the ground/pavement/buildings/props ONCE in its constructor (`StreetScene.js:116-128`) and has **no `setLocation()`/`update()`** — its only method surface is the constructor. `main.js` even marks it static with `void street;` (`main.js:275`).
- `Traffic`'s roster is **global module-level frozen consts** — `REGULAR_KINDS` / `CELEB_KINDS` / `CELEB_LABEL` / `BUS_BODY` (`Traffic.js:87-98`), read in exactly one method, `_spawn()` (`Traffic.js:224-239`). Same cars everywhere.
- The only sim event that carries the location key today is **`DAY_START`** (`{ ..., location: state.currentLocation }`, `BusinessDay.js:620-627`), and `main.js` subscribes it only for autosave + a day chime, **never to drive the world.**
- `relocate()` (`GameState.js:333-339`) is pure state mutation that emits **nothing**; the relocate ACTION surfaces on the bus only as `PURCHASE { kind:'relocate' }` (`Modals.js:404`), which does **NOT** carry which location was chosen.

### The trigger insight (why two hooks, not one)

`DAY_START` fires on **fresh boot, resume (MORNING or post-REPORT next-day), and every `startNewDay()`** — i.e. every entry into a MORNING — and it already carries `location`. That covers boot/load/continue/new-day **for free, with zero sim code.** BUT `relocate()` happens DURING the MORNING the player is already standing in (*after* that morning's `DAY_START` already fired), so a `DAY_START`-only hook would leave the scene STALE for the rest of the current morning and the whole OPEN day they just moved into. **So the live in-MORNING relocate needs its own immediate signal.** Relocation is hard MORNING-gated in `Modals.renderLocations` (`Modals.js:349, 381-387`), so the world switch never has to interrupt a running OPEN day — both triggers are MORNING/between-days only, satisfying the "never per frame" constraint.

### Single highest-impact deliverable

**The TECHNICAL SPINE (§4 / GROUP TRIGGER + GROUP STREETSCENE): the scene-switch trigger + `StreetScene.setLocation(key)` re-theme.** Once the scene visibly changes on relocate, the owner's core complaint is solved; themed traffic/celebs (GROUP TRAFFIC) and ambient peds layer on top. The creative content (§6) is intentionally left open for the implementing agent.

---

## 3. Prioritized feature list

| Rank | Owner ask | Title | Category | Primary files |
|---|---|---|---|---|
| **1** | "a way to switch between the scenes" | **Scene-switch TRIGGER** — world learns the player relocated (live + on load) | sim-safe wiring | `src/sim/EventBus.js`, `src/ui/Modals.js`, `src/main.js` |
| **2** | "each scene represents the new location" | **`StreetScene.setLocation(key)`** re-theme (ground/road/buildings/props/landmark) | NEW world method | `src/world/StreetScene.js`, `src/world/locationThemes.js` (NEW) |
| **3** | "their own unique celebrities and traffic" | **`Traffic.setLocation(key)`** per-location regular + celebrity roster | NEW world method | `src/world/Traffic.js`, (opt) `src/audio/Sfx.js`, `src/main.js` |
| 4 | (implied "represent those scenes") | Per-location **sky/light/fog tint** | NEW world method | `src/world/DayNightCycle.js` |
| 5 | (optional polish) | Per-location **ambient pedestrian** look | NEW world method | `src/world/Customers.js` |
| 6 | "be creative and funny … round it out" | **CREATIVE BRIEF + open research mandate** (delegated to implementer) | content/research | §6 (all of the above) |

> Ranks 1–2 are the load-bearing spine (solve the core complaint). Rank 3 is the owner's explicit "unique celebrities and traffic" ask. Ranks 4–5 are polish that deepen the "this place is different" feel. Rank 6 is the open creative track the owner deliberately delegated.

---

## 4. The TECHNICAL SPINE (concrete & executable)

This is the settled mechanism. Build it as written; pour the creative content (§6) into the theme table.

### 4.1 The scene-switch TRIGGER (recommended: ONE new event + reuse `DAY_START`)

Cover **every path** with two hooks that resolve to one idempotent world call:

**(a) LIVE relocate (the in-MORNING case `DAY_START` can't see).** Add ONE new lightweight sim Event and fire it from the relocate handler:
- **`EventBus.js`** (the registry at `EventBus.js:4-26`): add a line
  ```js
  LOCATION: 'location:change', // { location } — a LOCATIONS key string
  ```
  This is purely additive: no existing emitter/handler changes, `decide()`/ledger/`BusinessDay` untouched, so the balance-probe stays byte-identical.
- **`Modals.js`** in the `renderLocations()` click handler — right after `state.relocate(loc.key)` and the existing `REPUTATION` + `PURCHASE` emits (`Modals.js:397-405`), add:
  ```js
  bus.emit(Events.LOCATION, { location: loc.key });
  ```
  `Modals.js` already imports `Events` and owns the relocate UX; this is the lowest-friction hook and is already MORNING-gated (`Modals.js:349`).

**(b) BOOT / LOAD / CONTINUE / NEW-DAY.** Reuse the EXISTING `Events.DAY_START` (payload `.location`, `BusinessDay.js:625`). `main.js` subscribes it and re-asserts the scene from the restored/current key — no new sim code. Persistence already restores `currentLocation`, filters unknown keys to `LOCATION_BY_KEY`, and enforces `currentLocation ∈ unlockedLocations` (`persistence.js:187-208`); both `resume()` paths emit `DAY_START` carrying the restored key, so save/continue is covered automatically.

**Why two hooks, not one:** `DAY_START`-only misses the live in-MORNING relocate (scene stays stale until the next day). The new `LOCATION` event handles the instant relocate; `DAY_START` handles boot/load/new-day. Make the world call **idempotent** (early-return if key unchanged) so the double-coverage in some paths (relocate → OPEN → next-day `DAY_START`) is a free no-op.

> **DO NOT** move the emit into `GameState.relocate()` — `GameState` has no bus and must stay pure sim. **DO NOT** drive the world off `PURCHASE { kind:'relocate' }` — it doesn't carry the location key. **Confirm** no `SidePanel` path also calls `state.relocate()` without emitting `LOCATION` (the relocate UI is MORNING-gated; if a second call site exists, add the emit there too — see §7).

### 4.2 `main.js` wiring (the SOLE sim→world bridge — single owner)

All world instances are already in scope in the §10 bus→world block (`main.js:321-374`; constructed §4 at `main.js:248-296`). Add one helper + two subscriptions, mirroring the existing `WEATHER` handler pattern (`main.js:330-336`):

```js
// §10 bus -> world: per-location scene switch (idempotent; MORNING/boot only)
let _lastLocationKey = null;
const applyLocation = (key) => {
  if (!key || key === _lastLocationKey) return; // idempotent change-guard
  _lastLocationKey = key;
  street.setLocation(key);
  traffic.setLocation(key);
  dayNight.setLocation(key);          // optional (Rank 4)
  customers.setAmbientLocation?.(key); // optional (Rank 5)
};
bus.on(Events.DAY_START, ({ location }) => applyLocation(location)); // boot/load/new-day
bus.on(Events.LOCATION,  ({ location }) => applyLocation(location)); // live relocate
```
Remove the `void street;` static stub (`main.js:275`) once `street` has a method `main` calls. The change-guard is **required**: `DAY_START` fires every morning, so without it the scene would rebuild every single day (and churn the InstancedMesh) — wasteful and a stutter risk.

### 4.3 `StreetScene.setLocation(key)` — the re-theme mechanism

**Recommended approach: rebuild-on-relocate (NOT prebuild-all-and-toggle-visible).** Relocation is MORNING-only and rare; the diorama is tiny (1 grass plane + 3 slabs + ~18 dash boxes + 1 `InstancedMesh` of 14 + ~5 props); ALL geometries/materials are Palette-cached/shared. A full rebuild is microseconds and leaks nothing **if you dispose the one scene-OWNED GPU resource.** Prebuilding 4 themes would multiply the InstancedMesh GPU buffers ×4 and keep 3 idle skylines resident for no benefit.

**The Palette-cache caveat (load-bearing — get this right or you leak/corrupt):**
- The **ONLY** scene-owned GPU resource `StreetScene` creates is the backdrop `InstancedMesh` (`this.buildings`, built `StreetScene.js:196-249`). Its `instanceMatrix` + `instanceColor` BufferAttributes are **NOT** in the Palette cache. On every rebuild you **MUST** call `this.buildings.dispose()` before dropping the ref, or each relocate leaks one instanced-buffer set.
- **Everything else** (ground plane, slabs, dashed road line, all props) is built from `palette.geo()` / `palette.mat()` (`StreetScene.js:146-188, 255-395`) — **shared and cache-owned.** A rebuild must only `scene.remove` + drop refs for those; **NEVER** call `.dispose()` on a `palette.geo()`/`palette.mat()` result and **NEVER** call `palette.dispose()` (it frees everything globally and would corrupt the stand/customers/traffic/weatherFX that share the cache, `Palette.js:49-97`).

**Method shape:**
```js
setLocation(key) {
  const theme = LOCATION_THEMES[key] || LOCATION_THEMES.suburbs; // fallback
  if (key === this._currentKey) return;     // idempotent (main also guards)
  this._currentKey = key;
  // teardown: dispose ONLY the scene-owned InstancedMesh; scene.remove the rest
  this.buildings?.dispose();
  // remove all current children of this.group / clear refs (do NOT dispose cached geo/mat)
  // rebuild ground/pavement/buildings/props/landmark from `theme`:
  //   colors  -> palette.mat(theme.<color>, …)   (mints a few new cached mats — fine)
  //   heights -> per-instance from theme.buildingHeight
  //   palette -> theme.buildingPalette
  //   props   -> theme.propLoadout + theme.landmark builder
}
```
Refactor the constructor to call `setLocation(initialKeyOrSuburbs)` so there is one build path. **Keep the frozen `LAYOUT` geometry constants identical for every theme** — vary look only. Any NEW per-location geometry (a landmark mesh) must go through `palette.geo()` with a **stable key** so it is cached, shared, and never per-frame allocated. Keep landmark footprints within the ±20 shadow-cam bounds (`Lights.js:41-44`) or mark large backdrop landmarks `castShadow=false`.

### 4.4 The per-location THEME table — a NEW world module (NOT `balance.js`)

Create **`src/world/locationThemes.js`** exporting a frozen table keyed by the sim `LOCATIONS` keys:
```js
export const LOCATION_THEMES = Object.freeze({
  suburbs:   { /* WORLD-VISUAL data only */ },
  downtown:  { … },
  oldsquare: { … },
  stadium:   { … },
});
```
**Keys MUST exactly match the sim `LOCATIONS` keys** (`balance.js:153-159`: `suburbs`/`downtown`/`oldsquare`/`stadium`) — a typo silently falls back to suburbs. Each theme object holds **presentation only** (no Three import needed beyond hex/number data, no bus, no sim import). Suggested shape (the implementing agent fills the values per §6):
```
{
  // StreetScene look
  groundColor, roadColor, sidewalkColor, curbColor, roadLineColor,
  buildingPalette: [hex…], buildingCount, buildingHeight: { min, max }, buildingSpanX,
  propLoadout: ['lamp','bench','tree','trash', …signature props],
  landmark: 'builderId' | null,          // optional hero piece per location
  // sky/light/fog nudge (consumed via DayNightCycle, see 4.6)
  skyTint: { top, bottom, fog },
  // traffic roster (consumed by Traffic.setLocation, see 4.5)
  traffic: {
    regular:  [KIND…], regularWeights?: […],
    celebs:   [KIND…], celebLabels: { [kind]: 'toast' }, celebSoundKey?: { [kind]: 'sfxName' },
    bodyColors?: [hex…], busBody?: hex,
    celebChance?: number, busChance?: number, cadence?: { min, max },
  },
  // optional ambient ped palette (Customers, see 4.7)
  pedWear?: [hex…], pedSkin?: [hex…],
}
```
A single shared module (rather than per-module inline consts) is recommended because `StreetScene`, `Traffic`, and `Customers`/`DayNightCycle` all key off the same four location strings — it parallels how `LAYOUT` is the shared geometry source.

### 4.5 `Traffic.setLocation(key)` — per-location rosters (NO rebuild)

The roster lives in exactly four module consts read in exactly one method, `_spawn()` (`Traffic.js:224-239`). Pooling is **shape-based, not roster-based**: `_buildRig()` (`Traffic.js:324-440`) builds a SUPERSET rig once per pool slot (every possible part), and `_shape()` (`Traffic.js:447-571`) only toggles visibility/position/cached-material. **Therefore a roster that RE-MIXES existing shapes (different archetype weights, celeb subset, body-color palette, labels, sounds, chances) costs ZERO new allocation.**

```js
setLocation(key) {
  this._roster = ROSTERS[key] || ROSTERS.suburbs; // or LOCATION_THEMES[key].traffic
}
```
Then rewire `_spawn()` to read from `this._roster` instead of the module consts:
- celeb pick from `this._roster.celebs`, regular from `this._roster.regular` (optionally weighted),
- `const chance = this._roster.celebChance ?? CELEB_CHANCE` (`Traffic.js:56`), `busChance ?? BUS_CHANCE`,
- body color from `this._roster.bodyColors ?? COLORS.CUSTOMER_WEAR`, bus from `this._roster.busBody ?? BUS_BODY`,
- celeb label from `this._roster.celebLabels[kind]`.

Default `this._roster = ROSTERS.suburbs` in the constructor so behavior is unchanged before the first `setLocation`. **Leave already-on-screen vehicles to drive off naturally** (they retire within a few street-seconds at `SPEED_MIN..MAX` over `offscreenX≈26`); `setLocation` only changes what the NEXT `_spawn` reads — do **NOT** iterate the active pool to reshape (that pops). Do **NOT** reset `_celebActive` in `setLocation` (`Traffic.js:259-272`) or two celebs could overlap. Guard against empty arrays (a location with no celebs sets `celebChance:0`; `regular` must always have ≥1 kind).

**Adding genuinely NEW vehicle silhouettes** (e.g. a limo, ice-cream truck, horse-cart) is the one thing that costs GPU resources: add the new parts to the SUPERSET `_buildRig()` (built once per the 7 pool rigs) + a new case in `_shape()` + new `KIND` ids. Pay this once up front for the union of all locations' shapes — **never per spawn, never per frame.** Reuse existing primitives (scaled `body`/`cabin`/`tallBox` + 1–2 small props) where possible; cap genuinely-new silhouettes (~3–4 total) to keep `_buildRig` lean (see §7).

**Per-location celeb SOUND** stays out of `Traffic` (it must remain bus/sound-free). The themed seam already exists: `onCelebrity(kind, label)` (`Traffic.js:262`) is wired in `main.js:285-291` to `vfx.toast(label) + sfx.celebChime()`. To theme the sound, switch on `kind` (or a roster `celebSoundKey`) in `main.js`'s callback and call a chosen `Sfx` cue. New `Sfx` cues are just more throwaway-node methods like `celebChime()` (`Sfx.js:295-319`) — keep them fail-silent.

### 4.6 `DayNightCycle.setLocation(key)` — per-location sky/light/fog tint (Rank 4, optional)

`DayNightCycle` is the **single owner** of sky+light+fog color; it recomputes them every frame from its `_c*` anchors (`DayNightCycle.js:65-110, 145-221`). `Sky`'s dome colors are overwritten every frame by `DayNightCycle.setSky` (`Sky.setWeather` is already a documented no-op for exactly this reason). **So a per-location tint MUST flow through `DayNightCycle`, never set directly on `Sky`, or it silently won't stick.** Add `setLocation(key)` (or `setLocationTint(theme.skyTint)`) that stores a per-location tint and composes it inside `update()` alongside the existing weather modifier — same cadence/owner as `setWeather`. Keep it subtle for v1; a dramatic "stadium night-game floodlights" look would need a deeper change to the daylight arc (leave as creative latitude, §7).

### 4.7 `Customers.setAmbientLocation(key)` — per-location ambient peds (Rank 5, optional)

The ambient pedestrian layer is a separate pool (`AMBIENT_POOL=10`, density scaled by the read-only `liveliness`, `Customers.js:105-116`). `_randomizeAppearance` sets each rig's `skinMat`/`wearMat` colors from `COLORS.CUSTOMER_SKIN`/`CUSTOMER_WEAR`. Those materials are **per-rig (not Palette-cached)**, so recoloring per spawn is already allocation-free. Add `setAmbientLocation(key)` that stores `this._ambientWear`/`this._ambientSkin` arrays (from `theme.pedWear`/`pedSkin`, defaulting to the existing COLORS arrays) and have `_randomizeAppearance` read them. Pure color swap; the bigger visual win is StreetScene + Traffic, so this is genuinely optional for v1.

### 4.8 What stays UNCHANGED
- **`LemonadeStand`** is the player's constant hero stand — keep it location-agnostic (recommended; a per-location stand dressing is a creative-latitude stretch, §7).
- **`SceneEnv`** camera framing is fixed by contract (`VIEW_SIZE=14`, `CAMERA_POS`, `LOOK_AT`) and tuned to the offscreen-spawn math — **leave untouched** (no per-location framing).
- **The frozen `LAYOUT`** geometry (`StreetScene.js:74-96`) — identical for all four locations.
- **All of `src/sim/*`** including `balance.js` `LOCATIONS` (stays byte-identical for the probe).

---

## 5. Suggested execution plan for the future session

Group by **DISJOINT files** so parallel agents don't collide. `main.js` is the shared hotspot — designate a single owner, exactly as the prior two handoffs did.

### Execution groups (parallelizable)

- **GROUP TRIGGER — the switch wiring [`src/sim/EventBus.js`, `src/ui/Modals.js`, `src/main.js`].** Adds `Events.LOCATION` (additive registry line), the `bus.emit(Events.LOCATION, …)` in the relocate handler, and the `applyLocation` helper + two `bus.on` subscriptions in `main.js`. **This agent is the `main.js` OWNER** — all `main.js` edits (including the `setLocation` calls the other groups need) route through it. Sim-safe: no `decide()`/ledger/`BusinessDay` change → probe stays byte-identical.
- **GROUP THEMES — the shared theme table [`src/world/locationThemes.js` (NEW)].** Authors `LOCATION_THEMES` keyed by the four sim location keys with the shape in §4.4. Fully disjoint (new file). **Sequence this FIRST or in lockstep** — GROUP STREETSCENE and GROUP TRAFFIC both import it. This is where most of the §6 creative content lands.
- **GROUP STREETSCENE — the re-theme mechanism [`src/world/StreetScene.js`].** Adds `setLocation(key)` (rebuild-on-relocate, dispose ONLY `this.buildings`, keep `LAYOUT` frozen), refactors the constructor to call it, and builds themed ground/pavement/buildings/props/landmark from `LOCATION_THEMES`. Disjoint file; depends on GROUP THEMES' table shape.
- **GROUP TRAFFIC — per-location rosters [`src/world/Traffic.js`, opt `src/audio/Sfx.js`].** Adds `setLocation(key)` (re-point roster, NO rebuild), rewires `_spawn()` to read `this._roster`, adds any new celeb silhouettes to the `_buildRig` superset + `_shape` cases, and (optional) new themed `Sfx` celeb cues. Hands its one `onCelebrity` callback tweak (sound-by-`kind`) to the `main.js` owner.
- **GROUP SKY — per-location tint [`src/world/DayNightCycle.js`] (Rank 4, optional).** Adds `setLocation(key)`/`setLocationTint` composed inside `update()`. Disjoint file; hands its `dayNight.setLocation(key)` call to the `main.js` owner.
- **GROUP PEDS — ambient ped look [`src/world/Customers.js`] (Rank 5, optional).** Adds `setAmbientLocation(key)`. Disjoint file; hands its `customers.setAmbientLocation(key)` call to the `main.js` owner.

> **`main.js` is the conflict hotspot** (GROUP TRIGGER's helper + every group's `setLocation` call converge there). **Designate ONE agent as the `main.js` owner** (the GROUP TRIGGER agent) and route all `main.js` edits through it; the other groups produce their world-module changes and hand the one-line `main.js` call to the owner to integrate.
> **`balance.js` is NOT touched** in this pass — all theme/roster data lives in `src/world/locationThemes.js` (and/or Traffic-local consts). If any change unexpectedly alters the probe, a sim file was touched by accident — stop and investigate.

### Recommended order

1. **GROUP THEMES** — author the table shape + starter content first so the consumers have something to read (can stub values and refine).
2. **GROUP TRIGGER** — wire the event + `main.js` helper (can land against a stubbed `setLocation` that just stores the key) so the switch path is testable end-to-end early.
3. **GROUP STREETSCENE** — the highest-impact visible change; build against the THEMES table.
4. **GROUP TRAFFIC** — the owner's "unique celebrities and traffic" ask; parallel with STREETSCENE once THEMES exists.
5. **GROUP SKY / GROUP PEDS** — optional polish, last; fold their `main.js` calls into the owner.

### Playtest vs. automated

- **Need a manual/visual playtest:** scene visibly changes on relocate (live, not next-day); each location's StreetScene look differs; each location's traffic + celebrities differ; sky/light tint reads per location; ambient peds differ (if done); save/continue restores the right scene.
- **Can be automated/headless-asserted:** `balance-probe.mjs` byte-identical (proves sim untouched); `npm test` green; Traffic pool size never grows over repeated relocations (no per-frame allocation); only one celebrity on screen at a time after a roster swap; `applyLocation` is a no-op when the key is unchanged (change-guard).

---

## 6. CREATIVE BRIEF — starter themes + open "round it out" mandate (DELEGATED to the implementing agent)

> **HOW TO READ THIS:** every item below is a **STARTING POINT, not a spec.** The owner explicitly wants the implementing agent to **research fun/funny content and expand freely** within the locked guardrails (world/UI-only or provably sim-safe; pooled/bus-free/read-only; **evoke-via-shape/color, NO trademark logos or text**; `balance.js` untouched so the probe stays byte-identical; `LAYOUT` geometry never changes). Be creative and funny — that's the assignment.

The four locations' SIM personalities are the canonical "voice" each scene must echo (`balance.js:152-161`):

**SUBURBS** (`suburbs` — "Your driveway", rent 0, traffic 110, sleepy/patient).
- *Scene seed:* soft daytime palette, bright kelly-green lawns, beige sidewalks, pastel single-story gabled houses, picket fences, a leafy oak; sparse low skyline. Landmark vibe: a giant friendly mailbox, a sprinkler rainbow, or a tire-swing.
- *Traffic seed:* mostly sedans/hatchbacks/minivans + the existing school bus, a slow bicycle, an occasional ride-on lawnmower puttering by. Low `celebChance`.
- *Celeb seed (evoke only):* an ice-cream truck (boxy van + a cone/jingle prop on the roof) — "The ice-cream truck! ... wrong frozen treat, buddy."; a comically over-packed moving van shedding boxes; a soapbox-derby racer.

**DOWNTOWN** (`downtown` — office lunch crowd, rent 25, traffic 300, pays well/impatient).
- *Scene seed:* cooler blue-grey glass-and-steel palette, TALL dense skyline (raise building height band + tighten spacing), reflective windows, a painted crosswalk + hot-dog/news-stand silhouette, fewer trees. Landmark vibe: a clock tower, a fountain plaza, or a too-tall skyscraper.
- *Traffic seed:* yellow taxis, black town cars, delivery vans, a city transit bus, courier bikes. Mid `celebChance`.
- *Celeb seed:* a stretch limo (elongated body box) — "A limo! Someone fancy is in town."; the existing cyber-wedge (fits downtown perfectly); a hot-dog-cart-on-wheels honking by.

**OLD SQUARE** (`oldsquare` — tourists/market, rent 55, traffic 520, big easygoing crowds).
- *Scene seed:* warm terracotta/cream + cobblestone ground tint, shorter ornate buildings with arches/awnings, striped market stalls, café umbrellas, string-light bunting, flower boxes. Landmark vibe: a stone fountain, a bell/clock tower, a carousel, or a square statue on a plinth.
- *Traffic seed:* scooters/Vespa shapes, vintage cars, an open-top tour bus, a tiny three-wheeled delivery truck, a gelato cart. Slow cadence.
- *Celeb seed:* a horse-drawn carriage or pedal trolley (slow); a gleaming vintage roadster — "A gorgeous classic roadster purrs past."; a parade float (flower-covered flatbed, confetti); a tiny clown car that comically never stops unloading.

**STADIUM** (`stadium` — game-day peak, rent 110, traffic 820, biggest/thirstiest/zero patience, "the big leagues where the win is decided").
- *Scene seed:* bold saturated team-color palette, a giant tiered stadium-bowl silhouette in the backdrop with floodlight pylons + a glowing jumbotron block, banners/pennants, tailgate grills, foam-finger props, big parking-lot asphalt tint. Landmark vibe: the stadium bowl + floodlights, or a giant inflatable mascot arch.
- *Traffic seed:* dense fast cars, extra team-shuttle buses, tailgate pickups with grills in the bed, an RV, a police-escort car with a light bar. High `celebChance`, faster cadence.
- *Celeb seed:* the existing monster truck (finally at home) — "A MONSTER TRUCK rumbles into the lot!"; a zamboni-style resurfacer; a blimp-on-a-flatbed; a mascot-mobile (golf-cart with an oversized foam head).

**Per-location body-color & sound seeds:** suburbs = muted pastels + a tinny ice-cream-truck jingle; downtown = sleek black/silver/white fleet + a classy horn toot; old square = warm vintage creams/maroons; stadium = two clashing team colors so the street reads "game day" + a low engine rumble for the monster truck. Coordinate car palettes with the ambient-ped palette per location so the diorama still reads cohesive.

### Open "round it out" research track (candidate directions — pick, expand, replace freely, all within the guardrails)

1. **Cross-location running gags:** a recurring "lost tourist" van with a different confused toast at each location; a smug "rival lemonade truck" that drives past anywhere.
2. **Location flavor text:** a per-location welcome toast on arrival (purely cosmetic — note that news strings which feed demand are SIM and out of scope).
3. **Signature landmarks + rng-picked variety props** per location.
4. **Rare timed events:** a parade/blimp/motorcade rarer than the per-car celeb roll, world-timed, surfaced via the existing `onCelebrity`-style toast+chime path.
5. **Per-location ambient sound beds** (suburban birds, downtown hum, plaza chatter, stadium roar) layered on the existing fail-silent `Sfx` — additive, no sim.
6. **NPC cameos** in the ambient ped layer that fit each locale (jogger, dog-walker, juggler, face-painted fan).
7. **Weather-tinted scene skins:** reuse the existing `WEATHER` signal to shift palette/props (umbrellas in RAIN) — world-only.
8. **A transition flourish on relocate** (camera dip / fade / "moving day" truck) instead of an instant pop — world/UI-only either way (see §7).

> **Anything that brushes `balance.js`, `decide()`, the ledger, or `BusinessDay` is OUT OF SCOPE** and would break the byte-identical probe guarantee. Within those lines: go be funny.

---

## 7. Top owner design decisions to settle BEFORE execution

These are the investigators' load-bearing open questions; settle them up front so the agents don't guess:

1. **Switch timing on relocate — instant vs next-day.** Recommended: **instant** (wire the live `Events.LOCATION` path so the player SEES where they moved the moment they confirm). Confirm, vs. accepting the simpler `DAY_START`-only switch on the next Open.
2. **Transition style — instant pop vs a flourish** (camera dip / fade / "moving day" truck). Recommended instant for v1; flourish is a creative stretch.
3. **Celebrity vehicle SETS — per-location distinct vs a global set with per-location weights.** Per-location distinct sets give the strongest "this place is different" feel (stadium mascot-mobile, oldsquare horse-cart, downtown limo) but cost new `_buildRig` superset parts. **How many genuinely-new silhouettes is the perf budget willing to add?** (Each new shape is built ×7 pool rigs; recommend a cap of ~3–4 distinctive new celeb shapes total, reusing existing primitives elsewhere.)
4. **Scene scope per location — distinct ground/road/skyline vs a shared base with swapped props/accents/landmark.** Recommended hybrid: shared themed base (recolor) + one signature landmark per location. (`LAYOUT` geometry stays fixed either way.)
5. **Sky/light differentiation strength** — subtle per-location tint (recommended v1) vs a dramatic stadium "night-game floodlights" variant (needs a deeper daylight-arc change — defer as creative latitude).
6. **Ambient peds & stand dressing** — re-theme per location too, or is StreetScene + Traffic enough for v1? Recommended: street + traffic is the core; ambient peds are cheap optional polish; keep `LemonadeStand` constant (it's the player's hero stand).
7. **SidePanel relocate path** — confirm `SidePanel` does NOT expose a relocate action that bypasses `Modals` (the relocate UI is MORNING-gated). If it does, the new `Events.LOCATION` emit must be added there too.

Secondary (lower-stakes, can default): exact `celebChance`/cadence per location; whether per-location celeb sounds ship in v1 or just per-location labels (labels come free via `onCelebrity`); whether to factor theme tables into the shared `locationThemes.js` vs inline Traffic-local consts (recommend the shared module since StreetScene/Traffic/DayNight all key off the same four strings).

---

## 8. Regression / verification plan

**Run after each group (and before declaring done):**
- **`npm test`** — full suite; baseline must stay GREEN. Run after every group.
- **`tools/balance-probe.mjs`** — THE economy instrument (per MEMORY). Because this pass is **world/UI-only**, the probe output must be **BYTE-IDENTICAL** to baseline for every group (this PROVES the deterministic sim ledger + `LOCATIONS` are untouched). Any drift = a sim file was touched by accident → stop and investigate.
- **smoke** — app boots, no console errors, core loop runs at every location.
- **save/continue** — autosave round-trips; resuming a save at a non-suburbs location boots into the correct scene (covered by `DAY_START` carrying the restored `currentLocation`).

**New assertions / manual checks worth adding:**
1. **Switch correctness (live):** relocate in MORNING → `Events.LOCATION` fires with the chosen key → `applyLocation` runs → scene/traffic/sky visibly change *immediately* (not next day).
2. **Switch correctness (load):** `DAY_START` on boot/resume re-asserts the correct scene for the restored `currentLocation`.
3. **Idempotency / no thrash:** an ordinary new morning at the same location does NOT rebuild StreetScene (assert `applyLocation` early-returns when the key is unchanged; the InstancedMesh is not disposed/recreated).
4. **No GPU/memory leak over repeated relocations:** relocate back-and-forth many times; the Traffic pool size never grows; StreetScene disposes exactly the `InstancedMesh` each rebuild and never disposes a Palette-cached geo/mat; no renderer warnings.
5. **Per-location distinctness:** each location's StreetScene look, traffic roster, and celebrity set differ; only one celebrity on screen at a time after a roster swap.
6. **`LAYOUT` invariance:** customers queue / coin pops / VFX anchors / vehicle lanes line up identically at every location (proves geometry wasn't themed).

**Manual visual playtest checklist (one line per owner ask):**
- Relocate to each unlocked location → the 3D scene visibly changes to represent it (immediately, on confirm).
- Each location's regular traffic looks distinct, and its celebrity vehicles are unique to that venue.
- Sky/light tint reads per location (if Rank 4 done); ambient peds differ (if Rank 5 done).
- Relocate repeatedly with no visual leak, stutter, or vehicle "popping"; in-flight cars finish driving off naturally.
- Save mid-progress at Downtown/Old Square/Stadium, reload → boots into the correct scene.

---

*End of handoff. All file:line references were taken from the four grounded investigators and spot-verified against the working tree on 2026-06-14: `EventBus.js:4-26` (no LOCATION event today; DAY_START carries `location`), `balance.js:152-161` (LOCATIONS keys), `GameState.js:71-76, 333-339` (state shape + pure relocate), `BusinessDay.js:543-546, 618-628` (unlock path + `_emitDayStart` carrying `location`), `Modals.js:347-411` (MORNING-gated relocate handler, emits REPUTATION + PURCHASE only), `main.js:248-296, 321-374` (sole sim→world bridge; `void street;`; WEATHER handler template), `StreetScene.js:74-96` (frozen LAYOUT), `:116-128` (ctor builds once, no setter), `:196-249` (the one scene-owned InstancedMesh), `:255-274` (props), `Traffic.js:56, 87-98, 209-266, 324-440, 447-571` (global roster, single `_spawn` reader, superset `_buildRig`/`_shape`), `Customers.js:105-116` (ambient pool), `Sfx.js:295-319` (celebChime throwaway-node pattern), `persistence.js:187-208` (load restores + validates location). The TECHNICAL SPINE (§4) is settled; the CREATIVE content (§6) is a SEED with an open research mandate explicitly delegated to the implementing agent per the owner's brief.*
