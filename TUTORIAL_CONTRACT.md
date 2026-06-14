# Tutorial & Onboarding — Implementation Contract (AUTHORITATIVE for this build)

Pin for the agents implementing the FTUE. Conform to these **exact** names, ids, classes, signatures, and
copy so independently-written files integrate without changes. Read `ONBOARDING_PLAN.md` (design),
`CONTRACT.md` (game spec), and the real source files before editing. No build step, no external assets, ES
modules, named exports only. Decisions locked: **guide-only economy (NO balance change)** + **strict
interaction lockout** during the tour; **lemon mascot** is the coaching voice.

---

## 0. Hard rules (every file)
- **Lockout = the spotlight cut-out.** During a step, ONLY the spotlit target is clickable; everything else
  is blocked by the dim layer (`pointer-events:auto` on dim, `pointer-events:none` on the hole). This is how
  the player is prevented from soft-locking (opening empty, overspending). `Skip` is always available.
- **No balance change.** Do NOT touch `src/sim/balance.js` or `GameState` start values. `npm test` economy
  assertions must stay green.
- **Tutorial NEVER emits gameplay events** for detection (faking `PURCHASE`/`OPEN`/etc. fires real
  world/audio/day side effects). Detection is **read-only** on the bus + DOM. The only writes are the
  player's own clicks on the spotlit control.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` zeroes all animation globally with
  `!important` already (`ui.css`). Never advance a step off an `animationend`; provide static fallbacks.
- **A11y:** centered cards use `role="dialog"` `aria-modal="true"`, focus-in, `Esc`→Skip, focus-return.
  Coach-mark callouts never block keyboard access to the spotlit control; the tour never traps the user.
- **Defensive:** wrap `localStorage` and boot wiring in `try/catch`; a throw in `bootstrap()` kills the game
  (`main.js showError`). All bus `on()` calls return an unsubscribe fn — capture and tear down on
  done/skip/dispose. Unsubscribe the **first-sale** listener after the first hit (high-frequency event).
- **Phase:** all setup steps run during `MORNING` (controls disabled otherwise — `SidePanel.setEnabled`).
  There is **NO `PHASE` event**; detect lifecycle via `OPEN` / `DAY_START` / `DAY_END`.

## 1. Shared constants
- localStorage flag key: **`'lst.tutorialDone'`** (value `'1'`). `Tutorial.js` WRITES it (guarded) on
  complete OR skip. `main.js` READS it at boot + clears it on `?reset=1`.
- URL hooks (in `main.js`): `?tutorial=0` force-suppress (for puppeteer tools), `?tutorial=1` force-replay
  (clear flag). `?reset=1` also clears the flag.
- **Recommended starter kit** the tour rails to (verified vs `BULK_TIERS`, total **$16.00** of $20):
  lemon **tier 1** (24@$7.20), sugar **tier 0** (12@$4.80), ice **tier 1** (200@$3.00), cup **tier 0**
  (75@$1.00). Selectors: `#restock-list .restock-btn[data-bulk-key="lemon"][data-tier-index="1"]`, etc.
  (keys are SINGULAR; `inv` is PLURAL: lemons/sugar/ice/cups).

## 2. New DOM (added to `index.html`)
- In `<head>`, after the `ui.css` link: `<link rel="stylesheet" href="./styles/tutorial.css">`
- In `.hud-controls`, after `#btn-mute`:
  `<button id="btn-help" class="btn btn-help" type="button" title="How to play" aria-label="How to play">?</button>`
- In `.panel-price`, beside the price label/readout: `<span id="price-value" class="price-value"></span>`
- In `.panel-open`, just above `#btn-open`: `<p id="open-hint" class="open-hint" hidden></p>`
- As the LAST child of `#ui-root` (sibling of `#modal-layer`):
  `<div id="tutorial-layer" class="tutorial-layer" aria-hidden="true"></div>`
  (z-index 40 in CSS — above `#modal-layer` z20; `pointer-events` managed by JS, none when idle.)

