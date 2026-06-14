# Onboarding & First-Run Plan — Lemonade Stand Tycoon

**Date:** 2026-06-13 · **Status:** PLAN (not yet implemented) · **Author:** Claude (orchestrated design pass)
**Companions:** read `HANDOFF.md` (triage of the first-run problems) and `CONTRACT.md` (authoritative integration spec) first.

This document specifies a **first-time-user experience (FTUE)** — a fun, non-overbearing tutorial that gets a
new player ready to succeed — plus the **core-UX modernizations** that ship with it. Every step, selector,
and event below is grounded in the real code (file:line cited). The guiding research is summarized in §10.

> **The core insight:** the first run currently feels *dead* — a new player has **$20 and zero stock of all
> four ingredients** (`GameState.js:53`), the **Open button sits below the fold** in a cluttered 6-section
> panel, and **opening with empty stock is allowed** (`SidePanel.js:119-122`, no stock guard), so the day
> runs 09:00→18:00 with every customer rejected `OUT_OF_STOCK` = "nothing happened." The fix is **half
> structural, half tutorial**: make the UI self-evidently alive *and* teach by doing. NN/g is explicit that a
> self-evident UI beats any tutorial, and that forced upfront tours are "interrupting and quickly forgotten."

---

## 1. Vision & principles

A returning-player-grade first session in **under 3 minutes**, built as a short *teach-by-doing* spotlight
tour layered over the real controls — not a slideshow.

**Non-negotiable rules (anti-"overbearing"):**
1. **Optional & skippable, always.** One tiny welcome card → `Show me the ropes` / `I've got this`. Every
   coach-mark has a `Skip` and the whole tour an exit. Persisted so it never re-nags.
2. **Teach by doing, not reading.** Steps auto-advance off the real `EventBus` events the player triggers
   (`RECIPE`, `PRICE`, `INVENTORY`, `OPEN`, `CUSTOMER_SERVED`) — the tour can never desync from game state.
3. **Drive to first success, don't tour features.** We spotlight only the ~5 things needed to open Day 1 and
   make a sale. No "here is every panel."
4. **One short sentence per step** (<140 chars), pointing at the exact pixel.
5. **Self-evident first, tutorial second.** The structural fixes (sticky Open, readiness hint, alive Day 1)
   mean even a player who skips the tour succeeds.
6. **Respect the user.** `prefers-reduced-motion` honored, keyboard/focus never trapped, ARIA on overlays.

**Old-school feel preserved, modernized where it helps:** keep the warm cream/lemon chunky theme
(`--accent #FFD23F`, `--panel #FFF7E6`, `--action #6BBF59`, 14px radii — `ui.css:19-51`), the chalkboard
pricing, the weather forecast. The *modern* additions a 2002 game lacked: spotlight cut-outs, contextual
arrows, a live goal checklist, gentle pulses, and juicy payoff micro-interactions.

---

## 2. The first-run flow (step by step)

All steps run during **MORNING** (controls are disabled outside it — `SidePanel.js:398` `setEnabled`).
Triggered once, on the genuine first run only (see §5 gate). Each step = **spotlight target + one-line
callout + advance condition + juice**.

### Welcome card (blocking modal — reuse existing infra)
- **Build:** `makeModal('welcome')` + `showModal/hideModal` (`Modals.js:59-93`) so the scrim refcount
  (`#modal-layer.open`) arms/clears correctly. Blocking is *fine* here (nothing to interact with yet).
- **Copy:** *"Welcome! Make lemonade, sell it, get rich. Want a quick hand getting started?"*
- **Actions:** `Show me the ropes` (start coach-marks) · `I've got this` (skip → set `lst.tutorialDone`).
- Reuse `.modal`/`.modal-actions`/`.btn-primary`/`.btn-ghost` — **note:** `.btn-primary`/`.btn-ghost` are
  currently *unstyled placeholders* (they inherit the generic `#ui-root button` look — `ui.css:510`); add
  real rules as part of this work (§4).

