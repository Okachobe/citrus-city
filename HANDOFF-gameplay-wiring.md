# HANDOFF — Gameplay & Wiring Pass

**Date:** 2026-06-14
**Game:** Lemonade Stand Tycoon (`E:/Work Research Projects/ThreeJSGame`)
**Author:** handoff synthesis (7 investigators + 1 independent verifier)
**Status:** READY TO EXECUTE — fan out fix agents per the Execution Plan (§5).

## 1. Context

A player playtested the build and reported a cluster of gameplay/feel problems. Seven investigators traced each symptom through the code; an independent verifier re-traced every root cause and corrected the framing where the original diagnosis was off. This document is the synthesized, **executable** result: a future orchestration session should be able to fan out fix agents from §5 without re-investigating.

> **Player's verbatim report:**
> "the pitchers never drain, the customer lines never build up, and the marketing and staff options dont seem to be clickable to be able to be used. the 1x 2x 4x speeds just seem to speed up the day, the customers dont seem to buy moving faster or actually progressing the day faster except the timer, the lemons and sugar dont seem to expire, there doesnt seem to be a speed at which the customers are taken care of the ones that are going to purchase they purchase as soon as they enter the screen and not when they get to the kiosk. but all in all it is looking pretty solid! we want to make sure the shop stuff all works, and that the locations should be expected to work if i get to that point."