## 3. `src/ui/LemonMascot.js` (NEW — disjoint)
A friendly lemon character from pure CSS (DOM nodes; tutorial.css styles it). Old-school-warm but modern.
```
export function createMascot({ size = 'sm' } = {})
  -> { el, setExpression(name), destroy() }
```
- `el`: a `<div class="lemon-mascot lemon-mascot--{size}">` containing the lemon body, two eyes, a mouth, a
  little leaf, and (sm) an optional arm for pointing. `size`: `'sm'` (avatar in a callout) or `'lg'`
  (welcome/finish card hero).
- `setExpression(name)`: toggles a modifier class `is-{name}`. Support: `'idle'`, `'happy'`, `'point'`,
  `'cheer'`, `'wave'`. (CSS provides blink/bob idle animation + per-expression looks, all reduced-motion
  guarded.) Unknown name → `'idle'`.
- `destroy()`: remove `el`, clear any timers. Never throws.
- No imports from sim; no bus; no state. Pure presentational factory.

## 4. `src/ui/Spotlight.js` (NEW — disjoint)
The overlay + cut-out + callout engine. Mounts into `#tutorial-layer`. Uses `createMascot` for the avatar.
```
import { createMascot } from './LemonMascot.js';
export function createSpotlight() -> controller
```
`controller` methods:
- `show(opts)` — render one step. `opts`:
  - `target`: CSS selector string | Element | **null**. null ⇒ centered card, FULL dim, NO hole (welcome/
    finish/intro). Non-null ⇒ anchored coach-mark with a cut-out hole around the element’s live
    `getBoundingClientRect()` (≈8px padding, ≈10px radius). If a string selector resolves to nothing, treat
    as null (centered) and `console.warn`.
  - `title` (string, optional), `body` (string, REQUIRED, one line <140 chars), `stepLabel` (e.g.
    `"Step 3 of 5"`, optional), `mascotExpression` (default `'point'` for anchored, `'wave'` for centered).
  - `actions`: array of `{ label, kind: 'primary'|'ghost', onClick }` (e.g. welcome card’s two buttons, or a
    `Next` fallback). Always ALSO render a small **Skip tour** affordance unless `opts.hideSkip` is true.
  - `onSkip` (fn) — invoked by the Skip affordance and by `Esc`.
- `update()` — recompute hole + callout position from live rects. Call on `scroll`/`resize` (rAF-throttled,
  engine wires these internally while a step is shown) and after `scrollIntoView`.
- `hide()` — clear the current step’s callout + hole (keep layer mounted).
- `destroy()` — remove everything, detach all listeners, restore focus/`pointer-events`. Never throws.
Behavior:
- Cut-out via inline `<svg>` mask (white full-rect + black rounded rect hole) OR four dim strips — either is
  fine; the hole region must pass clicks to the live control (`pointer-events:none` over the hole; dim
  `pointer-events:auto`). For `target=null`, full dim catches all clicks (card buttons excepted).
- If the target is off-screen (e.g. `#btn-open` below the fold) call `target.scrollIntoView({block:'center'})`
  then `update()`.
- Callout: a `.tut-callout` card anchored beside the hole with a CSS-triangle `.tut-arrow` (auto-flip
  above/below/left/right to stay on-screen), containing the `sm` mascot avatar + title/body + stepLabel +
  actions + Skip. `role="dialog"`, focus the first action on show.
- All transitions must degrade to instant under reduced motion. Do not rely on transition/animation end.

## 5. `src/ui/Tutorial.js` (NEW — depends on Spotlight + LemonMascot via the interfaces above)
```
import { createSpotlight } from './Spotlight.js';
import { Events } from '../sim/EventBus.js';
import { recipeScore } from '../sim/recipe.js'; // only if needed; prefer reading state
export function initTutorial(state, bus, controller) -> { startTutorial, dispose }
```
- `startTutorial()`: idempotent (no-op if already running). Runs: **welcome card** → **coach-mark steps**
  (guide-only, strict rails) → on finish or skip: write `localStorage.setItem('lst.tutorialDone','1')`
  (guarded), tear down all listeners + spotlight, render the **finish card** (on natural completion only).