### Coach-mark steps (non-blocking spotlight, teach-by-doing)

| # | Spotlight target (real selector) | Callout (one line) | Advances when | Juice |
|---|---|---|---|---|
| 1 | `.panel-recipe` (`#recipe-lemons/#recipe-sugar/#recipe-ice`, `#recipe-score`) | "Mix your recipe. The defaults are great — add ice on hot days." | `Events.RECIPE` **or** `Next` (defaults are already valid → pre-ticked, "endowed progress") | check-tick pop |
| 2 | `.panel-price` (`#price-input`, `#price-accept`) | "Set your price. Watch *Est. acceptance* — too high and fewer buy." | `Events.PRICE` **or** `Next` | price chip bumps |
| 3 | `.panel-restock` (`#restock-list`) | "You're out of stock! Buy lemons, sugar, ice & cups." | each ingredient `>0` via `Events.INVENTORY` (track all 4) | per-item tick + coin tick |
| 3a–d | `.restock-btn[data-bulk-key="lemon"\|"sugar"\|"ice"\|"cup"]` (pulse the **recommended tier** in turn) | (sub-cue) "Tap a tier to buy." | that ingredient's count crosses 0 | pulse moves to next |
| 4 | `#capacity-readout` | "Now you can serve ~N glasses. You're ready!" | auto (capacity > 0) | readout flashes green |
| 5 | `#btn-open` (`scrollIntoView` first — it's below the fold, `ui.css` `margin-top:auto`) | "Open the stand and watch the day roll!" | click / `Events.OPEN` | button squash-on-press |
| 6 | *(live day — no spotlight)* first sale | toast: "Your first sale! 🍋" | first `Events.CUSTOMER_SERVED`/`SALE` (then **unsubscribe**) | `VFX.coinPop` + `Sfx.sale` |
| 7 | *(end of Day 1)* report modal (existing `Events.DAY_END`) | banner: "You survived Day 1!" + set `lst.tutorialDone` | `NEXT DAY` | `Sfx.dayEnd` |

**The restock step is the heart of it** (player starts with 0 of everything). Two important specifics:
- **Anchor by attribute, re-query on repaint.** Buttons are JS-injected (`SidePanel.js:214-262`) and
  `buildRestockList` does `host.innerHTML=''` on every repaint — **never cache button refs**; re-resolve
  `#restock-list .restock-btn[data-bulk-key="lemon"]` after each `Events.INVENTORY`/`CASH`.
- **`buyBulk` keys are SINGULAR** (`'lemon'/'sugar'/'ice'/'cup'`) while `inv` is plural
  (`'lemons'/'sugar'/'ice'/'cups'`) — don't mix them (`GameState.js:241`).

### The economics the tutorial must teach correctly (grounded)
- `START_CASH = $20`; suburbs **rent = $0** (so Day 1 has no fixed cost; `balance.js:13`, `LOCATIONS[0]`).
- **$20 IS enough** — no balance change is strictly required. Cheapest openable kit (one of each smallest
  tier) = **$11.60** but is **lemon-capped to ~8 glasses** (12 lemons can't make a 2nd 7-lemon pitcher) → a
  *still-thin* day.
- **Recommended productive starter kit** the tour should steer toward = **lemon T1 (24 @ $7.20) + sugar T0
  (12 @ $4.80) + ice T1 (200 @ $3.00) + cup T0 (75 @ $1.00) = $16.00**, leaving $4. Yields ~**24 glasses**
  (~$24 at the $1.00 default price) — a genuinely alive first morning that more than doubles cash, and ice
  won't be the surprise limiter (ice is consumed at brew *and* serve, **20/pitcher**, plus melts hot days).
- **Recipe ice is temperature-dependent:** `idealIce = clamp(round(temp/7),1,8)` (`recipe.js:18`). Default
  ice 4 is ideal at ~25-28 °C. **Teach "match the forecast temperature," NOT "ice = 4."**
- Read live values, **not** HTML defaults: `index.html` ships `#price-input value="1.50"` but runtime resets
  it to `state.price = 1.0` and `max=8` (`SidePanel.js:30`, `configurePriceSlider`). Use `state.price`.

---

## 3. Reusable systems to build

All pure CSS + DOM + canvas + procedural Web Audio (no libs, no assets — `CONTRACT §0`).

1. **Spotlight overlay engine** — one `position:fixed` layer at **z 40** (above `#modal-layer` z20). Dim
   `rgba(27,42,74,0.55)` (match the modal scrim tint). Cut a rounded hole over the target's live
   `getBoundingClientRect()` (+~8px padding, ~8px radius, driver.js-style). **Two viable no-asset cut-outs:**
   (A) inline `<svg>` mask (white full-rect + black rounded rect = hole) — most robust, rounded corners;
   (B) four dim strips framing the target — trivial and leaves the target untouched/clickable.
   **Critical:** keep the **hole `pointer-events:none`** (target stays clickable for teach-by-doing) and the
   **dim `pointer-events:auto`** (blocks stray clicks elsewhere). Recompute on `scroll`/`resize` (rAF-
   throttled); `scrollIntoView` off-screen targets first. **Do NOT reuse the modal scrim** — it captures the
   whole viewport and would block the very control you're teaching (`Modals.js` `openCount`/`#modal-layer.open`).
2. **Callout component** — small DOM card anchored beside the target, one CSS-triangle arrow, auto-flips
   above/below to stay on-screen. Contents: "Step x of N", one-line copy, real focusable `Next`/`Skip`
   `<button>`s. `role="dialog"` + `aria-live="polite"`.
3. **Goal checklist tracker** — small widget (4-5 items: *Pick recipe · Set price · Stock up · Open · First
   sale*) that ticks live off the same bus events; green check + pop per item; "x of 5"; collapses after
   Day 1. (Zeigarnik + endowed-progress; 3-5 items is the documented sweet spot.)
4. **Welcome / finish cards** — reuse `makeModal`/`showModal`/`hideModal` + `.modal` infra so the scrim
   refcount stays correct.
5. **Pulse affordance** — a `.needs-attention` class: CSS `@keyframes` box-shadow/outline pulse, **finite
   iterations (2-3), not infinite** (looping forever = nagging anti-pattern). Lives on the single next
   required control; removed on interaction.
6. **Juice vocabulary** — CSS easing vars (snappy `ease-out-back` for buttons/ticks, gentle `ease-in-out`
   for pulses) + a squash/stretch `@keyframes` reused on coin pops, checklist ticks, and Open-on-press.
   Payoff reuses existing `VFX.coinPop` + `Sfx.sale`/`Sfx.dayEnd`/`Sfx.milestone`.
7. **Tutorial controller** (`Tutorial.js`) — the step machine: subscribes **read-only** to the bus, drives
   spotlight + callout + checklist, exposes a teardown handle + a `startTutorial()` for replay.

> **Hard rule:** the tutorial **must not emit gameplay events** for detection. Faking `PURCHASE`/`OPEN`
> fires real `sfx`/world/day side effects (`main.js:183-271`). Detection is read-only; the only writes are
> via the player's own clicks (or a genuine `state.buyBulk` for the optional "buy recommended kit" shortcut,
> which legitimately re-uses SidePanel's purchase path so `CASH/INVENTORY/PURCHASE` fire normally).

---

## 4. Core-game UX modernizations (ship alongside; fold in HANDOFF P0/P1)

These make the game self-evidently alive — so the tutorial can stay short — and modernize the feel without
losing the old-school charm.

- **Sticky Open footer** — `#btn-open` `position:sticky; bottom:0` so it's never below the fold (HANDOFF #1a).
- **Readiness empty-state + soft-gate** — when `paintCapacity` servable ≈ 0 (`SidePanel.js:309`), show
  *"Buy lemons, sugar, ice & cups, then Open!"* near Open and disable/soft-confirm Open. Doubles as
  onboarding for skippers and **prevents the dead 0-sale day** (HANDOFF #1b).
- **Fix the meter ovals** — `#hud-sat-bar/#hud-pop-bar` render as tall ovals (pill radius on a collapsing
  flex box); give explicit width + smaller radius (HANDOFF #2).
- **Fix HUD-behind-panel** — constrain `#hud` right edge to clear the 340px `#side-panel` (HANDOFF #3).
- **Fix bunched controls** — dead CSS: markup uses `.speed-buttons`/`.hud-controls` but CSS styles
  non-existent `.hud-speed`; add the real selectors with `gap` + `margin-left:auto` (HANDOFF #4).
- **Live price chip** — a `#price-value` next to the slider showing `money(state.price)` (HANDOFF #5).
- **Recipe-score double-label fix** — drop the duplicated label (HANDOFF #7).
- **Real `.btn-primary` / `.btn-ghost` styling** — currently unstyled no-ops (`ui.css` gap).
- **Micro-interactions** — chunky button press squash, smooth state transitions, using the existing palette.
- *(Optional, larger)* collapsible side-panel sections or Today/Upgrades tabs to de-clutter (HANDOFF #6).

---

## 5. Architecture & integration

**New files**
- `src/ui/Tutorial.js` — `initTutorial(state, bus, controller)` → `{ startTutorial(), dispose() }`. Step
  defs + state machine + bus listeners (read-only).
- `src/ui/Spotlight.js` — the overlay engine + callout component (the reusable cut-out/anchor logic).
- *(optional)* `src/ui/Checklist.js` — the goal tracker (or fold into Tutorial.js).
- `styles/tutorial.css` — spotlight/callout/checklist/pulse styles + reduced-motion guards (or append to
  `ui.css`).

**Touched files**
- `index.html` — add `#btn-help` in `.hud-controls` (next to `#btn-mute`/`#btn-shop`); add a
  `#tutorial-layer` host; link `tutorial.css`.
- `styles/ui.css` — the §4 fixes + real `.btn-primary`/`.btn-ghost` + `.needs-attention`.
- `src/ui/bindState.js` — call `initTutorial(...)` in `initUI`; **extend the return** from
  `{ showStartModal }` to `{ showStartModal, startTutorial }` (currently HUD/SidePanel returns are
  discarded — `bindState.js:43-48`).
- `src/main.js` — the gate (below), the flag I/O, `?reset=1`/`?tutorial=` hooks, wire `#btn-help`.
- `src/ui/SidePanel.js` — readiness empty-state + soft-gate; export a helper for the "buy recommended kit"
  shortcut (reuse the existing buy path); sticky-Open is CSS-only.
- `src/ui/HUD.js` — wire `#btn-help` → `startTutorial`.

**The first-run gate (the exact seam)** — `main.js:371` `else { startFresh(); }`:
```js
// read once at boot, guarded (mirror the SAVE_KEY pattern)
let tutorialDone = false;
try { tutorialDone = localStorage.getItem('lst.tutorialDone') === '1'; } catch (_) {}

const startFresh = () => {
  initWeather(state); applyWeatherDevHook(state);
  businessDay.init();                       // paints the first MORNING (DAY_START etc.)
  if (!tutorialDone && state.day === 1 && ui?.startTutorial) ui.startTutorial(); // ← gate here
};
```
- Trigger **after `businessDay.init()`** — it emits the `DAY_START`/`INVENTORY` that populate the panel; a
  spotlight on `#restock-list` before init points at empty UI.
- A brand-new player never sees the Continue/New Game modal (`isContinuable` is false for a fresh Day-1
  MORNING — `persistence.js`), so this `else` branch is the *only* first-run path. **Don't** gate on the
  modal branch.
- **Write the flag** (guarded `try/catch`, mirror `writeSave` `main.js:246`) when the tour **completes or is
  skipped** — `localStorage.setItem('lst.tutorialDone','1')`.
- **`?reset=1`** (`applyResetDevHook` `main.js:75-87`) should also `removeItem('lst.tutorialDone')` so a
  reset replays onboarding; add **`?tutorial=0`** to force-suppress (for the puppeteer tools, see §7) and
  **`?tutorial=1`** to force-replay.
- **Help/replay** — `#btn-help` → `ui.startTutorial()` (pull, not push). Decide whether **New Game** replays
  onboarding (recommend: no by default; the Help button covers replay).

**Lifecycle gotchas to honor**
- **No `PHASE` event is emitted** — phase is set directly. Use `OPEN`/`DAY_START`/`DAY_END` to detect
  transitions (`EventBus.js`, confirmed in BusinessDay).
- `DAY_START` fires **every** morning + at boot; gate first-run steps on `day===1`/the flag, not on
  `DAY_START` alone.
- High-frequency events: `CUSTOMER_SERVED`/`SALE`/`CASH` fire per glass — the "first sale" listener **must
  unsubscribe after the first hit** (`bus.on` returns an unsubscribe fn).
- Keep all tutorial boot wiring **defensive** — a throw inside `bootstrap()` paints the full-page error card
  (`main.js` `showError`) and kills the game.

**Responsive & a11y**
- At `≤720px` the side panel becomes a **bottom sheet** (`ui.css:919-939`) and the HUD reflows — **always**
  derive spotlight geometry from live `getBoundingClientRect`, recompute on `resize`/orientation change.
- `prefers-reduced-motion: reduce` zeroes **all** animation/transition durations globally with `!important`
  (`ui.css:942-947) — provide a **static** spotlight/callout fallback; **never** advance a step off an
  `animationend` event.
- Welcome/finish cards: `role="dialog"`, `aria-modal`, focus-in on open, `Esc` to skip, focus-return on
  close, Tab loop. Coach-mark callouts: focusable controls, never block keyboard access to the spotlit
  control, the tour never traps the user.

---

## 6. Phased delivery

| Phase | Scope | Effort | Risk |
|---|---|---|---|
| **P1 — Self-evident structural wins** | Sticky Open, readiness empty-state + soft-gate, meter/HUD/button CSS fixes, price chip, recipe-label fix, real `.btn-*` styles | **S–M** | low (no balance change) |
| **P2 — Tutorial core (headline)** | Spotlight engine + callout + welcome/finish card + checklist + the 7-step teach-by-doing flow + `lst.tutorialDone` gate + skip + a11y/reduced-motion + responsive | **M** | medium |
| **P3 — Juice + recall + nudges** | Payoff micro-interactions, `#btn-help` replay, optional "buy recommended kit" shortcut, just-in-time nudges over days 1-3 (first `STOCKOUT`/`DENIED`, Day-2 forecast tip) | **S–M** | low |
| **P4 — Optional charm/declutter** | Lemon mascot delivering callout copy (CSS/canvas, no assets); collapsible/tabbed side panel | **M** | low |

Ship **P1 first** — it removes the dead-state on its own and is HANDOFF's highest-impact/lowest-risk work.

---

## 7. Verification

- **`npm test`** must still pass. **No balance change → unaffected.** If a starter-kit/`START_CASH` change is
  chosen (see §8), re-tune the Day-1 (~$9.97) and price-optimum (~$25.90) assertions per HANDOFF #1c.
- **Puppeteer tools** (`npm run smoke`, `tools/playthrough.mjs`, `tools/save-continue.mjs`): a fresh browser
  profile has **no flag → the tutorial WILL show** and may block scripted clicks. **Add `?tutorial=0`** (or
  auto-detect+dismiss) to suppress it in these tools — this is a required integration step, not optional.
- **New manual checks:** tutorial shows on first run, not on subsequent runs; `Skip` sets the flag; `#btn-help`
  replays; works under `prefers-reduced-motion`; works at 1280×720 **and** the ≤720px bottom-sheet; no console
  errors across welcome → tour → first sale → report.
- **Must NOT regress:** save/continue, the economy math, the start-modal path, mute persistence.

---

## 8. Open questions (decisions needed before building)

1. **First-day economics.** $20 is enough as-is, but tight. Options:
   **(A)** No balance change — tour steers to the **$16 productive kit** (teach-by-doing). Zero test impact.
   **(B)** Grant a small **starter-kit inventory** so Day 1 is alive even if the tour is skipped — requires
   re-tuning `npm test`/`START_CASH`.
   **(C)** Keep zero-stock + add a one-click **"Stock the recommended kit"** shortcut inside the restock
   step (teaches the action once, guarantees an alive day, no balance change). *Recommended: C, with A as the
   manual path.*
2. **Mascot or no mascot?** Spotlight + checklist (research-favored) is the base. A small CSS/canvas **lemon
   mascot** delivering the callout copy adds charm but is extra scope (P4). *Recommended: ship without; add in
   P4 if loved.*
3. **Does "New Game" replay onboarding?** *Recommended: no — leave the flag; `#btn-help` covers replay.*

---

## 9. Quick reference — key anchors (verified file:line)
- First-run gate: `src/main.js:371` (`else { startFresh(); }`), `startFresh` at `:341`; reset hook `:75-87`;
  writeSave pattern `:246`.
- Open button (no stock gate): `src/ui/SidePanel.js:119-122`; capacity `paintCapacity`/`maxGlasses` `:309/:335`.
- Restock buttons (injected, re-query): `src/ui/SidePanel.js:214-262`; selectors
  `#restock-list .restock-btn[data-bulk-key=…][data-tier-index=…]`.
- Recipe/price hooks: `Events.RECIPE` (`:83`), `Events.PRICE` (`:96`).
- Modal infra to reuse: `src/ui/Modals.js:59-93` (`makeModal`/`showModal`/`hideModal`/`openCount`).
- UI entry/return: `src/ui/bindState.js:29-49` (extend return with `startTutorial`).
- Events: `src/sim/EventBus.js` — use `OPEN`/`DAY_START`/`DAY_END`/`INVENTORY`/`PRICE`/`RECIPE`/`CASH`/
  `CUSTOMER_SERVED`/`PURCHASE`/`DENIED`/`STOCKOUT`; **no `PHASE` event**.
- Economics: `src/sim/balance.js` — `START_CASH=20`, `GLASSES_PER_PITCHER=8`, `ICE_PER_GLASS=2`,
  `BULK_TIERS`, `UNIT_COST`; recipe ideals `recipe.js:18`.
- Layout fixes: `styles/ui.css` — meters `≈177-223`, HUD `≈126-296`, side panel `≈298-624`,
  reduced-motion `≈942-947`, breakpoints `≈889-939`.

## 10. Research basis (why these choices)
NN/g: forced upfront tutorials interrupt and are forgotten; "pull" contextual help beats "push" tours; make
the UI self-evident; easy dismissal is critical. FTUE best practice: reach first success fast (minutes), not
tour feature locations. Coach-marks: spotlight + short (<140 char) value-focused copy + pointer arrow.
Checklists: 3-5 items, visible progress (Zeigarnik/endowed progress). Cut-out: SVG mask is the most reliable
no-asset technique. Juice: brief, purposeful squash/stretch + easing; never infinite. A11y: focus
in/trap-with-Esc/return, ARIA dialog, `prefers-reduced-motion`. (Full source list captured in the design
workflow; key refs: nngroup.com/articles/onboarding-tutorials, driverjs.com, ishadeed.com cut-out article,
userpilot onboarding-checklist/gamification, a11y-collective modal-accessibility.)

---

*Generated from a grounded multi-agent reconnaissance pass (5 code readers + onboarding-UX research). The
design/judge/synthesis phases were synthesized in-thread after a session rate-limit interrupted the
workflow; the second nostalgia-research agent and the formal judge panel did not run, but the design space
(spotlight vs mascot vs checklist) is covered above with the spotlight+checklist+teach-by-doing synthesis.*
