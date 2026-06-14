# HANDOFF — World Feel & Street Life Pass

**Date:** 2026-06-14
**Game:** Lemonade Stand Tycoon (`E:/Work Research Projects/ThreeJSGame`)
**Author:** handoff synthesis (4 grounded investigators: Customers/crowd R1, scene layout & props R2, HUD one-row R3, vehicle/traffic R4)
**Status:** READY TO EXECUTE — fan out fix agents per the Execution Plan (§5).
**Builds on:** the gameplay-wiring pass that JUST shipped this session (`HANDOFF-gameplay-wiring.md`). That pass put Customers on a `WALK_IN → QUEUE → at-counter dwell → SERVED/REJECTED → WALK_OUT` chain, added the `onServed` at-counter callback, speed-scaled the world updates while OPEN, added the `#hud-pitcher` gauge, and raised `MAX_VISIBLE_CUSTOMERS` to 24. **Two of the items below are direct regressions surfaced by that just-shipped build** (queue/serving overlap, HUD two-row wrap) and are the P0 quick-fixes to do FIRST.

## 1. Context

The owner playtested the build that shipped THIS session and gave a single mid-playtest stream of feedback covering crowd behavior, street furniture, traffic/ambience, and the HUD. Four investigators traced each ask through the current code. This document is the synthesized, **executable** result: a future orchestration session should be able to fan out fix agents from §5 without re-investigating.

> **Owner's verbatim report (2026-06-14, mid-playtest):**
> "the line stuff seems to work but the person ordering and the first person in line both stand in the same spot so they kind of just stand on each other. and it looks a bit weird, the bench should rotate 180 degrees to face the street, it would be nice to have a couple different types of cars driving by, some memorable ones would be cool, i see theres a sidewalk but the lampposts and trashcans are in the middle of them and they should be on the edge of the sidewalk closest to the lemonade stand so that people can walk by on the sidewalk instead of all over the grass, and not everyone should stop by for lemonade maybe if they dont like the price or the line is too long they stop look and walk by and when people are interested they walk up to the stand from the sidewalk to purchase the lemonade and we dont want them landing on top of each other, it would be cool to have some celebrity style events happening, like the pizza car from toy story driving by, a cybertruck, monster truck, but mostly a variety of regular cars to make this place feel more alive. oh in the bar showing satisfaction popularity all that, it turned into two rows id like to keep it on one, i think the satisfaction/popularity bars can be shortened horizontally like 20% each they are pretty big i think that might make them fit on one row. ... the lemonade stand could move a little closer to the street too."

**Crucial architectural framing (do not violate):** This is almost entirely **presentation / world-feel** work.
- `src/world/*` modules (Customers, StreetScene, LemonadeStand, the new Traffic) stay **bus-free, pooled (no per-frame allocation), and READ-ONLY on sim state** (CONTRACT §6). They are driven ONLY by `src/main.js` calling their methods.
- **Do NOT change the deterministic sim** (`decide()` / the ledger / `BusinessDay`). The "not everyone buys / stop-look-walk-by" behavior is a **presentation enrichment keyed off events the sim already emits** (`CUSTOMER_SPAWN`, `CUSTOMER_REJECTED` with its `reason`, `CUSTOMER_SERVED`). The sim remains the single source of truth for who buys; the world only changes *how the rig animates the outcome the sim already decided.*
- The ONLY items that may touch `src/sim/*` are *optional balance constants* (e.g. ambient-ped density scaling, if the owner wants it to track traffic). World-visual tuning constants live as module-private consts in the world file (the VFX.js / Customers.js pattern), **NOT** in `balance.js` (whose header declares it sim-only). Anything that DOES touch `src/sim/*` must be re-validated with `tools/balance-probe.mjs` across easy/normal/hard before shipping — but per the readers, almost nothing here needs to.

`CONTRACT.md` is being updated by the orchestrator right now; **treat the CURRENT CODE as the source of truth**, not the contract text. All file:line anchors below were taken from the four readers and spot-verified against the working tree on 2026-06-14.

