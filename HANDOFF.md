# Handoff — UI/UX & First-Run Issues (Lemonade Stand Tycoon)

**Date:** 2026-06-13 · **For:** the next AI agent picking up polish work · **Author:** prior session (Claude)

This is a triage document. Each issue below has a **symptom**, a **confirmed root cause with `file:line`**,
a **suggested fix**, and a **priority/effort** estimate. Fix in priority order; the top two are what make
the game currently *feel broken* to a first-time player.

---

## 0. Read this first (orientation)

- **`CONTRACT.md` is the authoritative integration spec** (state shape, event registry, every module
  signature, art palette). Read it before changing any interface. Architecture is a strict split:
  `src/sim/*` (pure JS, no Three, headless-testable) → `EventBus` → `src/world/*` (3D, driven by `main.js`)
  + `src/ui/*` (DOM, self-subscribed). `src/main.js` is the only conductor. No build step — it runs from a
  static server.
- **Run:** `npm start` → http://localhost:8137/ . **Test:** `npm test` (pure-Node economy + a save
  round-trip), `npm run smoke` / `node tools/playthrough.mjs` (real Chrome + screenshots).
- **Recently merged (be aware, don't undo):** an iteration-2 feature pass added **localStorage
  save/continue** and **sound polish** (procedural SFX + a `#btn-mute` toggle). It's specified in
  `CONTRACT.md §12`. Files touched: `src/sim/persistence.js` (new), `src/audio/Sfx.js`,
  `src/audio/AudioControls.js` (new), `src/sim/EventBus.js` (+`PURCHASE`/`DENIED` events),
  `src/ui/{Modals,SidePanel,bindState}.js`, `index.html`, `styles/ui.css`, `src/main.js`. The line numbers
  in this doc are from the post-iteration-2 files and were stable as of writing, but **re-confirm them** —
  they may have drifted by a few lines.

---

## Priority summary

| # | Issue | Priority | Effort |
|---|-------|----------|--------|
| 1 | First run feels dead: $0 stock + Open button below the fold + no onboarding | **P0** | M |
| 2 | Satisfaction/Popularity meters render as tall ovals | **P0** | S |
| 3 | HUD top bar is hidden behind / overlaps the side panel | **P1** | S |
| 4 | HUD buttons (speed / Shop / mute) bunched with no spacing | **P1** | S |
| 5 | No dedicated "$ / glass" price value readout | **P2** | XS |
| 6 | Side panel is dense/cluttered | **P2** | M |

`XS`≈minutes, `S`≈<1h, `M`≈1–3h.

---

## 1. [P0] First run feels "dead" — empty inventory + hidden Open button + no guidance

**Symptom (reported):** "the time doesn't move, nobody is walking by … the day doesn't start because
there's not enough stuff to make the lemonade initially." Player wants a default starting inventory and/or
a tutorial.

**Root cause (three compounding things):**
1. **Zero starting stock.** `src/sim/GameState.js` constructor (≈L43–86) sets `inv = {lemons:0,sugar:0,ice:0,cups:0}`,
   empty `lemonBatches`/`sugarBatches`, `pitcher.glassesLeft = 0`, and `cash = START_CASH` (`= 20`, in
   `src/sim/balance.js`). A new player has $20 and **nothing to sell**, with no prompt explaining they must
   buy lemons **and** sugar **and** ice **and** cups before opening.
2. **Open is not gated by readiness.** `src/ui/SidePanel.js` (≈L119–122) only disables `#btn-open` when
   `phase !== 'MORNING'`. You *can* open with empty stock; the day then runs 09:00→18:00 with every customer
   rejected `OUT_OF_STOCK`, producing a 0-sale report that reads as "nothing happened."
3. **Open button is below the fold.** `#btn-open` sits at the bottom of a 6-section scrolling panel
   (`index.html` ≈L135–138; `styles/ui.css` `#btn-open { margin-top:auto }` ≈L617). On a short window the
   button requires scrolling the panel — easy to miss entirely, so the day is never started.

**Suggested fix (combine the cheap high-impact ones; add a tutorial if time allows):**
- **(a) Make Open always reachable** — pin the Open section as a sticky footer of `#side-panel`
  (`position: sticky; bottom: 0`) so `#btn-open` is never below the fold. *(S)*
- **(b) Readiness hint + soft gate** — when `capacity ≈ 0`, show a line near Open like *"Buy lemons, sugar,
  ice & cups, then Open!"* and either disable Open with a tooltip reason or let it open but show a one-time
  confirm. `paintCapacity()` in `SidePanel.js` (≈L309) already computes servable glasses — reuse it. *(S)*
- **(c) Starting "starter kit" inventory** — give a brand-new game a small default stock so the first day is
  immediately playable (e.g. ~enough for one good morning). Set it in `GameState` constructor (or a
  `startingInventory()` helper). **⚠ Balance/test impact:** this changes Day-1 economics; `npm test`
  asserts the spec's Day-1 result (~$9.97 profit) and the price-optimum sweep from the *current* zero-stock
  start. Re-tune and re-run `npm test`. To stay roughly net-neutral, you can pair a starter kit with a
  matching `START_CASH` adjustment. *(M, because of balance)*
- **(d) First-run tutorial / coach marks** — a dismissible, step-through overlay (Recipe → Price → Restock →
  Open) shown only on first run (gate on a localStorage flag, same pattern as the save system). Can reuse the
  modal infra in `src/ui/Modals.js`. Persist a `lst.tutorialDone` flag. *(M)*

**Recommendation:** ship **(a)+(b)** immediately (high impact, low risk, no balance change), then **(d)** a
lightweight tutorial. Use **(c)** only if you want a gentler economy ramp and will re-tune balance.

---

## 2. [P0] Satisfaction / Popularity meters render as tall ovals, filled weirdly

**Symptom (reported):** "the circles for satisfaction and popularity are ugly — a bit tall, not circle-ish,
filled in a weird way."

**Root cause:** a flexbox main-axis bug in `styles/ui.css`. The bar's parent `.hud-meter` is
`flex-direction: column` (≈L181–186), so for the bar child `#hud-sat-bar,#hud-pop-bar { flex: 0 1 130px; …
height:16px }` (≈L194–205) the **`flex-basis:130px` applies to the *height* (the column's main axis)** and
overrides `height:16px`. Result: each bar becomes ~90–110px wide × ~130px **tall** capsule; the fill
(`width:value%`, `height:100%`, left-anchored, pill radius) then looks like a half-filled vertical oval —
exactly the screenshot.

**Suggested fix:** make the bar's size explicit and independent of the column main axis:
```css
#hud-sat-bar,
#hud-pop-bar {
  display: block;
  flex: none;          /* was: flex: 0 1 130px;  (basis hijacked the height) */
  width: 130px;
  height: 16px;
  /* keep: border-radius, background var(--bar-track), box-shadow, overflow:hidden */
}
```
The fill rules (≈L207–223, `inset:0 auto 0 0; width:50%; height:100%`) are fine once the track is 16px tall.
Verify width is set by JS: `HUD.js` `setWidth()` writes `fill.style.width = pct%` (≈L42–44, L79–83) — correct.

---

## 3. [P1] HUD top bar overlaps / is hidden behind the side panel

**Symptom (reported):** "the top bar showing the time/satisfaction is being hidden behind the forecast/
recipe/price/restock screen."

**Root cause:** `#hud` spans the **full width** (`left:14px; right:14px`, `styles/ui.css` ≈L130–141) while
`#side-panel` (`top:84px; right:14px; width:340px`, ≈L301–314) is later in the DOM and in the same stacking
context, so **the panel paints on top of the HUD's right ~340px**. On short/narrow windows the HUD also
`flex-wrap`s (≈L136), pushing the meters/controls/ticker rightward into the region the panel covers. Issue
#2 makes this worse: oversized meters force more wrapping.

**Suggested fix (pick one):**
- Constrain the HUD so it never runs under the panel: `#hud { right: 368px; }` (340px panel + 14px gutter +
  margin). Add a matching rule in the `max-width:720px` breakpoint where the panel becomes a bottom sheet
  (there it can go full width again). *(S)*
- Or give `#hud` an explicit higher `z-index` than `#side-panel` **and** keep all HUD content left-aligned so
  it doesn't visually collide. *(S)* — the `right:368px` approach is cleaner.

---

## 4. [P1] HUD buttons (speed / Shop / mute) are bunched together

**Symptom (reported):** "the buttons for 1×, 2×, 4×, Shop, and volume are all bunched together."

**Root cause:** a **stale class name**. `styles/ui.css` styles `.hud-speed` (`display:inline-flex; gap:6px;
margin-left:auto`, ≈L235–239), but `index.html` (≈L58–66) actually uses `<div class="hud-group hud-controls">`
wrapping `<div class="speed-buttons">`, `#btn-shop`, and `#btn-mute`. **Neither `.hud-controls` nor
`.speed-buttons` is styled**, so there's no gap and no right-alignment — everything collapses together.

**Suggested fix:** add the missing container rules (or rename the markup to `.hud-speed`):
```css
.hud-controls { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.speed-buttons { display: inline-flex; gap: 6px; }
```
`margin-left:auto` pushes the control cluster to the right end of the HUD row. Confirm `#btn-shop` /
`#btn-mute` already get the chunky button styling from `#ui-root button` / `.btn-mute` (they do).

---

## 5. [P2] No dedicated "$ / glass" price value readout

**Symptom (reported):** "the $/glass doesn't show any numbers on that price (I do see stuff on Est.
acceptance)."

**Root cause / clarification:** the price *is* shown — just buried. `SidePanel.js` `paintPriceAccept()`
(≈L273–278) renders *"$0.35/glass — ~82% will buy"* into `#price-accept`. There's no standalone value chip
next to the slider, so the current price isn't obvious at a glance.

**Suggested fix:** add a small live value chip beside the price slider (e.g. a `#price-value` span set to
`money(state.price)` on input), or split the readout into "Price: $0.35" + "≈82% will buy". *(XS)*

---

## 6. [P2] Side panel is dense / cluttered

**Symptom (reported):** "the UI is actually kind of cluttered … really cluttered together."

**Root cause:** all six control sections (Forecast, Recipe, Price, Restock, Marketing & Staff, Open) are
always visible and stacked in a single 340px column (`index.html` ≈L72–139). On a short window it's a tall
scroll with everything competing.

**Suggested fix (design, lower priority):** options — collapsible sections; a two-column layout on wider
screens; or splitting setup vs. shopping into tabs ("Today" / "Upgrades"). Keep Open pinned (see #1a).
Tighten section padding/`gap` on `@media (max-height: 800px)` (already partly present ≈L900). *(M)*

---

## 7. Small nits observed in the screenshots

- **Recipe-score readout double-labels.** `index.html` has a static `Recipe score` label next to
  `#recipe-score`, but `SidePanel.js paintRecipeScore()` (≈L267) sets `#recipe-score` to
  `"Recipe quality: 95%"`, so it reads *"Recipe score Recipe quality: 95%"*. Fix: set `#recipe-score` to just
  the percent (drop the leading "Recipe quality:"), or remove the static label. *(XS)*

## Iteration-2 (save/continue + sound) — status & loose ends

**Status: merged and verified.** `npm test` passes (economy unchanged — Day-1 + $25.90 optimum + 10-day
stable — plus a 30-field save round-trip); a real-Chrome `tools/save-continue.mjs` passed with **0 console
errors** (Continue resumes the correct day & cash; New Game wipes the save; `?reset=1` clears it). Mute
persists across reloads. All per `CONTRACT.md §12`. Adversarial review found no high/medium issues.

Known **low-severity** loose ends (none block play; left for a future pass):
- **Dead start-modal CSS.** `styles/ui.css` has bespoke `.start-modal` / `.start-continue` / `.start-newgame`
  / `.start-note` rules, but `Modals.js showStartModal()` builds the card with the *generic*
  `.modal` / `.modal-actions` / `btn-primary` / `btn-ghost` classes, so those rules never apply. The modal
  still renders on-theme via `.modal` and works (scrim arms and clears correctly). Fix: apply the `.start-*`
  classes in `showStartModal`, or delete the unused CSS. *(XS)*
- **Corrupt-save hardening (defensive only; unreachable in normal play).** `persistence.js applySave()`
  doesn't validate that `weather.temp` is finite or that `forecastTrue` has 2 entries; a hand-edited save
  could yield a NaN recipe score or an undefined weather after `startNewDay()`. Add those guards (return
  false). *(XS)*
- `thunder()` isn't throttled (storms double-flash ~0.1s apart → briefly overlapping rumbles — acoustically
  fine), and one `AudioControls.js` comment misattributes the audio-unlock path (behavior is correct;
  `main.js`'s `pointerdown → sfx.resume()` listener does the unlock). *(trivial)*

## Verification checklist for the next agent

After fixes, confirm:
- [ ] Meters are short horizontal pill bars that fill left→right with the 0–100 value (issue #2).
- [ ] HUD content (cash/day/clock/weather + meters + speed/Shop/mute) is fully visible and not under the
      panel at 1280×720 **and** ~960×450 (issue #3, #4).
- [ ] A brand-new player can tell what to do and can reach **Open Stand** without hunting; opening with no
      stock is prevented or clearly explained (issue #1).
- [ ] If starting inventory was added: `npm test` passes (re-tuned Day-1/optimum) (issue #1c).
- [ ] No console errors; `npm run smoke` and `node tools/playthrough.mjs` still pass.
- [ ] Save/continue + mute (iteration-2) still work — don't regress them.

## Quick reference — key files
- `src/sim/GameState.js` — starting inventory/cash, state shape.
- `src/sim/balance.js` — `START_CASH`, all economic constants/tables.
- `src/ui/SidePanel.js` — recipe/price/restock/ad/staff controls, capacity readout, Open button.
- `src/ui/HUD.js` — top bar paint + speed buttons + meter fills.
- `index.html` — DOM skeleton + all element ids.
- `styles/ui.css` — all layout/theme (meters ≈L177–223, HUD ≈L126–296, side panel ≈L298–624).
- `CONTRACT.md` — authoritative spec (read §8 UI, §9 art, §12 save/sound).