- Subscribes read-only to the bus to AUTO-ADVANCE; also each anchored step renders only its single allowed
  control (lockout). Step machine:
  1. **Welcome** (centered): mascot `wave`, title "Welcome to Lemonade Stand Tycoon!", body
     "Make lemonade, sell it, get rich — want a quick hand?", actions
     `[{label:'Show me the ropes', kind:'primary', → step 2}, {label:"I've got this", kind:'ghost', → skip}]`.
  2. **Recipe** → target `.panel-recipe`. body "Mix your recipe — the defaults are great; add ice on hot
     days." Advance on `Events.RECIPE` OR a `Next` action (defaults already valid).
  3. **Price** → target `.panel-price`. body "Set your price. Watch *Est. acceptance* — too high and fewer
     buy." Advance on `Events.PRICE` OR `Next`.
  4. **Stock up** → 4 sub-steps, each targeting ONLY the recommended tier button (lockout prevents
     overspend): lemon[1] body "You're out of lemons — grab a pack!"; sugar[0] "Now sugar."; ice[1]
     "Plenty of ice."; cup[0] "And cups to serve in." Advance each when that ingredient’s
     `state.inv[plural] > 0` (listen `Events.INVENTORY`). Re-resolve the button each sub-step (restock list
     is rebuilt via `innerHTML=''`).
  5. **Ready** → target `#capacity-readout`. body "You can serve ~N glasses now. You're ready!" (read live
     servable count or the readout). Advance via `Next`.
  6. **Open** → target `#btn-open` (engine scrolls it into view). body "Open the stand and watch the day
     roll!" Advance on `Events.OPEN`. (Until here, Open was never reachable → no empty-open dead day.)
  7. **First sale** (no spotlight; small `.tut-toast` in `#tutorial-layer`): on first
     `Events.CUSTOMER_SERVED` (then unsubscribe) show toast "Your first sale! 🍋" mascot `cheer`. The
     existing `VFX.coinPop`/`Sfx.sale` already fire via main — do not duplicate.
  8. **Finish** (centered, on `Events.DAY_END` of day 1): mascot `cheer`, title "You survived Day 1!", body
     "Restock each morning and grow your empire. Tap ❔ anytime for help.", action `[{label:'Let’s go!',
     primary, → done}]`. Write the flag (already written) + dispose.
- **Checklist widget** (`.tut-checklist` in `#tutorial-layer`, visible above the dim during the tour): items
  Recipe · Price · Stock up (4) · Open · First sale; tick live from the same events with a small pop;
  "x of 5"; remove on finish/skip.
- `dispose()`: unsubscribe everything, `spotlight.destroy()`, remove checklist/toast. Never throws.
- **Do NOT** import or mutate `Modals.js`. The welcome/finish cards are centered Spotlight steps
  (`target:null`) — Spotlight owns its own dim in `#tutorial-layer`; no `#modal-layer` refcount involvement.

## 6. `styles/tutorial.css` (NEW — disjoint)
All tutorial visuals, matching the warm theme (reuse tokens: `--accent #FFD23F`, `--panel #FFF7E6`,
`--text #5A3E1B`, `--action #6BBF59`, `--radius 14px`; scrim tint `rgba(27,42,74,.55)`):
- `#tutorial-layer` (`position:fixed; inset:0; z-index:40; pointer-events:none;`), `.tut-dim`/svg mask,
  `.tut-callout` + `.tut-arrow` (CSS triangle), `.tut-checklist` + `.tut-check`(+`.is-done`),
  `.tut-toast`, `.tut-card` (centered welcome/finish), `.tut-actions`, `.tut-skip`, `.tut-steplabel`.
- `.lemon-mascot` (+`--sm`/`--lg`) full look: round lemon body, eyes (blink keyframe), mouth, leaf, arm;
  expression modifiers `is-idle/happy/point/cheer/wave`; gentle bob keyframe.