**Crucial framing (verifier-confirmed):** With ONE narrow exception (a relocation win-condition exploit, see Issue #7), **the simulation is correct**. Almost every complaint is a *presentation* problem — the sim faithfully does the thing, but the player can't see it, the world animates on the wrong clock, or there's no feedback on a control. **Do NOT change `src/sim/*` math to "fix" these symptoms** unless an issue's detail section explicitly calls for it (and then only behind a balance-probe re-validation). The exception, Issue #7, is the only genuine sim-correctness bug here, and even it is fixed entirely in the UI layer.

> **Design decisions locked by the owner (2026-06-14)** — these resolve the biggest "open questions" below; treat them as settled, not optional:
>
> - **Serve timing → Approach A (sim-side service time) is REQUIRED, not optional.** Add a real per-customer service duration to `BusinessDay` so a sale completes only after the front customer has been served for that long (instead of being decided instantly in the spawn tick). This is a deliberate design goal: it makes the **serve-rate upgrades and staff matter** (Cashier, Juicer, etc.). Derive the duration from `serveRate` — e.g. `serviceMinutes = SERVICE_TIME_BASE / serveRate` (new `SERVICE_TIME_BASE` in `balance.js`) — so buying serve-speed upgrades visibly shortens the line. Approach B is **not** dropped: still add the world-side at-counter `onServed` callback (so coin/sound land at the kiosk, Issue #1) and the speed-scaled world dt (Issue #2). A fixes the sim timing; B/world fixes the animation — they compose.
> - **Queue length → Option B (upgrade-scaled patience) is REQUIRED.** Lines start short (~3–4, today's cap is fine) and **upgrades extend the max line length** by some percentage, making line capacity a purchasable lever. The growth curve (which upgrades, how much per tier) is a balance decision — tune with the probe.
> - **Consequence:** the desync cluster (Issues #1/#2/#3) now **does** modify `src/sim/*` (`BusinessDay.js`, `balance.js`, `customerDecision.js`). It is therefore **gated on `tools/balance-probe.mjs` re-validation** across easy/normal/hard before shipping — loop in the balance owner. Issues #4–#8 stay UI/presentation-only as written. This intentionally overrides the "don't touch the sim" framing above *for this cluster only* — the sim isn't wrong, but the design now wants service-time + patience modeled in it.

This pass does **not** re-list the 9 bugs already fixed in the prior sweep (BusinessDay `_close` progression-before-save + queue-flush, persistence `applySave` hardening, Weather additive lightning, audio listener self-removal, milestone reword, Modals null openers, Customers scratch vectors). Those are done; they are referenced only where a current issue interacts with them.

---

## 2. Executive summary

**7 tracked issues.** All but one are presentation/observability; the simulation economy is correct and deterministic.

### Shared root causes (group these — they collapse the issue list)

1. **SIM→WORLD TIME/SERVE DESYNC (the big one).** The sim decides each customer's outcome essentially instantly (median latency 0.00s, max <1s) inside a single `BusinessDay.step` (`_spawn` then `_serve` in the same 1/60s tick), and the world animates on **unscaled real wall-clock dt**. Three separate complaints all stem from this one root:
   - **Queue never builds (Issue #3)** — rigs are decided before they finish their 2.5s walk-in, so they skip the standing `QUEUE` state entirely (`Customers._updateWalkIn` returns before `rig.state = STATE.QUEUE`).
   - **Speeds only move the clock (Issue #2)** — `state.speed` reaches only `BusinessDay.step`; `main.js` `onFrame` hands raw `dt` to `customers.update`/`vfx`/`stand`, so the crowd animates at 1x cadence regardless of speed, and the 16-rig pool starves at 4x.
   - **Customers buy on entry, not at the kiosk (Issue #1)** — `CUSTOMER_SERVED`/`SALE` fire the coin pop + sounds synchronously at sim-serve time (`main.js:281-289`), ~2.5s before the rig reaches the counter; the sim has no per-customer service dwell.
   These three should be tackled together (or at least by one coordinated mind) because Customers.js and main.js `onFrame` are shared surfaces and a sim-side dwell (optional Approach A) would resolve all three at once.

2. **"SIM DOES IT BUT THE PLAYER CAN'T SEE IT" — missing world setter / unwired INVENTORY / no in-the-moment cue.** A second family:
   - **Pitcher never drains (Issue #6)** — `glassesLeft` decrements correctly in the sim, but `main.js` has **no `Events.INVENTORY` subscription at all**, and `LemonadeStand` has no fill setter (its juice mesh is a build-time local, never stored on `this`). Nothing surfaces the level during OPEN.
   - **Lemons/sugar never expire (Issue #7)** — spoilage is fully wired and correct, but FIFO churn means it's usually $0.00/day, and when it fires it only shows as a buried report row with no side-panel freshness cue (contrast: ice has a dedicated literacy note).

3. **CONTROL REACHABLE/UNRESPONSIVE OUTSIDE ITS INTENDED FEEDBACK — affordance + phase gate.** A third family:
   - **Marketing/Staff feel dead (Issue #5)** — fully wired, but the ad `.active` class is **unstyled** (no `.ad-btn` CSS exists) and staff toggles have no app-level readout; outside MORNING the phase gate disables them by design.
   - **Shop has no phase gate (Issue #4)** — unlike SidePanel, the Shop modal is always live, so a mid-OPEN relocate desyncs the running day AND (the real bug) mis-credits the report header and the Stadium win counter.

### Single highest-impact fix

**Fix the SIM→WORLD desync cluster (Issues #1, #2, #3) as one coordinated change, built around the owner-chosen sim-side service-time model (Approach A).** Adding a per-customer service duration derived from `serveRate` is the single change that most directly restores core game-feel — customers are served *at the counter*, serving gets faster when you buy serve-rate upgrades, and a real (upgrade-extendable) line forms. Pair it with the world-side pieces (speed-scaled `dt` and the at-counter `onServed` callback) so the animation matches. Because this touches `src/sim/*`, it **must** be re-validated with `tools/balance-probe.mjs` across easy/normal/hard before shipping (see the locked decisions in §1).

---

## 3. Prioritized issue list

| Rank | Title | Category | Severity | Fix complexity | Verifier-confirmed? | Primary files |
|---|---|---|---|---|---|---|
| 1 | Customers buy on entry, not at the kiosk (sale VFX/SFX fire ~2.5s early) | sim-world-desync | medium | small (B) / medium (A) | ✅ confirmed (severity ↑ to medium) | `src/main.js`, `src/world/Customers.js`, (opt) `src/sim/BusinessDay.js`, `src/sim/balance.js` |
| 2 | 1x/2x/4x speed only moves the clock, not the crowd | sim-world-desync | medium | small | ✅ confirmed (no corrections) | `src/main.js`, `src/world/Customers.js`, `src/sim/balance.js` |
| 3 | Customer line never builds (rigs skip the standing QUEUE state) | sim-world-desync | medium | small | ✅ confirmed (minor numeric nits) | `src/world/Customers.js`, (opt B) `src/sim/balance.js`, `src/sim/customerDecision.js` |
| 4 | Shop relocate has no phase gate → mid-OPEN relocate exploits the Stadium win counter | wired-but-broken | medium | small | ✅ confirmed (severity ↑: win-condition correctness, not cosmetic) | `src/ui/Modals.js`, (comment) `CONTRACT.md` |
| 5 | Marketing/Staff controls feel "dead" (no click feedback) | works-but-invisible | low | small | ✅ confirmed (2 minor factual nits) | `styles/ui.css`, `src/ui/SidePanel.js`, `index.html` |
| 6 | Pitcher never visibly drains | works-but-invisible (missing-feature, NOT a not-wired regression) | low | small | ✅ confirmed (category corrected) | `src/world/LemonadeStand.js`, `src/main.js`, `src/sim/balance.js`, (opt) `src/ui/HUD.js`, `index.html` |
| 7 | Lemons/sugar spoilage too subtle to observe | works-but-invisible | low | small | ✅ confirmed (no material corrections) | `src/ui/SidePanel.js`, (opt) `src/ui/Modals.js` |
| 8 | writeSave swallows localStorage-full errors silently (prior-sweep carryover) | wired-but-broken | medium | small | n/a (known, not yet fixed) | `src/main.js` |
| — | Relocation feature works as designed (MORNING flow) | proactive-check | n/a (no fix) | n/a | ✅ confirmed working | — |

> Severity reflects player-facing impact: the three desync items are **medium** because they undermine core game-feel even though no data is lost; the relocate phase-gate is **medium** because it can corrupt the win counter; the writeSave carryover is **medium** (silent run loss); the observability items are **low** (purely cosmetic/feedback). Note: Issues #1, #2, #3, #6 all share the desync/presentation roots described in §2 — fixing the root resolves the symptom cluster.

---

## 4. Per-issue detail

### Issue #1 — Customers buy on entry, not at the kiosk (RANK 1)

**Player symptom:** "the ones that are going to purchase they purchase as soon as they enter the screen and not when they get to the kiosk... there doesnt seem to be a speed at which the customers are taken care of." The +$ coin pop, ka-ching, pour sound, and cash tick fire the instant a customer walks on, ~2.5s before their rig reaches the counter.

**Root cause (grounded):**
- The sim has **no per-customer service dwell**. `BusinessDay.step()` runs `_spawn` (arrivals) then `_serve` in the **same** 1/60s tick, so an id pushed onto `this.queue` at `BusinessDay.js:318` is an immediate serve candidate at `BusinessDay.js:350`. The only throughput limiter is the abstract `serveCredit` budget + the optional brew stall.
- `CUSTOMER_SERVED` + `SALE` + `CASH` + `INVENTORY` are emitted **synchronously** at sell time (`BusinessDay.js:395-398`); `EventBus.emit` is a synchronous for-loop (`EventBus.js:42-50`).
- In `main.js` there are **two** `CUSTOMER_SERVED` handlers: `main.js:274` routes to `customers.serve(id)` which correctly **defers** the rig's happy-bob via `pendingOutcome` while `WALK_IN` (`Customers.js:155-158`, consumed at `Customers.js:245-251` — verified, returns before `rig.state = STATE.QUEUE`). BUT `main.js:281-284` fires `vfx.coinPop` + `sfx.sale` **immediately**, and `main.js:287-289` fires `sfx.pour` immediately — **neither checks rig position**.
- Walk-in time = `SPAWN_OFFSET / WALK_SPEED = 8 / 3.2 = 2.5s` (`Customers.js:45-47`); a glass becomes servable in ~0.2s at 1x (`SERVE_BASE = 1.2` glasses/min, `balance.js:99`). So the audiovisual sale fires ~2.5s before the rig arrives.

**Why it happens:** The deferred-outcome refinement lives in `Customers.js`, but the decoupled coin/sound wiring in `main.js` was written straight off the event with no position gate. **Verifier note:** CONTRACT §6 (lines 354-360) and §10 (line 557) *authoritatively* specify `SERVED → vfx.coinPop()/sfx.sale()` with no position gate, and §7 documents no per-customer dwell — so the immediate-fire wiring is **contract-conformant**; the contract itself encodes the desync. This is an emergent defect, not a deliberate design choice. Neither proposed fix breaks documented intent.

**Proposed fix approach — OWNER DECISION (2026-06-14): do BOTH. (A) is the primary, sim-side fix; (B) is the required world-side complement so the animation matches.**
- **(A) Sim-side service dwell [PRIMARY — chosen].** Add a per-customer service duration in `BusinessDay` derived from `serveRate` — e.g. `serviceMinutes = SERVICE_TIME_BASE / serveRate` with a new `SERVICE_TIME_BASE` in `balance.js` — so a sale only completes/emits once the front customer has accrued service time. The point is intentional: serve-rate upgrades/staff (Cashier `cashierMult`, Juicer) now visibly speed the line. This naturally desyncs spawn from serve and **also drives Issues #2 and #3**. Changes feel/economy → **MUST be re-validated with `tools/balance-probe.mjs`** across easy/normal/hard, with the balance owner.
- **(B) Arrival-gated presentation [REQUIRED complement].** Stop firing coin/sale/pour off the bus in `main.js`. Instead route them through `Customers`: when the rig actually plays its served beat at the counter (`_startServed`, reached either immediately for a QUEUE rig or via `_updateWalkIn` for a WALK_IN rig), invoke an `onServed` callback passed into the `Customers` constructor — mirroring the existing `WeatherFX.onFlash` pattern (`main.js:209`). This keeps world modules bus-free and makes the +$ coin / ka-ching / pour land exactly when the rig is at the kiosk. The `_findForExit` front-rig fallback (`Customers.js:315-322`) guarantees a rig to fire at even on pool exhaustion. Cash/HUD tick can stay immediate (numeric ledger) or also defer. With (A) modeling real dwell, the sim's `CUSTOMER_SERVED` now fires close to counter-arrival anyway, so (B) mostly tightens the final beat.

**Files to touch:** `src/world/Customers.js` (add `onServed` invocation in `_startServed`), `src/main.js` (constructor callback + remove direct coin/sound from the `CUSTOMER_SERVED`/`SALE` handlers). For (A): `src/sim/BusinessDay.js`, `src/sim/balance.js`.

**Acceptance criteria:** At 1x, a customer walking on does NOT trigger the +$ coin / ka-ching / pour until the rig has visibly reached the counter; coin/sound coincide with the 😋 bob. No `CUSTOMER_SERVED`-driven coin/sound fires for a rig still in `WALK_IN`. Sale count/value (`today.served`, revenue, cash) unchanged vs. current balance for a given seed/speed under (B). No console errors across a full day at each speed. *Automatable check:* instrument `onServed` and assert it never fires while the matching rig's `state === WALK_IN` over a headless day.

**Risk / intentional-design notes:** (B) is low-risk and reuses an existing pattern; it deviates from the literal §10/§6 wiring but stays consistent with the `onFlash` precedent. (A) changes game feel and economy and must be balance-probe'd. Do not touch the sim ledger under (B).

**Open questions:** ~~true single-server dwell vs presentation-only~~ — **DECIDED: sim-side dwell (A)**. Remaining: what is `SERVICE_TIME_BASE` (the base seconds/glass at `serveRate=1`)? Should cash/HUD tick stay immediate or defer with the coin? Should the dead `CUSTOMER_LEAVE` wiring (`main.js:276`, never emitted) be implemented or removed? (It's a latent gap, not a live bug — close-time flush uses `CUSTOMER_REJECTED`, `BusinessDay.js:416-420.`)

---

### Issue #2 — 1x/2x/4x speed only moves the clock, not the crowd (RANK 2)

**Player symptom:** "the 1x 2x 4x speeds just seem to speed up the day, the customers dont seem to buy moving faster or actually progressing the day faster except the timer."

**Root cause (grounded):**
- **The sim DOES scale fully with speed** (this refutes the naive "arrivals don't scale" hypothesis): in `BusinessDay.step` the clock (`:187`), arrivals `expected` (`:216`), and via `dMin` the melt (`:196`), brew (`:206`), and `serveCredit` (`:224`) are all multiplied by `state.speed`.
- **The world does NOT.** `state.speed` is referenced in exactly two places in the codebase (`BusinessDay.js:187`, `:216`) plus the HUD setter. `Loop.js:88,105` hands `onFrame` the raw wall-clock `realDt`; `main.js:364` passes that straight to `customers.update(dt)` (also `stand.update`, `vfx.update`, `weatherFX.update`) with **no `state.speed` multiplier**. So the crowd animates at 1x cadence regardless of speed.
- **Compounding starvation:** at 4x the open day is only 30 real seconds (`DAY_REAL_SECONDS 120 / 4`) but each rig needs a fixed real-time budget to cross the scene (~2.5s walk-in + 1.0s react + ~2.5s walk-out) and the pool is `MAX_VISIBLE_CUSTOMERS = 16` (`balance.js:102`). The sim fires spawns ~4x faster than a rig can traverse, so `Customers.spawn()` repeatedly hits the pool-exhausted silent skip (`Customers.js:122-123`) — the crowd looks the same as 1x while the sim churns off-screen.

**Why it happens:** `state.speed` lives only in the sim step; the conductor (`main.js` `onFrame`) never applies it to world updates.

**Proposed fix approach:** Feed `state.speed` into the per-frame world updates, **only while OPEN**, in `main.js` `onFrame` (the one conductor that owns wiring, CONTRACT §10):
```js
const simDt = state.phase === 'OPEN' ? dt * state.speed : dt;
customers.update(simDt);
```
Leave `controls.update()` on real dt; `dayNight.update` already follows the live clock (`main.js:356`) so it stays correct. Weather/clouds/vfx scaling is a judgement call (scale for consistency or leave real-time). Then **re-tune for high speed**: the `Customers.update` dt clamp (`Customers.js:213`, currently 0.1) will cap a 4x-scaled frame and cause stutter/teleport — raise the clamp proportionally to speed and/or substep the customer update; consider enlarging the pool (`balance.js:102`). Verify REACT_TIME beats (`Customers.js:276/291`) shorten with speed so a served rig doesn't linger 1 real second at 4x.

**Files to touch:** `src/main.js` (`onFrame`), `src/world/Customers.js` (dt clamp / substep / REACT_TIME), `src/sim/balance.js` (pool size, if enlarged). Do NOT touch `Loop.js` or `BusinessDay.js`.

**Acceptance criteria:** At 2x/4x while OPEN, rigs walk/queue/serve/walk-out at proportionally faster real cadence (a served-and-leave cycle takes ~1/2 / ~1/4 the wall-clock of 1x); rig turnover per real second rises with speed; no teleport/snap/skipped walk-in from dt-clamp or pool exhaustion. *Critical regression guard:* a deterministic-seed run of the same day at 1x vs 4x must still produce **identical report numbers** (the sim already does this; the world must never write to `state`).

**Risk / intentional-design notes:** Confirm scaling `onFrame` dt does not feed back into the sim (it must not — world is read-only on state). The dt-clamp and pool size need a quick perf/visual check.

**Open questions:** Scale weather/vfx too, or only the crowd? Exact clamp remedy (scale / substep / enlarge pool)? Should REACT_TIME shorten linearly or stay slightly longer for legibility at 4x?

---

### Issue #3 — Customer line never builds (RANK 3)

**Player symptom:** "the customer lines never build up." Customers walk up, react, and leave; a standing line essentially never forms even on busy days.

**Root cause (grounded) — two compounding causes, dominated by the desync:**
- **(1) PRIMARY (world desync):** The world rig defers a served/rejected reaction until walk-in completes (`Customers.js:146-151`), but the sim decides the outcome essentially instantly. `serve()`/`reject()` (`Customers.js:152-161`, `165-174`) see the rig still `WALK_IN` and stash `pendingOutcome`; `_updateWalkIn` (`Customers.js:232-254`, **verified**) consumes it on arrival and **returns at line 250, before `rig.state = STATE.QUEUE` at line 253** — so the rig goes `WALK_IN → SERVED/REJECTED`, never entering the standing `QUEUE` state. The contract chain (`CONTRACT.md:355-357`) `WALK_IN → QUEUE → AT_COUNTER → reaction` collapses to `WALK_IN → reaction`. **Verifier empirical:** replicating the exact deferral rule against the live sim, **100% of customers** (736 Suburbs, 5479 Stadium across 8 seeds) had their outcome decided before the 2.5s walk-in completed, and **ZERO** rigs ever entered QUEUE. The desync is total.
- **(2) SECONDARY (sim by-design cap):** Even the sim queue is capped at `patience` by Gate 2 of `decide()` (`customerDecision.js:30`: `if (queueLength >= patience) reject LINE_TOO_LONG`). `patience` is `BASE_PATIENCE (3)` + small location/upgrade/staff/news bonuses (`GameState.derived` `:165-173`). **Verifier correction:** Suburbs derived patience = 5 (BASE 3 + location bonus 2), so it allows up to 4 waiting; measured **max sim queue = 4 at BOTH Suburbs and Stadium**. (The original diagnosis understated Suburbs and implied only Stadium builds a queue — both reach the same ~4 cap.) A *long* line is mathematically impossible by design; even a perfect world fix tops out at a few rigs.
- Dead code: the sim never emits `CUSTOMER_LEAVE`, so `customers.leave` (`Customers.js:179-186`) is unreachable in normal play.

**Why it happens:** Same instant-decision-vs-2.5s-animation root as Issue #1.

**Proposed fix approach — OWNER DECISION (2026-06-14): Option B (lines start short ~3–4 and UPGRADES extend them). Build it on top of Option A's visible standing line.**
- **World base (from Option A):** In `_updateWalkIn`, do NOT immediately consume `pendingOutcome`; instead set `rig.state = STATE.QUEUE` and start a small per-rig queue timer (`QUEUE_MIN_DWELL`, ~0.4–0.8s, tunable — coordinate with Issue #1's service dwell, they are the same concept), and only run `_startServed`/`_startRejected` once that timer elapses in `_updateQueue`. The rig stands visibly in line; the line behind it holds; the reaction still plays at the counter. This **restores** the contract chain `WALK_IN → QUEUE → reaction`. (With Issue #1's sim-side service time, the sim itself now holds a real queue, so the world line is no longer an illusion.)
- **Upgrade-scaled line length (the chosen lever):** make max line length grow with purchases. Today `patience = BASE_PATIENCE(3) + location/upgrade/staff/news bonuses` (`GameState.derived` `:165-173`) and Gate 2 rejects when `queueLength >= patience` (`customerDecision.js:30`). Add (or extend) patience-granting upgrades in `balance.js` so the default stays ~3–4 and each relevant upgrade raises the cap by a tuned amount/percentage. Also raise `MAX_VISIBLE_CUSTOMERS` (`balance.js:102`) if the max patience can exceed the visible pool. **Economy/balance change → MUST re-validate with `tools/balance-probe.mjs`** (profit, win days, losability) across easy/normal/hard before shipping; this is a balance-owner decision (how many tiers, how much each adds, price).

**Files to touch:** `src/world/Customers.js` (`_updateWalkIn` + `_updateQueue` + `QUEUE_MIN_DWELL`). For B: `src/sim/balance.js`, `src/sim/customerDecision.js`.

**Acceptance criteria:** On a busy day the world holds ≥2 rigs in `STATE.QUEUE` simultaneously for a meaningful fraction of the busy period (today ~0.1-0.4%). Under Option A the sim's served/rejected/`LINE_TOO_LONG` tallies and end-of-day report are unchanged (verifiable because `src/sim/*` is untouched and `balance-probe.mjs` output is identical). Slot geometry (`_slotPosition`, `QUEUE_SPACING=1.1`, `queueDir +X` from `servicePoint`) lines rigs up sensibly (matches `CONTRACT.md:330-331`).

**Risk / intentional-design notes:** Option A alone yields only a short visible standing beat (a few rigs), **not** a long line, because of the secondary patience cap — set player expectation accordingly. A longer line needs Option B + balance re-validation. `MAX_VISIBLE_CUSTOMERS=16` already caps visible rigs (observed hitting 16 at Stadium).

**Open questions:** ~~longer line vs short standing line~~ — **DECIDED: start ~3–4, upgrades extend it (balance lever)**. Remaining: which upgrade tiers grant patience and how much each adds (balance-owner call); right `QUEUE_MIN_DWELL`; shorten `SPAWN_OFFSET`? *Note `QUEUE_MIN_DWELL` overlaps Issue #1's service-dwell concept — implement once, share it.*

---

### Issue #4 — Shop relocate has no phase gate → mid-OPEN relocate exploits the Stadium win counter (RANK 4)

**Player symptom:** None reported directly; surfaced during the proactive locations check. The player wants confidence the shop/relocation works. **This is the only genuine sim-correctness bug in the pass.**

**Root cause (grounded):** Unlike `SidePanel` (which disables all controls when `phase !== 'MORNING'`, `SidePanel.js:175`), the Shop modal has **no phase gate**. `#btn-shop` (`index.html:66`) opens unconditionally (`Modals.js:412-415`) and the relocate handler (`Modals.js:374-390`) is always live. Per-day economic constants (`this.W`, `this.nDay`, `this.priceFactor`, `this.raf`) lock in `open()` (`BusinessDay.js:140-144`) and the OLD location's rent was already deducted (`BusinessDay.js:121-131`). So a mid-OPEN relocate flips `state.currentLocation` and resets rep while the running day keeps the old traffic/wtp/rent — a transient UI↔sim desync that resolves next `open()`. **BUT (verifier — severity raised from cosmetic to medium):** two close-time reads from `state.currentLocation` make it more than cosmetic:
- `BusinessDay.js:445` `report.location = LOCATION_BY_KEY[state.currentLocation].label` — the report **header misattributes** the just-finished day to the NEW venue even though it ran on the OLD one. (Verified at line 445.)
- `BusinessDay.js:493` `if (state.currentLocation === 'stadium' && profit > 0) state.stadiumProfitableDays += 1;` — relocating to Stadium mid-OPEN **credits a profitable day actually earned at a cheaper/easier location toward the WIN condition** (`BusinessDay.js:501-508` gates the win on `stadiumProfitableDays`). **This is a win-condition exploit, not cosmetics.** (Verified at line 493.)

**Why it happens:** The shop phase gate was simply never added (uncovered gap, not a contract violation — `CONTRACT.md:502-504` describes the Shop button with no phase requirement, while `:498-499` mandates the gate only for SidePanel).

**Proposed fix approach:** Phase-gate the shop's **location moves** to MORNING only, mirroring SidePanel. Cheapest: in `Modals.renderLocations`, when `state.phase !== 'MORNING'` render the "Move here" buttons disabled with a hint ("Move between days"). This prevents the only state mutation that conflicts with `open()`'s locked constants and the close-time reads. **Upgrades can stay live** — `BusinessDay.step` re-reads `state.derived()` every step (`BusinessDay.js:182`), so buying an upgrade mid-day is NOT desynced; relocation is the one shop action that conflicts. Also fix stale "(20)" comments (the live dialog correctly shows 40 via `RELOCATE_REP_FLOOR`): `Modals.js:375` AND `Modals.js:7` (file header) AND `CONTRACT.md:504` ("reputation resets to 20").

**Files to touch:** `src/ui/Modals.js` (`renderLocations` phase gate + comment at `:7`, `:375`), `CONTRACT.md` (comment at `:504`). No change to the relocate setter, demand math, rent path, or unlock gating — all verified correct.

**Acceptance criteria:** "Move here" buttons are disabled when `state.phase !== 'MORNING'`, so `state.currentLocation` can never disagree with the running day's locked `W`/`nDay`/`priceFactor` or the already-paid rent, and the Stadium win counter / report header can never be mis-credited. Normal MORNING flow still works: relocate → next `open()` charges new rent×rentMult, arrivals scale to new `baseTraffic`, willingness uses new `wtpBase`, report header reads the new location, rep bars start at 40. Locked locations show "Locked · $<unlockNetWorth>" and unlock exactly when `netWorth` crosses the threshold at close. *Manual playtest required* to confirm the relocate flow end-to-end (see §6).

**Risk / intentional-design notes:** The fix matches the contract's MORNING-setup intent. The relocation **happy path is fully correct** (verified end-to-end): `relocate` (`GameState.js:333-339`) → `currentLocation` + `locationRep[key]=40/40`; next `open()` reads new rent (`BusinessDay.js:115/121`), `willingness` reads new `wtpBase` (`demand.js:45`), `nDay` reads new `baseTraffic` + `popularityFactor(rep)` (`demand.js:94/103`); unlock gating at `BusinessDay.js:488-489`. The player's "will it work" concern is satisfied — this fix only hardens an edge case. **Verifier correction:** no `src/world/*` file reads `currentLocation`, so relocation produces no visible world change — the only confirmation of a move is the next day's report header + rep bars dropping to 40. (Reword from the diagnosis's "no scenery exists" — the directory does exist; nothing in it reacts to location.)

**Open questions:** Permit relocate only between days (MORNING), or also from the REPORT screen? Is `window.confirm()` reliably visible above the modal scrim during play (handler wired; not browser-verified — low risk, native modal is independent of `#modal-layer`)?

---

### Issue #5 — Marketing/Staff controls feel "dead" (RANK 5)

**Player symptom:** "the marketing and staff options dont seem to be clickable to be able to be used."

**Root cause (grounded) — works-as-designed; feedback/affordance gap + phase gate, NOT a broken or intercepted click:**
- **(1) No visible feedback on click.** The ad selector's only feedback is `paintAdSelector()` toggling a `.active` class (`SidePanel.js:367`), but **`styles/ui.css` has NO `.ad-btn` or `.ad-btn.active` rule** (verified: only `#ad-select` flex container at `ui.css:558-562`). So selecting a tier produces no highlight. Staff checkboxes toggle and write state but the panel shows no app-level readout, cost/wage preview, or capacity change (`SidePanel.js:162-163` only mirrors `.checked`).
- **(2) Phase gate.** `setEnabled()` disables `cashier`/`clown` + every ad button when `phase !== 'MORNING'` (`SidePanel.js:573-585`), and the ad handler early-returns unless MORNING (`SidePanel.js:128`). During OPEN/REPORT they are greyed by design.
- The wiring is correct end-to-end: `setAd`/`setStaff` write state (`GameState.js:308-315`); `derived()` consumes `cashierMult → serveRate` and `clown → patience` (`GameState.js:158,160,171`); `open()` charges ad cost + wages (`BusinessDay.js:116-119`); ad `adFactor` is consumed in `demand.js:102`. **Verifier corrections:** (a) the diagnosis said `nDay()` reads `adFactor` — there is no `nDay()`; it's consumed in `demand.js:102` (wiring claim substantively correct, only the function name was wrong). (b) staff toggles are not 100% feedback-free — the native browser checkmark appears; the accurate point is there's no *app-level* readout of wage cost/effect. **InfoTips click-interception ruled out** (`.info-pop` is `display:none !important` when hidden, `ui.css:1152-1154`; "?" is a sibling `afterend` the label, never over the checkbox).

**Why it happens:** The `.active` class was never styled and no staff readout was ever added; the broad phase gate silently disables the controls outside MORNING.

**Proposed fix approach (pure UI — do NOT touch `GameState`/`BusinessDay`, and do NOT add new bus events — CONTRACT §728 states "Ad/staff toggles emit nothing new"):**
1. **[Quick win]** Add `.ad-btn` and a strong `.ad-btn.active` selected-state rule in `styles/ui.css` (accent fill, inset ring, checkmark). `paintAdSelector` already toggles `.active`, so styling alone makes selection visible.
2. Add a small live MORNING readout for staff (e.g. "+$20/day Cashier, +$15/day Clown" from `STAFF.wage`, and/or fold into the capacity/serve-rate hint), repainted on the existing change handlers (`SidePanel.js:135-140`). Optionally style the `.staff-toggle :checked` state.
3. Make the disabled state legible outside MORNING (tooltip/hint "available before you Open"). Verify controls re-enable on `DAY_START` (they do — `refreshAll` via `setEnabled`, `SidePanel.js:175,180`).

**Files to touch:** `styles/ui.css` (new `.ad-btn`/`.ad-btn.active`), `src/ui/SidePanel.js` (staff readout on change handlers, optional disabled hint), `index.html` (if a readout element is needed).

**Acceptance criteria:** In MORNING, clicking a Marketing tier visibly highlights it and reflects the daily ad cost; clicking a staff toggle shows an immediate on-screen change (cost/overhead readout and/or highlighted toggle). Opening deducts correct ad cost + wages (already correct). Outside MORNING controls are clearly disabled (not broken). No regression to InfoTips "?" popovers. Sim files unchanged. *Manual playtest to confirm.*

**Risk / intentional-design notes:** Contract-confirmed intentional: toggles emit no bus events (§728) and are disabled outside MORNING (§498-499). The fix neither breaks intent nor needs sim changes.

**Open questions:** Did the player interact during MORNING (missing styling is the whole fix) or post-open (phase gate needs a clearer disabled affordance)? Confirming the moment of interaction pins `reproducedInCode` from partial → yes.

---

### Issue #6 — Pitcher never visibly drains (RANK 6)

**Player symptom:** "the pitchers never drain." The big pitcher appears permanently full no matter how many glasses sell.

**Root cause (grounded) — the pitcher DOES drain in the sim; it is never surfaced. Two gaps combine:**
- **(1) Unwired SIM→WORLD edge:** `BusinessDay` emits `Events.INVENTORY { inv, pitcher }` after every serve (`BusinessDay.js:398`, payload at `:590-595`), but `main.js` has **NO `bus.on(Events.INVENTORY)` subscription in its bus→world block at all** (verified — only WEATHER, PRICE, CUSTOMER_*, SERVED, SALE, STOCKOUT are wired, `main.js:258-341`). The world never hears the pitcher changed. (This also means any stock-level world visual — cup stack, ice — is unwired the same way.)
- **(2) Missing world setter:** `LemonadeStand` exposes only `setPrice(price)` and `update(dt)` (vendor idle). The pitcher's juice fill is built once as a fixed-height cylinder in a **local variable `juice`** (`LemonadeStand.js:229-232`, verified — never assigned to `this`, never referenced again). It's permanently-full decoration.
- The sim is correct: `serveGlass()` does `pitcher.glassesLeft -= 1` (`GameState.js:245`); `brewPitcher()` refills to `GLASSES_PER_PITCHER = 8` (`GameState.js:219`, `balance.js:11`). `SidePanel`'s capacity readout reads `pitcher.glassesLeft` but is a derived MORNING-only "can serve ~N" line (`SidePanel.js:394-395,412-413`), greyed out during the OPEN drain (`SidePanel.js:175`). HUD's INVENTORY handler repaints cash only (`HUD.js:135-138`).

**Why it happens (verifier CATEGORY CORRECTION):** This is **NOT a not-wired regression** — it is a **missing/unspecified feature**. CONTRACT §10 (lines 553-559) deliberately does NOT list INVENTORY→world; `main.js:258-341` matches that list exactly. CONTRACT §6 (line 341) documents `LemonadeStand`'s API as `setPrice(price)` + servicePoint/queueDir and specs the pitcher as **decoration**. There is no `setPitcherFill` in the contract surface and no text implying a live gauge. INVENTORY carrying `pitcher` *enables* such a feature but does not mandate it. **This is net-new presentation work, and any setter added is an additive extension to the §6 surface (flag it as such).**

**Proposed fix approach (minimal = steps 1+2; step 3 is the cheapest *visible* win):**
1. **Add `setPitcherFill(frac01)` to `LemonadeStand`.** In `_buildPitcher` store the juice mesh + base height/position on `this` (e.g. `this._juice`, `this._juiceFullHeight=0.62`, `this._juiceBaseY=-0.05`). `setPitcherFill` scales `this._juice.scale.y` and re-anchors Y to drain from the top. Pure presentation, no bus import (CONTRACT §6 compliant).
2. **Wire it in `main.js`.** Add `bus.on(Events.INVENTORY, ({ pitcher }) => stand.setPitcherFill(pitcher.glassesLeft / GLASSES_PER_PITCHER))` after the PRICE handler (~`main.js:269`), importing `GLASSES_PER_PITCHER` from `balance.js`. INVENTORY fires after every serve and on init.
3. **[Cheapest visible win, optional]** Add a `#hud-pitcher` element to `index.html` and paint a "Pitcher: 5/8" / small bar in `HUD.js`'s INVENTORY handler. The HUD is always visible (unlike the MORNING-only SidePanel), so this is what the player will actually watch drain during a rush. (Additive beyond §9's HUD spec — fine.)

**Files to touch:** `src/world/LemonadeStand.js` (setter), `src/main.js` (wire + import). Optional: `src/ui/HUD.js`, `index.html`. Do NOT touch `src/sim/*`.

**Acceptance criteria:** Open on a warm/sunny day with stock and watch a rush at 1x: (a) the 3D pitcher visibly lowers as glasses sell and refills on brew; (b) if added, the HUD indicator counts 8→0→8 in real time during OPEN; (c) over a day the pitcher empties/refills multiple times; (d) no console errors; (e) **sim numbers unchanged** (served/glassesMade/cash identical — display-only). *Manual playtest.*

**Risk / intentional-design notes:** **Brew-stall caveat:** `brewPitcher` refills `glassesLeft` to 8 the instant a brew *starts* (then stalls behind `brewTimer`), and `_emitInventory` fires there too — so a naive `fill = glassesLeft/8` will visually **snap back to full at brew-start**. It still drains 8→0 then jumps full on each refill — acceptable and far better than permanently-full; if a smoother look is wanted, gate the world on `brewing`. Not a blocker. Flag the `setPitcherFill` addition as a §6 contract-surface extension in any PR.

**Open questions:** HUD gauge desired, or only the 3D fill? Should the cup stack (`LemonadeStand._buildCups:254-271`) and ice prop also deplete from INVENTORY for consistency (same not-wired root)? Did the player expect a 3D fill or a UI counter? (Either/both resolves the report.)

---

### Issue #7 — Lemons/sugar spoilage too subtle to observe (RANK 7)

**Player symptom:** "the lemons and sugar dont seem to expire."

**Root cause (grounded) — fully wired and correct; invisible for two compounding reasons:**
- **(1) FIFO throughput churn:** a competent player buys ~one pitcher's worth of ingredients/day and brews through it, so batches rarely survive to shelf-life (lemon=2 days, sugar=3 days, `balance.js:86`). In balanced runs lemon+sugar spoilage is literally **$0.00/day**; it only fires on over-buying a bulk crate, and even then only $2-$23 over many days.
- **(2) No in-the-moment cue:** when it fires, it shows ONLY as small signed-dollar rows in the buried "Spoilage & Waste" report section (`Modals.js:196-206`), dwarfed by ice melt / wasted-pitcher / COGS, with NO side-panel or 3D cue, and the inventory drop at close looks identical to normal usage — so the player can't attribute it.

**Why it happens:** The mechanism is correct (verifier ran it headless): `applySpoilage` (`spoilage.js:39-49`) ages batches via `ageBatches` (drops batch when `state.day - dayBought >= SHELF_LIFE[kind] + diff.shelfLifeBonus`, `spoilage.js:70-80`), records `qty*UNIT_COST` into `today.spoilage`, then `syncInv()`. Batches dated in `buyBulk` (`GameState.js:279,282`), consumed FIFO in `brewPitcher → _consumeBatches` (`GameState.js:215-238`). Confirmed: a 12-lemon batch bought day 1 spoils end of day 3 ($2.40); 12 sugar end of day 4 ($3.60); Mr. Fridge ($249.99, `balance.js:188-189`) sets `noSpoil` and zeroes it; easy difficulty `shelfLifeBonus=1` shifts lemon to day 4. **Asymmetry is the crux:** the only UI surfacing anywhere in `src/ui` is the four report rows — there is NO side-panel freshness cue, while ice HAS a dedicated literacy note (`paintIceNote`, `SidePanel.js:453+`).

**Proposed fix approach (observability, not wiring — needs no new plumbing; `dayBought` already on state and the panel already redraws on `Events.INVENTORY`, `SidePanel.js:181`):**
1. **[Recommended]** Surface freshness in the side panel inventory: show each ingredient's oldest-batch age / "expires in N days" badge, plus an at-risk warning ("X lemons expire tonight") mirroring the existing ice-leftover note (`SidePanel.js:455-466`).
2. Make the report legible: only show lemon/sugar rows when nonzero (or add a shelf-life InfoTip) so cause and effect connect.
3. Do NOT change `applySpoilage`'s trigger or the FIFO/age math — both correct.

**Files to touch:** `src/ui/SidePanel.js` (freshness badge / at-risk note). Optional: `src/ui/Modals.js` (conditional rows / tooltip). Do NOT touch `src/sim/*`.

**Acceptance criteria:** (1) Regression guard: a lemon batch bought day D with no Fridge still spoils at close of D+2 (sugar D+3), recorded in `today.spoilage` and shown in the report. (2) The side panel shows oldest-batch freshness and warns when stock will expire at next close. (3) When spoilage occurs the report makes it unmistakable. (4) Manual repro: buy a 48-lemon crate, sell ~15/day for 3 days → visible expiry warning on day 2 and a nonzero "Spoiled lemons" report line on day 3, attributable to expiry not usage.

**Risk / intentional-design notes:** **Do NOT tune `SHELF_LIFE` or make spoilage more punishing without the balance owner** — the 2026-06 pass deliberately tuned the storage/ice economy and Mr. Fridge ($249.99) is explicitly sold as the spoilage counter; making spoilage harsher would reprice that upgrade. Contract-compliant: §4 lists spoilage as an allowed state mutator; no clause requires/forbids an in-the-moment cue, so a freshness badge is purely additive.

**Open questions:** Is spoilage meant to be a felt recurring pressure or just an edge-case over-buying tax (current behavior)? Should the report hide zero rows, or is the always-visible $0.00 line intentional so players learn the categories?

---

### Issue #8 — writeSave swallows localStorage-full errors silently (PRIOR-SWEEP CARRYOVER)

**Source:** Known item from a prior sweep, not yet fixed. Tracked here so the future session doesn't lose it.

**Symptom:** A player can lose a run with no warning. If `localStorage` is full or blocked, the autosave silently fails and the player has no idea their progress isn't being saved.

**Root cause (grounded, verified):** `writeSave` (`main.js:316-322`) wraps the `localStorage.setItem` in a `try/catch` whose catch body is just a comment — `// storage blocked/full — save silently skipped (never fatal to play)` (`main.js:319-321`). The failure is swallowed with no surfacing to the player.

**Why it happens:** The guard was intentionally added so a blocked write never breaks a run (good), but it surfaces nothing (the gap).

**Proposed fix approach:** Surface the failure **once** per session without spamming. In the catch, fire a one-time toast (e.g. `vfx.toast('Save failed — progress may not be kept')` or a HUD warning), guarded by a module-level boolean so it only shows the first time a write fails in a session. Keep the write non-fatal (never throw). Pure `main.js` change; no sim changes; persistence stays pure.

**Files to touch:** `src/main.js` (`writeSave` catch + a one-shot flag).

**Acceptance criteria:** When a `localStorage.setItem` throws (simulate by filling/blocking storage or stubbing `setItem` to throw), the player sees exactly one warning toast/notice; subsequent failing writes in the same session do not re-toast; gameplay continues uninterrupted (no throw, no console error beyond the intended notice). *Automatable:* stub `localStorage.setItem` to throw in a headless harness, trigger DAY_START/DAY_END, assert the toast fires once.

**Risk / intentional-design notes:** Keep it non-fatal — the original guard's purpose (never break a run) must be preserved. A one-time toast avoids nagging.

**Open questions:** Toast vs. a persistent HUD "save off" indicator? Should it retry/clear the slot when storage frees up? (Out of scope for the minimal fix.)

---

## 5. Suggested execution plan for the future session

Group by **disjoint files** so parallel agents don't collide. Two shared-file clusters MUST be one coordinated edit each.

### Execution groups (parallelizable)

- **GROUP A — Desync cluster [SHARED FILES: `Customers.js` + `main.js` + `BusinessDay.js`/`balance.js`/`customerDecision.js` — ONE coordinated agent, do NOT split].** Covers **Issues #1, #2, #3**. Per the locked owner decisions (§1), this is now a **sim-side + world** change, not world-only. A single coordinated agent should: (a) **[sim, #1]** add `SERVICE_TIME_BASE` to `balance.js` and a per-customer service dwell in `BusinessDay` (`serviceMinutes = SERVICE_TIME_BASE / serveRate`) so serves complete at counter-arrival speed and scale with serve-rate upgrades; (b) **[world, #2]** scale `customers.update(simDt)` while OPEN in `main.js` `onFrame` + raise the dt-clamp/substep so 4x doesn't teleport; (c) **[world, #1]** the at-counter `onServed` callback in `Customers._startServed` + `main.js` constructor so coin/sound land at the kiosk; (d) **[sim+balance, #3]** upgrade-scaled `patience` in `balance.js`/`customerDecision.js` (default ~3–4, upgrades extend) + a shared `QUEUE_MIN_DWELL` in `Customers` so rigs visibly stand. **Because this touches `src/sim/*`, running `tools/balance-probe.mjs` (easy/normal/hard) and getting balance-owner sign-off is MANDATORY, not optional.**
- **GROUP B — Shop phase gate + comment fixes [`Modals.js`, `CONTRACT.md`].** Issue #4. Disjoint from all other groups. Independent agent.
- **GROUP C — Side-panel feedback [SHARED FILE: `SidePanel.js` — ONE coordinated agent].** Covers **Issue #5** (staff readout on change handlers) and **Issue #7** (ingredient freshness badge/at-risk note). Both edit `SidePanel.js` painters; coordinate so the two readouts don't fight over the same render path. Issue #5 also edits `styles/ui.css` (`.ad-btn`) and possibly `index.html`; Issue #7 optionally edits `Modals.js` (conditional report rows) — note `Modals.js` overlaps GROUP B, so sequence C-after-B or have one agent own `Modals.js`.
- **GROUP D — Pitcher fill [`LemonadeStand.js`, `main.js` (INVENTORY wire), opt `HUD.js`/`index.html`].** Issue #6. **`main.js` overlaps GROUP A** (both add wiring in the bus→world block / constructor). To avoid a merge conflict in `main.js`, EITHER fold the INVENTORY wire into GROUP A's `main.js` edit, OR sequence D after A. Recommend: GROUP A owns all `main.js` edits; D provides the `LemonadeStand.setPitcherFill` + HUD pieces and hands the one-line INVENTORY subscription to A.
- **GROUP E — writeSave toast [`main.js`].** Issue #8. **Also `main.js`** → same conflict surface as A and D. Fold into the single `main.js`-owning agent (GROUP A) or sequence last.

> **`main.js` is the conflict hotspot** (Issues #1, #2, #6, #8 all touch it). Designate ONE agent as the `main.js` owner for this pass and route all `main.js` edits through it; let the other agents produce `Customers.js` / `LemonadeStand.js` / `SidePanel.js` / `ui.css` / `Modals.js` changes that the owner integrates. Same for `Customers.js` (Issues #1, #2, #3 — one owner).

### Recommended order (shared-root-cause first)

1. **GROUP A (desync cluster)** — highest impact, unblocks the core feel; resolves #1/#2/#3 together. Decide Approach B-only (world) vs. +A (sim dwell, needs balance-probe) up front.
2. **GROUP D (pitcher)** — quick visible win; integrate its INVENTORY line into A's `main.js`.
3. **GROUP B (shop phase gate)** — fixes the only correctness bug (win counter); fully independent, can run in parallel with A/D.
4. **GROUP C (side-panel feedback)** — observability polish; run after B if C touches `Modals.js`.
5. **GROUP E (writeSave toast)** — fold into the `main.js` owner.

### Playtest vs. automated

- **Need a manual/visual playtest:** #1 (sale lands at counter), #2 (crowd moves faster at 4x without teleport), #3 (standing line visible), #5 (ad highlight + staff readout in MORNING), #6 (3D pitcher drains/refills), #7 (freshness warning appears before expiry). Use the `verify`/`run` skills to drive the app.
- **Can be automated/headless-asserted:** #1 (`onServed` never fires while rig is WALK_IN), #2 (deterministic 1x-vs-4x report parity), #3/#1 sim ledger unchanged (balance-probe identical under world-only fixes), #4 (relocate disabled outside MORNING; Stadium counter not credited on mid-OPEN move), #8 (stub `setItem` to throw → exactly one toast).

---

## 6. Regression / verification plan

**Run these existing tools after each group (and especially before declaring done):**

- **`npm test`** — full suite; baseline must stay green. Run after every group.
- **`tools/balance-probe.mjs`** — THE instrument for economy regressions (per MEMORY). For any world-only fix (#1-B, #2, #3-A, #5, #6, #7) the probe output must be **byte-identical** to baseline (proves the sim ledger is untouched). For any sim-side change (#1 Approach A, #3 Option B) the probe must still show acceptable win/loss/profit per the easy/normal/hard difficulty bands — **gate these behind the balance owner.**
- **smoke** test — app boots, no console errors, core loop runs.
- **playthrough** test — a full multi-day run completes; report numbers sane.
- **save-continue** test — autosave on DAY_START/DAY_END round-trips and resumes (relevant to #8; ensure the toast change doesn't break the happy-path save).
- **`_verify_earlyclose`** — guards the prior-sweep `_close` progression-before-save ordering; must stay green (Issue #4's close-time reads at `BusinessDay.js:445,493` sit right next to that progression block — confirm no regression).

**New assertions worth adding:**

1. **Sale-at-counter invariant (#1):** in a headless/instrumented run, assert the `onServed` callback never fires while the matching rig's `state === STATE.WALK_IN`. Catches regressions of the arrival-gating.
2. **Speed parity (#2):** deterministic-seed day at 1x vs 4x must produce identical end-of-day report (served, revenue, cash, spoilage). Guards against world dt scaling ever feeding back into the sim.
3. **Relocate phase-gate / win-counter integrity (#4):** assert relocating during `phase === 'OPEN'` is rejected/disabled, and that `stadiumProfitableDays` is only ever incremented for a day whose entire OPEN ran at the Stadium (i.e., `currentLocation` at `open()` === at `_close()`).
4. **Spoilage parity (#7):** regression guard that a lemon batch bought day D (no Fridge) still spoils at close of D+2 for `qty*UNIT_COST` (and D+3 with `shelfLifeBonus=1`), unchanged by the UI freshness work.
5. **Save-failure toast (#8):** stub `localStorage.setItem` to throw, fire DAY_START/DAY_END, assert exactly one user-facing notice and no thrown error.

---

*End of handoff. All file:line references above were re-read and verified against the working tree on 2026-06-14; where the verifier corrected a diagnosis (Issue #4 severity, Issue #6 category, the spoilage/queue numeric nits, the marketing `nDay` name), the corrected version is used and marked.*