> **Owner decisions LOCKED (2026-06-14)** — settled before execution; treat as final:
>
> - **Execute now** (not held). P0 regressions (Issue #1 overlap, Issue #8 HUD row) ship first/alongside.
> - **Celebrity vehicles v1 = ALL THREE**: pizza-rocket box truck (Toy Story "Pizza Planet" vibe), angular cyber-wedge truck (Cybertruck silhouette), and a raised monster truck. **Evoke with shapes/colors only — NO trademarked logos or text.**
> - **Ambient pedestrians SCALE WITH TRAFFIC** (denser on busy/sunny days, sparse when slow). The world must read a **read-only** liveliness signal (e.g. normalized from the current location `baseTraffic` × weather `trafficMult`, or the live arrival rate) — it must NEVER write `state`. Keep all density/cadence tuning constants in the world module, not `balance.js`.
> - **Celebrity sightings get a `vfx.toast` banner + a soft chime** (new `Sfx` method). Trigger them via an `onCelebrity` callback passed into `Traffic` from `main.js` (mirroring the `onServed`/`onFlash` pattern) — `Traffic` stays bus-free.
> - **`balance.js` is NOT touched** in this pass, so `tools/balance-probe.mjs` output must stay **byte-identical** (proves the sim ledger is untouched). `npm test` must stay green.

---

## 2. Executive summary

**9 owner asks → 9 tracked issues**, mapped 1:1 below. Two are session regressions (P0 quick-fixes). The rest are world/UI feel work.

### Shared root causes (group these — they collapse the issue list)

1. **ONE SHARED z=2.4 LANE + NO DISTINCT SERVICE SPOT (the crowd-overlap root).** Today the spawn point, every queue slot, the at-counter rig, and the walk-out target ALL live on a single ray at `z=2.4`, differing only in x:
   - `_slotPosition(slot)` = `servicePoint + queueDir*(slot*QUEUE_SPACING)`, so slot0 (the at-counter rig) IS the front of the standing line (`Customers.js:418-420`). There is no separate "being served" position vs "first in line."
   - When the front rig is served, `_removeFromQueue` (`Customers.js:388-395`) **instantly renumbers** the line so the old slot1 becomes slot0 and walks to `(1.6,0,2.4)` — but `_startServed`/`_startRejected` (`Customers.js:213-230`) never MOVE the reacting rig; `_updateServed`/`_updateRejected` pin it at `_slotPosition(rig.slot=0)` for `REACT_TIME` (1.0s). **Two rigs occupy the identical world point for ~1s → "person ordering and first person in line stand on each other"** (Issue #1).
   - The walk-out target is `spawnPoint = (9.6,0,2.4)` — the SAME lane incoming rigs use, so outgoing rigs pass through incoming + queued rigs (Issue #7, "landing on top of each other").
   The fix family: split a distinct SERVICE/buyer spot from waiting-slot-0, and separate the IN / OUT / ambient lanes so nothing shares a point.

2. **THE SIDEWALK IS DECORATIVE & BLOCKED; ALL FOOT TRAFFIC IS ON THE GRASS.** Sim-arrival rigs only ever spawn at `z=2.4` (grass, in front of the sidewalk) and beeline to the counter. The StreetScene props (lampposts, trashcan) sit dead-center on the sidewalk midline `z=7.5` (`StreetScene.js:206-207,216`), so the walkable lane is blocked. There is no ambient pedestrian layer and no "approach from the sidewalk." This single root underlies Issues #5 (props to edge / clear lane), #6 (not-everyone-buys, sidewalk pass-by + peel-off), and partly #7.

3. **THE STREET IS GEOMETRICALLY READY BUT DEAD.** The road slab + dashed centerline exist (`StreetScene.js`) but nothing drives on it, and StreetScene is **static by design** (no `update()`, per its header). Bringing it to life = a NEW pooled, bus-free `Traffic.js` module (Issues #3 regular cars, #4 celebrity vehicles) — NOT a retrofit of StreetScene.

4. **THE HUD WRAPPED BECAUSE THE NEW PITCHER CHIP TIPPED IT OVER, AND `.hud-stats` CAN'T SHRINK.** The session-added `#hud-pitcher` chip (~168px, the 6th `.hud-stats` chip) pushed total content past the ~834px available HUD width at 1280×800; with `#hud { flex-wrap: wrap }` the meters/controls dropped to a 2nd row. `.hud-stats` and `.hud-group` have NO CSS rule at all, so nothing can compress (Issue #8).

### Single highest-impact fix

**Issue #1 (queue/serving overlap) — a P0 session regression and the most visible defect.** It is a tiny, world-only Customers.js change (a distinct buyer/service spot + step the reacting rig out of the slot before the line advances). Do it first, alongside the other P0 (Issue #8, HUD one-row).

---

## 3. Prioritized issue list

| Rank | Owner ask | Title | Category | Severity | Session regression? | Primary files |
|---|---|---|---|---|---|---|
| **P0-1** | (1) | Queue/serving overlap — buyer & first-in-line on the same spot | crowd geometry | **high** | **YES** | `src/world/Customers.js` |
| **P0-2** | (8) | HUD wrapped to two rows after the pitcher chip was added | HUD/CSS | **high (P1)** | **YES** | `styles/ui.css` (opt `HUD.js`/`index.html`) |
| 3 | (2) | Bench faces away from the street (rotate to face it) | scene prop | medium | no | `src/world/StreetScene.js` |
| 4 | (5) | Sidewalk props block the walk lane → move to stand-side edge + clear lane | scene prop | medium | no | `src/world/StreetScene.js` |
| 5 | (9) | Stand should move closer to the street | scene geometry | low | no | `src/world/LemonadeStand.js`, `src/main.js`, `src/world/Customers.js` |
| 6 | (3) | Variety of regular cars driving by | NEW feature | medium | no | `src/world/Traffic.js` (NEW), `src/main.js` |
| 7 | (4) | Celebrity/event vehicles (pizza rocket truck / cyber-wedge / monster truck) | NEW feature | medium | no | `src/world/Traffic.js` (NEW), `src/main.js` |
| 8 | (6) | Not everyone buys — sidewalk pass-by + peel-off-to-stand for interested peds | crowd behavior | medium | no | `src/world/Customers.js`, `src/main.js`, (geom from `StreetScene.js`) |
| 9 | (7) | Nobody should land on top of each other (separate IN/OUT/ambient lanes) | crowd geometry | medium | no | `src/world/Customers.js` |

> P0 = the two regressions introduced by this session's build; fix them first as small, low-risk, world/UI-only edits. Issues #6/#7 (regular + celebrity cars) are ONE new module. Issues #8 (not-everyone-buys) and #9 (lane separation) compound on the Issue #1 geometry fix and should be owned by the same Customers.js agent.

---

## 4. Per-issue detail

### Issue #1 — Queue/serving overlap: buyer and first-in-line stand on the same spot (P0, SESSION REGRESSION, RANK P0-1)

**Owner symptom:** "the person ordering and the first person in line both stand in the same spot so they kind of just stand on each other."

**Root cause (grounded):** There is no distinct SERVICE position; **slot 0 is both the at-counter spot AND the front of the waiting line.** `_slotPosition(slot)` returns `servicePoint + queueDir*(slot*QUEUE_SPACING)`, so slot0 = `(1.6,0,2.4)` exactly (`Customers.js:418-420`, `servicePoint` at `LemonadeStand.js:49-50`). When the front rig finishes its dwell and is served, `_removeFromQueue` (`Customers.js:388-395`) splices it out and **immediately renumbers every rig behind it** (`this._queue[i].slot = i`), so the old slot1 rig becomes slot0 and on the very next `_updateQueue` step walks to `(1.6,0,2.4)`. But `_startServed`/`_startRejected` (`Customers.js:213-230`) **never move the reacting rig**, and `_updateServed`/`_updateRejected` (`Customers.js:331-360`) pin it at `_slotPosition(rig.slot)` — `rig.slot` is still `0` (it was removed from the `_queue` array but `rig.slot` is never re-set) — for the full `REACT_TIME` beat. So for ~1s the just-served rig bobs at `(1.6,0,2.4)` while the newly-promoted rig walks onto the identical point. At 4x the beat shrinks to ~0.25s (`Customers.js:245-246`) but the promoted rig still arrives on top of it.

**Proposed fix approach (WORLD-ONLY, no sim change):** Introduce a dedicated buyer/service spot distinct from waiting-slot-0, and ensure the reacting rig is never on the waiting line's ray.
- **Recommended:** give the *serving* customer its own world point — a "pickup" spot pulled toward the counter, e.g. reduce its z by ~0.6 so the buyer stands at `z≈1.8` right at the counter front edge (counter front face is `z=0.7` body / `0.8` overhang, `LemonadeStand.js:111-119`). Then make the WAITING queue slots start one full `QUEUE_SPACING` BEHIND that service spot, so slot0(waiting) ≠ service point. On `_startServed`/`_startRejected`, **retarget the reacting rig to this service/standoff spot** (off the waiting ray) for its react beat; OR defer the line advance / renumber until the reacting rig has begun WALK_OUT. Either guarantees the ordering customer and first-in-line never share a point.
- Pin numbers: counter front face `z=0.7/0.8`; buyer standoff ~`z=1.4–1.6` (0.6–0.9u off the counter). Keep `QUEUE_SPACING=1.1`; waiting slot0 should sit at ~`servicePoint` or further back along +X.

**Files to touch:** `src/world/Customers.js` (`_startServed`/`_startRejected` retarget + `_slotPosition`/service-spot split). Geometry depends on whether the stand moves (Issue #5) — sequence Issue #5 first if it ships in the same pass, then recompute from the new `servicePoint`.

**Acceptance criteria:** At 1x and 4x, the rig being served/rejected and the next rig in line are visibly at DIFFERENT positions for the entire react beat — no two rigs ever overlap at the service spot. Sale count/value unchanged (display-only). No console errors over a full day at each speed.

**Risk / open questions:** Keep the world read-only on state. The `_findForExit` fallback to the front-most queued rig (`Customers.js:376-383`) means a reject can attach to a rig that isn't the one that just spawned (pool-full case) — the new service-spot retarget must not assume the reacting rig is the freshly-spawned one. New multi-segment paths must respect the existing substep clamp (`Customers.js:253-259`) so they don't teleport at 4x. **Open:** does the buyer also collect a glass (a brief pickup pose) before leaving, affecting how far the standoff sits from the counter?

---

### Issue #8 — HUD wrapped to two rows after the pitcher chip was added (P0, SESSION REGRESSION, RANK P0-2)

**Owner symptom:** "in the bar showing satisfaction popularity all that, it turned into two rows id like to keep it on one, i think the satisfaction/popularity bars can be shortened horizontally like 20% each."

**Root cause (grounded):** The session-added `#hud-pitcher` chip (`index.html:47`, built + inline-styled by `HUD.js:103-132`, rendered ~168px) is the 6th and widest `.hud-stats` chip. At 1280×800 the HUD content box is only ~834px wide (`#hud` `left:14px right:368px`, `ui.css:138`, minus padding/border), but the three groups + gaps need ~1115px. With `#hud { flex-wrap: wrap }` (`ui.css:140`) the overflow forces `.hud-meters`/`.hud-controls` onto a second row, dropping the satisfaction/popularity bars below. The deeper cause: **`.hud-stats` and `.hud-group` have NO CSS rule anywhere in `ui.css`**, so the chip group is a bare flex item at its intrinsic content max — it cannot shrink, so the whole HUD wraps. The bars are `width:130px` (`ui.css:207-208`).

**Proposed fix approach (CSS-only; KEEP the pitcher chip):** Two parts.
1. **Stop the wrap (the load-bearing fix).** Add the missing rule `.hud-stats { display:flex; flex-wrap:nowrap; align-items:center; gap:8px; min-width:0; }` so the six chips stay on one line and the group can shrink, and add `min-width:0` to all three `.hud-group` children (`.hud-stats, .hud-meters, .hud-controls`). **Keep `#hud { flex-wrap: wrap }` AS-IS** so the full-width `#hud-ticker` (`flex:1 1 100%`, `ui.css:300`) still drops onto its own line; per-group `min-width:0` lets the chips/meters/controls compress on one row instead of breaking.
2. **Shorten the bars ~20% (the owner's ask).** Change `#hud-sat-bar, #hud-pop-bar` width from `130px` to `104px` (130×0.8) (`ui.css:207`), saving ~52px; optionally tighten `.hud-meters gap:16px → 12px` (`ui.css:184`). The fill is set as a `%` of the track inline by `HUD.js` (no JS edit needed). **Bar trim alone (~52px) does NOT cover the ~280px overflow** — part (1) is the decisive lever.

**Files to touch:** `styles/ui.css` (add `.hud-stats`/group `min-width:0` rules; bar width 130→104). No `HUD.js`/`index.html` change required (fill is %-based).

**Acceptance criteria:** At 1280×800 the HUD shows cash/day/clock/weather/temp/pitcher + both sat/pop bars + controls on ONE row, with the milestone ticker still on its own line below. Narrower widths degrade by SHRINKING, not wrapping (above the 720px breakpoint).

**Risk / open questions:** Do NOT set `#hud { flex-wrap:nowrap }` — the ticker relies on wrap. The `@media (max-width:1100px)` block already drops bars to 100px (`ui.css:1100`); a 104px base makes that only a 4px step — consider lowering it (e.g. 88px). The `@media (max-width:720px)` bottom-sheet block re-enables wrapping — any `.hud-stats` nowrap must be allowed to wrap again there so phones stay usable. **Open:** accept 104px or go slightly smaller (e.g. 96px) for comfortable rather than borderline fit?

---

### Issue #2 (owner ask) — Bench faces away from the street; rotate it to face the street (RANK 3)

**Owner symptom:** "it looks a bit weird, the bench should rotate 180 degrees to face the street."

**Root cause (grounded):** `_bench` builds its backrest at local `z=-0.29` (`StreetScene.js:269`) and sets `group.rotation.y = Math.PI` with a comment "face the road (+Z)" (`StreetScene.js:279`). The PI rotation actually rotates the backrest to face +Z (the road) and opens the SEAT toward -Z (the stand/grass) — so a sitter looks AWAY from the street. The comment is wrong about what a sitter sees; this is exactly the "weird" the owner observed.

**Proposed fix approach:** Change `rotation.y` from `Math.PI` to `0` (`StreetScene.js:279`) so the backrest sits at -Z toward the stand and the seat opens toward +Z (the street). The seat/leg geometry is Z-symmetric except the backrest, so `0` is the correct "seat opens to street" orientation. Optionally relocate the bench from the grass to just inside the sidewalk near-edge to read as street furniture: propose pos `(-7.5, 5.4)` (sidewalk starts `z=6.0`); or keep `z≈2.0` and only rotate. Keep the bench x away from the relocated props (x=±9, x=6.5) so they don't collide.

**Files to touch:** `src/world/StreetScene.js` (`_bench`, line 279; optional position at 210).

**Acceptance criteria:** A sitter on the bench faces the street (+Z / road); the bench no longer looks back-to-front. No overlap with relocated lampposts/trashcan.

**Risk / open questions:** Visually confirm the bench reads correctly with `rotation.y=0` (no other Z-asymmetry). **Open:** move the bench onto the sidewalk grass-strip edge (`z≈5.4`) or leave at `z≈2.0`?

---

### Issue #5 (owner ask) — Sidewalk props block the walk lane; move them to the stand-side edge and open a clear walking lane (RANK 4)

**Owner symptom:** "the lampposts and trashcans are in the middle of [the sidewalk] and they should be on the edge of the sidewalk closest to the lemonade stand so that people can walk by on the sidewalk instead of all over the grass."

**Root cause (grounded):** `_buildProps` places lampposts and the trashcan at `sidewalkMidZ = SIDEWALK_Z + SIDEWALK_W*0.5 = 7.5` — the CENTER line of the sidewalk (`StreetScene.js:203,206-207,216`). Sidewalk spans `z[6.0,9.0]` (`SIDEWALK_Z=6.0`, `SIDEWALK_W=3.0`, `StreetScene.js:39-40`). The props sit dead-center on the lane pedestrians should use. The "edge closest to the stand" is the NEAR edge `z=6.0`.

**Proposed fix approach:** Define `standSideEdgeZ = SIDEWALK_Z + 0.5 = 6.5` (0.5 in from the near edge so props sit on the slab but clear the lane). New positions: lampposts `(-9, 6.5)` & `(9, 6.5)`; trashcan `(6.5, 6.5)` (`StreetScene.js:206-207,216`). Lamp base radius ~0.28 and trash radius ~0.46 fit inside `[6.0,9.0]` at `z=6.5` without overhanging the grass. This frees a clear walk lane `z≈6.9–9.0`. **Shared geometry for Issue #6/#9:** pedestrian lane centerline `z=7.85` (mid of the clear strip), lane bounds `z[6.9,8.9]`, full width along X.

**Files to touch:** `src/world/StreetScene.js` (`_buildProps`, lines 206-207, 216). Derive `standSideEdgeZ` from `SIDEWALK_Z` rather than hardcoding so a later lane-width change re-derives cleanly.

**Acceptance criteria:** Lampposts and trashcan sit on the near (stand-side) sidewalk edge with a clear walkable strip `z≈6.9–9.0` behind them; props stay on the sidewalk slab (no grass overhang).

**Risk / open questions:** **Open:** confirm the lane width feels right at centerline `z=7.85`, or push props tighter to `z=6.2` to widen it.

---

### Issue #9 (owner ask) — Stand moves a little closer to the street (RANK 5)

**Owner symptom:** "the lemonade stand could move a little closer to the street too."

**Root cause (grounded):** The `LemonadeStand` group is NEVER positioned — it defaults to the origin `(0,0,0)` (`LemonadeStand.js:44-46`; `main.js:249` never repositions it). Its front edge is ~`z=0.8` while the sidewalk near edge is `z=6.0`, leaving a ~5.2u grass gap.

**Proposed fix approach (must be coordinated — shared hotspots):** Move the stand toward +Z by a delta `D≈2.5` (front edge → `z≈3.3`, still ~2.7u grass before the sidewalk; stays on-camera). **The catch:** `main.js` reads `stand.servicePoint`/`queueDir` in WORLD terms and feeds them straight into the VFX anchor (`main.js:256`), Customers (`main.js:262-264`), and `coinAnchor` (`main.js:278`). So a move requires shifting `servicePoint.z` by the same `D` — set `stand.group.position.z = D` AND `servicePoint = (1.6, 0, 2.4 + D) = (1.6, 0, 4.9)` (`LemonadeStand.js:49`). Pick ONE convention so customers, VFX anchor, and coinAnchor all shift together. **This invalidates every slot/standoff/lane number in Issues #1/#8(crowd)/#9 — recompute them from the new `servicePoint` AFTER this move.**

**Files to touch:** `src/world/LemonadeStand.js` (group position + `servicePoint`), and verify `src/main.js` reads (256, 262-264, 278) and `src/world/Customers.js` slot geometry still line up.

**Acceptance criteria:** The stand sits visibly closer to the street; customers, queue, coin pops, and VFX anchor all shift in lockstep (no desync between the rig positions and the counter). The +X queue tail + `SPAWN_OFFSET=8` (spawn `x≈9.6+offset`) stays inside the ortho frustum at `MIN_ZOOM=0.7` (`SceneEnv.js:16-18`, widest view).

**Risk / open questions:** Moving the group WITHOUT shifting `servicePoint` desyncs the queue/coin/VFX — they're read in world space. **Sequence this FIRST** if it ships with the crowd-geometry work, since it changes the numbers there. **Open:** how much closer (proposed `D≈2.5`)?

---

### Issue #3 (owner ask) — Variety of regular cars driving by (RANK 6) + Issue #4 — Celebrity/event vehicles (RANK 7)

**Owner symptom:** "it would be nice to have a couple different types of cars driving by, some memorable ones would be cool... like the pizza car from toy story driving by, a cybertruck, monster truck, but mostly a variety of regular cars to make this place feel more alive."

**Root cause (grounded):** The road slab + dashed yellow centerline exist (`StreetScene.js:108-122`) but nothing drives on it, and **StreetScene is static by design (no `update()`, header comment lines 4-6).** Bringing the street to life = a NEW pooled, bus-free `Traffic.js` module — do NOT retrofit animation into StreetScene.

**Proposed fix approach — NEW MODULE `src/world/Traffic.js`** mirroring the VFX.js pooling pattern (`VFX.js:52-126`: pool consts, build all meshes once `visible=false`, `_acquire` = round-robin-then-steal-oldest, `update(dt)` mutates only existing transforms — zero per-frame allocation) and the LemonadeStand primitive-build style (`palette.geo`/`palette.mat` cached chunky boxes/cylinders).

**API (driven only by main.js, bus-free, read-only):**
```
new Traffic(scene, palette, { onCelebrity } = {})  // onCelebrity(label) fired on a special spawn
traffic.update(dt, speed = 1)                       // dt = already-speed-scaled simDt from main
traffic.setWeather(key)                             // OPTIONAL v2: thin/dim cars in RAIN/STORM
traffic.dispose()
```

**Road coords (exact, from StreetScene.js):** road center `z=13.85`, spans `z[9.35,18.35]`, surface `y=0.04`, centerline dashes at `z=13.85`. TWO lanes split by the centerline: NEAR/foreground lane `z=11.6` (travels −X, front faces −X), FAR lane `z=16.1` (travels +X). Wheels sized so chassis bottom ≈ road surface (wheel radius ~0.35 → wheel center `y≈0.35`). Spawn/despawn off-screen at `x=±26` (visible half-span is ~±13 per the `SPAWN_OFFSET=8` note + SceneEnv ortho width `14*aspect`).

**Regular-car archetypes** ("variety of regular cars", body color from `COLORS.CUSTOMER_WEAR` per spawn, `Palette.js:46`): SEDAN (long low 2-box), HATCHBACK (shorter/taller rear), PICKUP (cab + open bed), VAN (tall single box), BUS (long tall box, fixed warm yellow `0xF4C430`, rarer). All share one cached wheel geo; only body box dims/arrangement differ (cached per-archetype geo key).

**Celebrity vehicles** ("memorable ones", RARE — a second roll layered on the spawn cadence at `CELEB_CHANCE≈0.04`, ONE on screen at a time). **EVOKE, do NOT copy trademarks — shapes/colors only, NO logos/text:**
- Pizza-rocket box truck — yellow-orange box truck (`0xF4A24E`/`0xFFC15E`) with a roof rocket/planet prop (cylinder + cone + sphere). Toast e.g. "A pizza rocket truck drives by!"
- Angular cyber-wedge — stainless wedge (stretched box + tilted top box), cool grey `0xBFC3C7`. Toast "A shiny angular truck rolls past!"
- Monster truck — normal cab raised high on 4 oversized wheels (radius ~0.7, body `y≈1.3). Toast "A monster truck rumbles by!"

**Module consts (top of Traffic.js, NOT balance.js):** `VEHICLE_POOL=6`, `SPAWN_INTERVAL=3.2s`, `SPEED_MIN=5.0`/`SPEED_MAX=8.0 u/s`, `CELEB_CHANCE=0.04`, `OFFSCREEN_X=26`, `LANE_Z=[11.6,16.1]`, `LANE_DIR=[-1,+1]`, `BUS_WEIGHT≈1/8`. Use the Customers substep dt-clamp pattern (`Customers.js:253-259`) or VFX's simpler single clamp.

**Integration (exact, in `src/main.js`):**
- §4 world construction (after `void street;`, ~line 274): `const traffic = new Traffic(scene, palette, { onCelebrity: (label) => { vfx.toast(label); sfx.milestone?.(); } });` (mirrors the Customers `onServed` cross-module wiring at `main.js:262-270`; toast via `VFX.toast`, `VFX.js:158-166`).
- §11 onFrame (alongside `customers.update`, ~line 437): `traffic.update(simDt, state.phase === 'OPEN' ? state.speed : 1);` — cars keep drifting during MORNING/REPORT too (diorama stays alive), exactly like vfx/stand.
- Add `traffic` to the return object (~line 559) for console debugging.
- OPTIONAL WEATHER hook (the WEATHER handler ~`main.js:313-319`): `traffic.setWeather(key)` (v2).
- NO `balance.js` changes, NO new EventBus events, NO bus subscription inside Traffic.

**Files to touch:** `src/world/Traffic.js` (NEW, ~250-300 lines), `src/main.js` (construct + onFrame + return object; optional WEATHER hook).

**Acceptance criteria:** Regular cars of varied shapes/colors drive both directions on the road at a calm cadence; ~1-2 on screen typically at 1x; cars speed up at 2x/4x (fed speed-scaled dt); wheels touch the road surface with no z-fighting; celebrity vehicles appear rarely (~1 in 25), trigger a toast, and only one is on screen at a time. Zero per-frame allocation; no console errors; the pool never hard-fails (steal-oldest).

**Risk / open questions:** Wheels/body must sit on `y=0.04` (no slab clipping). Confirm cars at `z≈11.6–16.1` are inside the sun shadow frustum (`Lights.js:39-40`) or accept no car shadows (cosmetic). Verify the dt-clamp at 4x doesn't teleport a car. **Owner decisions (see §7):** celebrity roster for v1, event rarity, toast/sound vs silent, one-way vs two-way traffic.

---

### Issue #6 (owner ask) — Not everyone buys: stop-look-walk-by on the sidewalk, peel-off-to-stand for the interested (RANK 8)

**Owner symptom:** "not everyone should stop by for lemonade maybe if they dont like the price or the line is too long they stop look and walk by and when people are interested they walk up to the stand from the sidewalk to purchase the lemonade."

**Root cause (grounded):** Customers only ever spawns sim arrivals at `z=2.4` (grass) and beelines to a queue slot; there is no sidewalk approach and no "glance and pass" beat. The sim DOES already decide rejection with a reason — `decide()` gates OUT_OF_STOCK → LINE_TOO_LONG → TOO_PRICEY → BAD_RECIPE (`customerDecision.js:25-40`) and the reason rides the `CUSTOMER_REJECTED` payload, so **the world already knows WHY a customer passed and can pick the beat per reason without touching the sim.** Note `BusinessDay._spawn` emits `CUSTOMER_SPAWN` for EVERY prospective customer and, for immediate balks, ALSO emits `CUSTOMER_REJECTED` in the same tick (`BusinessDay.js:296-345`) — so today a rejected customer walks all the way to the counter to shrug. Accepted customers are queued in `_spawn` and served later in `_serve` at service completion (`BusinessDay.js:381-448`) — the world already defers the served beat correctly.

**Proposed fix approach (pure WORLD presentation, keyed off existing events; sim untouched):**
- **AMBIENT PEDS** — a NEW decorative layer (own pool, NEVER from `CUSTOMER_SPAWN`) strolling ALONG the sidewalk lane (centerline `z≈7.85` from Issue #5; or curb-side `z≈6.6` after props move). Spawn off-screen-left → walk to off-screen-right, never interact. Pooled like the rigs (`Customers.js:120-122`), with a SEPARATE budget from the 24-rig sim pool so they don't starve real customers.
- **ACCEPTED sim customer** (a `CUSTOMER_SPAWN` not immediately rejected): route sidewalk → peel-off waypoint at the stand's x → into the queue. WALK_IN becomes a 2-segment path (sidewalk approach, then peel-off to slot). Suggested walk-up approach point in front of the stand `~(0, 0, 5.0)` (after the stand move), then into the line.
- **REJECTED-ON-ARRIVAL sim customer:** play a "pause/look/continue" beat ON THE SIDEWALK — rig stops at the peel-off point, faces the stand, optionally shows the reason emoji (💸/⏳ from `REASON_EMOJI`, `Customers.js:69-75`), pauses ~`REACT_TIME`, then resumes along the sidewalk off-screen — NOT a counter shrug + back-out. Branch on whether the rig has reached the queue yet: a reject that arrives while the rig is still WALK_IN/sidewalk = the "glance and pass" beat; only a reject-at-counter (e.g. OUT_OF_STOCK shift in `_serve`) keeps the current counter beat.

**Files to touch:** `src/world/Customers.js` (or a new sibling ambient-ped world module; 2-segment WALK_IN; sidewalk reject beat), `src/main.js` (wire ambient density / lane params — read-only, no sim feed). Geometry from `StreetScene.js` (Issue #5 lane) and `LemonadeStand.js` (Issue #9 stand x/servicePoint).

**Acceptance criteria:** Interested customers visibly approach FROM the sidewalk and peel off to the queue; balking customers pause on the sidewalk, glance at the stand, and continue past WITHOUT walking to the counter; ambient peds stroll by continuously; the SERVED COUNT still equals the sim (ambient peds never convert). No two rigs land on the same point (ties into Issue #9 lanes). New multi-segment paths respect the substep clamp at 4x.

**Risk / open questions:** Must stay bus-free + read-only; do NOT feed anything back into `BusinessDay`/`decide()`. The `_findForExit` fallback (`Customers.js:376-383`) means the new sidewalk-vs-counter reject branch must not assume the reacting rig is the freshly-spawned one. Ambient peds add draw/anim cost — separate pool budget. **Owner decisions (§7):** ambient ped density (constant vs scaled with traffic, which would need main.js to pass a rate in — still read-only); should rejected peds show the reason emoji or just glance; should ambient peds ever "convert" (recommend NO so served == sim); exit route for served rigs (back out +X vs merge onto the sidewalk).

---

### Issue #7 (owner ask) — Nobody should land on top of each other: separate IN / OUT / ambient lanes (RANK 9)

**Owner symptom:** "we dont want them landing on top of each other."

**Root cause (grounded):** Everything runs on the single `z=2.4` ray. `spawnPoint=(9.6,0,2.4)`, every slot, and the WALK_OUT target are all at `z=2.4` differing only in x (`Customers.js:102,419,363`). `_walkToward` has no separation/avoidance, so counter-flowing rigs (outgoing served/rejected vs incoming WALK_IN vs standing queue) interpenetrate.

**Proposed fix approach (compounds on Issues #1, #6):**
- (a) Service spot strictly separated from waiting-slot-0 (Issue #1).
- (b) Separate IN and OUT lanes: WALK_OUT exits along a DIFFERENT z (or via the sidewalk return) than the WALK_IN/queue lane, so counter-flow never overlaps.
- (c) Ambient peds get their own lane(s) and per-ped min-gap (Issue #6).
- (d) Keep `QUEUE_SPACING=1.1` but ensure waiting slots start one full spacing BEHIND the service rig.

**Files to touch:** `src/world/Customers.js` (separate WALK_OUT lane / exit route; per-ped gaps).

**Acceptance criteria:** Over a busy day at 1x and 4x, no incoming, queued, served/rejected, or ambient rig ever visibly overlaps another; outgoing rigs do not pass through the standing line.

**Risk / open questions:** Same read-only/substep constraints. **Open:** exit route — back out +X or merge onto the sidewalk (more "alive" but needs the unified sidewalk corridor); does the queue stay a straight +X line or angle toward the curb?

---

## 5. Suggested execution plan for the future session

Group by **DISJOINT files** so parallel agents don't collide. `main.js` and `balance.js` are the shared hotspots — designate a single owner for each, exactly as the prior handoff did.

### Execution groups (parallelizable)

- **GROUP CROWD — Customers cluster [`src/world/Customers.js` — ONE coordinated agent].** Covers **Issue #1 (P0 overlap), #6 (not-everyone-buys / sidewalk pass-by + peel-off), #7 (separate IN/OUT/ambient lanes)**. All three edit the same queue geometry/state machine and must be one mind. World-only, no sim change. Provides any `main.js` wiring (ambient density/lane params) to the `main.js` owner rather than editing `main.js` itself. **Depends on the final `servicePoint` from GROUP SCENE** (Issue #9) — sequence after the stand move, or freeze the stand position first.
- **GROUP SCENE — StreetScene + LemonadeStand cluster [`src/world/StreetScene.js`, `src/world/LemonadeStand.js`].** Covers **Issue #2 (bench rotate), #5 (props to stand-side edge + clear lane), #9 (stand closer to street)**. Disjoint from Customers as files, but Issue #9 changes `servicePoint` which GROUP CROWD and GROUP TRAFFIC depend on, and it touches `main.js` reads — so **do Issue #9 FIRST and publish the new `servicePoint`/lane numbers** to the other groups. Hands its `main.js` reads (256, 262-264, 278) to the `main.js` owner to verify.
- **GROUP TRAFFIC — new Traffic module [`src/world/Traffic.js` (NEW) + its `main.js` wiring].** Covers **Issue #3 (regular cars), #4 (celebrity vehicles)**. The NEW file is fully disjoint; only the wiring (construct ~line 274, onFrame ~line 437, return object ~line 559, optional WEATHER hook ~313-319) touches `main.js`. **No `balance.js` changes** — all Traffic consts live in Traffic.js per the world-vs-sim split.
- **GROUP HUD — one-row fix [`styles/ui.css`].** Covers **Issue #8 (P0 HUD wrap + ~20% bar shrink)**. Fully disjoint, CSS-only; no JS edit needed (fill is %-based). Independent agent, can run first/in parallel.

> **`main.js` is the conflict hotspot** (GROUP CROWD ambient wiring, GROUP SCENE servicePoint reads, GROUP TRAFFIC construct/onFrame all converge there). **Designate ONE agent as the `main.js` owner** and route all `main.js` edits through it; the other groups produce their `Customers.js` / `StreetScene.js` / `LemonadeStand.js` / `Traffic.js` changes and hand the `main.js` lines to the owner to integrate.
> **`balance.js` should NOT be touched** in this pass — all new world-visual tuning lives in the world files (VFX/Customers pattern). The ONLY exception is if the owner wants ambient-ped density to scale with sim traffic; that stays read-only (main passes a rate in) and would NOT add a sim mutator, so even then `balance.js` is likely untouched. If any sim file IS touched, gate on `tools/balance-probe.mjs`.

### Recommended order

1. **GROUP HUD (P0)** — fully independent, CSS-only; ship immediately.
2. **GROUP SCENE — Issue #9 (stand move) FIRST**, publish new `servicePoint`/lane numbers; then Issues #2/#5 in the same agent.
3. **GROUP CROWD (P0 #1, then #6/#7)** — recompute slot/standoff/lane numbers from the published `servicePoint`. Issue #1 alone is a small P0 win and can ship before #6/#7.
4. **GROUP TRAFFIC** — fully independent new module; can run in parallel with everything once `main.js` ownership is assigned.

### Playtest vs. automated

- **Need a manual/visual playtest:** #1 (buyer & first-in-line never overlap), #2 (bench faces street), #5 (clear sidewalk lane), #9 (stand nearer street, nothing desynced), #3/#4 (varied cars + rare celebrities drive by, wheels on road), #6 (sidewalk approach + glance-and-pass), #7 (no overlaps), #8 (HUD one row at 1280×800). Use the `verify`/`run` skills to drive the app.
- **Can be automated/headless-asserted:** served-count parity (ambient peds never change the sim tally); `onServed` never fires while a rig is WALK_IN; deterministic 1x-vs-4x report parity (world stays read-only); no per-frame allocation in Traffic (pool never grows).

---

## 6. Regression / verification plan

**Run after each group (and before declaring done):**

- **`npm test`** — full suite; baseline must stay GREEN. Run after every group.
- **`tools/balance-probe.mjs`** — THE economy instrument (per MEMORY). Because this pass is world/UI-only, the probe output must be **BYTE-IDENTICAL** to baseline for every group (this PROVES the deterministic sim ledger is untouched). If any change unexpectedly alters the probe, a sim file was touched by accident — stop and investigate. (Only if the owner opts into traffic-scaled ambient density via a sim constant would the probe need re-validation across easy/normal/hard — avoid this if possible.)
- **smoke** — app boots, no console errors, core loop runs.
- **playthrough** — a full multi-day run completes; report numbers sane and unchanged from baseline.

**New assertions / manual checks worth adding:**

1. **No-overlap invariant (#1/#7):** in an instrumented run, assert no two active rigs share a world position within an epsilon during a busy OPEN period; assert the served/rejected rig and the promoted front rig are at distinct points for the whole react beat.
2. **Served-count parity (#6):** ambient peds never increment `today.served`; the world's served beats == the sim's `CUSTOMER_SERVED` count for the day.
3. **Speed parity (regression guard):** a deterministic-seed day at 1x vs 4x produces identical end-of-day report numbers (world dt scaling must never feed back into the sim).
4. **Traffic pool stability (#3/#4):** over a long run the Traffic pool size never grows (no per-frame allocation) and never hard-fails; only one celebrity on screen at a time.
5. **HUD one-row (#8):** at 1280×800 the sat/pop bars stay on the same row as the chips; the ticker remains on its own line; verify in-browser (the box-model math is an estimate, font fallback shifts widths a few px).

**Manual visual playtest checklist (one line per owner ask):**
- (1) Order a few customers in a row — buyer and first-in-line are never on the same spot.
- (2) The bench seat opens toward the street.
- (3) A variety of regular cars drive both ways on the road.
- (4) A rare celebrity vehicle (pizza-rocket / cyber-wedge / monster truck) drives by with a toast.
- (5) Lampposts/trashcan sit on the stand-side edge; a clear walking strip is open on the sidewalk.
- (6) Some peds walk the sidewalk and pass by; interested ones peel off to the stand; balkers glance and continue.
- (7) Watch a rush — no rigs land on top of each other (in, out, queued, ambient).
- (8) At 1280×800 the satisfaction/popularity bars stay on ONE row.
- (9) The stand sits a bit closer to the street; queue/coins/VFX all aligned.

---

## 7. Top owner design decisions to settle BEFORE execution

These are the readers' load-bearing open questions; settle them up front so the agents don't guess:

1. **Celebrity vehicle roster for v1** — confirm all three (pizza-rocket box truck, angular cyber-wedge, raised monster truck), or start with one? (Evoke shapes/colors only — NO trademarked logos/text.)
2. **Event rarity** — `CELEB_CHANCE=0.04` (~1 in 25 vehicles, roughly one every ~80s of street time) feels "occasional"; rarer (e.g. once per in-game day), or as-is?
3. **Ambient-pedestrian density** — how many on screen at once, and CONSTANT vs scaled with sim traffic? (Scaling needs main.js to pass a rate in — still read-only — and is the only thing that might touch a sim constant; recommend constant for v1 to keep everything world-only.)
4. **Do celebrity events get a sound/toast or appear silently?** Proposal: `VFX.toast` banner + a soft chime (non-trademarked wording). Silent is more subtle.

Secondary (lower-stakes, can default): how much closer the stand moves (`D≈2.5`); bench on the sidewalk edge (`z≈5.4`) vs grass (`z≈2.0`); bar width 104px vs 96px; one-way vs two-way traffic; whether balking peds show the reason emoji; served-rig exit route (back out +X vs merge onto the sidewalk).

---

*End of handoff. All file:line references were taken from the four grounded investigators and spot-verified against the working tree on 2026-06-14 (Customers.js queue/serve/slot logic, StreetScene.js bench/props, LemonadeStand.js servicePoint, ui.css/index.html HUD, main.js §4/§11 seams). Numbers marked "proposed" are starting values for the owner to confirm in §7; any change to `servicePoint` (Issue #9) re-derives the crowd geometry in Issues #1/#6/#7.*