- A `.needs-attention` pulse `@keyframes` (FINITE 2–3 iterations, box-shadow/outline; not infinite).
- Squash/stretch `@keyframes` for ticks/toasts; easing vars (snappy ease-out-back, gentle ease-in-out).
- A `@media (prefers-reduced-motion: reduce)` block disabling mascot/pulse/tick animations (belt-and-braces
  on top of the global guard).
- Do NOT restyle `#side-panel`/`#hud` here (that’s `ui.css`’s job, see §8).

## 7. `src/ui/bindState.js` (TOUCHED — owns its own file)
- `import { initTutorial } from './Tutorial.js';`
- In `initUI`, after `initModals`: `const tutorial = initTutorial(state, bus, controller);`
- Wire help: `document.getElementById('btn-help')?.addEventListener('click', () => tutorial.startTutorial());`
- **Return** `{ showStartModal: modals.showStartModal, startTutorial: tutorial.startTutorial }` (was just
  `{ showStartModal }`). Keep HUD/SidePanel calls unchanged.

## 8. `src/main.js` + `styles/ui.css` + `index.html` + `src/ui/SidePanel.js` (TOUCHED — disjoint owners)
- **`main.js`** (owner A, with bindState? NO — bindState is its own file; main is grouped with the gate):
  - Read flag at boot (guarded): `let tutorialDone=false; try{tutorialDone=localStorage.getItem('lst.tutorialDone')==='1'}catch(_){}`.
  - Honor URL hooks alongside `applyResetDevHook`: `?reset=1`→ also `localStorage.removeItem('lst.tutorialDone')`;
    `?tutorial=0`→ `tutorialDone=true`; `?tutorial=1`→ clear flag + `tutorialDone=false`.
  - In `startFresh()` (main.js:341), AFTER `businessDay.init()`:
    `if (!tutorialDone && state.day === 1 && ui && typeof ui.startTutorial === 'function') ui.startTutorial();`
    (`ui` is in scope; defined at the `initUI` call.) New Game does NOT replay (flag persists) — intended.
- **`index.html`** + **`styles/ui.css`** (owner B — these two ship together): add the §2 DOM, plus the
  ONBOARDING_PLAN §4 / HANDOFF P0–P1 **modernizations** in `ui.css`:
  meter oval fix (#2), HUD-behind-panel fix (#3), bunched `.hud-controls`/`.speed-buttons` fix (#4), sticky
  `#btn-open` footer (#1a), real `.btn-primary`/`.btn-ghost` rules, `.btn-help` style, `.price-value` chip
  style, `.open-hint` style, recipe-score label de-dupe if done in markup. Keep the warm chunky look.
- **`src/ui/SidePanel.js`** (owner C): (a) **readiness soft-gate** — Open is enabled only when
  `phase==='MORNING' && servable>0`; when servable≈0 set `#open-hint` text "Buy lemons, sugar, ice & cups,
  then Open!" and unhide it, else hide it (do this in/after `paintCapacity` + `refreshAll` + on `INVENTORY`).
  (b) **price chip** — set `#price-value` to `money(state.price)` on price input and in `refreshAll`.
  (c) **recipe-score de-dupe** — `#recipe-score` shows just the percentage (drop the leading "Recipe quality:")
  so it doesn’t read "Recipe score Recipe quality: 95%". Do NOT change economy/wiring otherwise.

## 9. Definition of done
- New files import only from import-map + relative paths; named exports; no console errors on load.
- Fresh run shows welcome → tour; `Skip`/finish set `lst.tutorialDone`; reload does NOT re-show; `#btn-help`
  replays; `?tutorial=0` suppresses; `?reset=1` replays. Works at 1280×720 AND ≤720px bottom-sheet; works
  under reduced motion; keyboard never trapped.
- During the tour, only the spotlit control is clickable; Open is unreachable until stock is bought.
- `npm test` still passes (economy + save round-trip unchanged). Save/continue/mute not regressed.
