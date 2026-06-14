// InfoTips.js — a tiny, reusable "?" help affordance. createInfoTip({title,body})
// returns a small circular "?" button; hovering (or tapping) it reveals a styled
// popover that explains a single game option (e.g. a marketing tier or a staff
// hire). SidePanel.js imports this to annotate its controls.
//
// Design notes: there is exactly ONE popover element shared by every tip (a
// module-level singleton appended to <body>), so only one explanation is ever
// on screen at a time and we never leak a node per button. The popover is pure
// DOM, positioned with position:fixed from the button's bounding rect, and
// driven by a couple of module-level document listeners (Escape + outside
// pointerdown). No Three.js, no game logic, no external deps.

// ---- shared popover singleton -------------------------------------------
// Lazily built on first use so importing this module costs nothing until a tip
// is actually created. `popOwner` is the button that currently owns the popover
// (null when hidden); `pinned` means a click locked it open so pointerleave
// won't dismiss it. `listenersBound` guards the one-time document wiring.
let popEl = null;            // the shared .info-pop element (or null pre-init)
let popTitle = null;         // its .info-pop-title child
let popBody = null;          // its .info-pop-body child
let popOwner = null;         // the button whose content is shown (null = hidden)
let pinned = false;          // true once a click pins the popover open
let listenersBound = false;  // document keydown/pointerdown bound exactly once

// Build the singleton popover + its title/body slots and append to <body>.
// Called from ensurePopover(); never directly.
function buildPopover() {
  popEl = document.createElement('div');
  popEl.className = 'info-pop';
  popEl.setAttribute('role', 'tooltip');
  popEl.hidden = true;

  popTitle = document.createElement('div');
  popTitle.className = 'info-pop-title';

  popBody = document.createElement('div');
  popBody.className = 'info-pop-body';

  popEl.appendChild(popTitle);
  popEl.appendChild(popBody);
  document.body.appendChild(popEl);

  bindDocumentListeners();
}

// Make sure the singleton exists (idempotent). Returns the popover element.
function ensurePopover() {
  if (!popEl) buildPopover();
  return popEl;
}

// One-time document wiring: Escape closes the popover, and a pointerdown that
// lands outside both the popover and its owning button dismisses it. Both are
// bound once for the lifetime of the module (cheap; harmless when no tip open).
function bindDocumentListeners() {
  if (listenersBound) return;
  listenersBound = true;

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && popOwner) closeTip();
  });

  // pointerdown (not click) so the popover closes the instant the player presses
  // elsewhere, matching the modal scrim feel. Ignore presses on the popover
  // itself or the active button (the button has its own click toggle).
  document.addEventListener('pointerdown', (e) => {
    if (!popOwner) return;
    const t = e.target;
    if (popEl && popEl.contains(t)) return;
    if (popOwner.contains(t)) return;
    closeTip();
  });
}

// ---- open / close --------------------------------------------------------
// Fill the shared popover with this button's {title, body}, show it, position
// it next to the button, and mark the button expanded. Opening a tip while a
// different one is open simply re-points the singleton at the new owner.
function openTip(btn, title, body) {
  ensurePopover();

  // Reset the previous owner's aria state if we're switching tips.
  if (popOwner && popOwner !== btn) popOwner.setAttribute('aria-expanded', 'false');

  popOwner = btn;
  btn.setAttribute('aria-expanded', 'true');

  // Title: plain text header.
  popTitle.textContent = title;

  // Body: split on newlines into separate paragraphs. textContent (never
  // innerHTML) so any HTML-ish characters in the copy render as literal text.
  popBody.replaceChildren();
  const lines = String(body == null ? '' : body).split('\n');
  for (const line of lines) {
    const p = document.createElement('p');
    p.textContent = line;
    popBody.appendChild(p);
  }

  popEl.hidden = false;
  positionPopover(btn);
}

// Hide the popover, clear ownership/pin, and reset the owner's aria-expanded.
function closeTip() {
  if (popOwner) popOwner.setAttribute('aria-expanded', 'false');
  popOwner = null;
  pinned = false;
  if (popEl) popEl.hidden = true;
}

// ---- positioning ---------------------------------------------------------
// Place the popover with position:fixed, preferring the LEFT of the button
// (this lives in the right-hand side panel) and vertically aligned near it. If
// the preferred spot would overflow the viewport, clamp the popover to stay
// fully on-screen with a small margin. Recomputed on every open.
function positionPopover(btn) {
  const GAP = 8;       // space between the button and the popover
  const MARGIN = 6;    // min distance kept from any viewport edge
  const rect = btn.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Measure the popover now that it's visible (hidden = false above).
  const pw = popEl.offsetWidth;
  const ph = popEl.offsetHeight;

  // Preferred: just left of the button. If that pushes off the left edge, flip
  // to the right of the button instead.
  let left = rect.left - GAP - pw;
  if (left < MARGIN) {
    const rightPlacement = rect.right + GAP;
    // Use the right side only if it actually fits; otherwise keep the clamped
    // left value so we never spill past the right edge either.
    if (rightPlacement + pw <= vw - MARGIN) left = rightPlacement;
  }

  // Vertically centre on the button, then clamp into the viewport.
  let top = rect.top + rect.height / 2 - ph / 2;

  // Clamp both axes so the popover is always fully visible (margin from edges).
  left = clamp(left, MARGIN, Math.max(MARGIN, vw - pw - MARGIN));
  top = clamp(top, MARGIN, Math.max(MARGIN, vh - ph - MARGIN));

  popEl.style.left = `${Math.round(left)}px`;
  popEl.style.top = `${Math.round(top)}px`;
}

// Clamp helper: keep x within [lo, hi].
function clamp(x, lo, hi) {
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}

// ---- public API ----------------------------------------------------------
/**
 * createInfoTip({ title, body }) — build a "?" help button for one option.
 *
 * @param {object} opts
 * @param {string} opts.title  short bold header shown in the popover.
 * @param {string} opts.body   explanatory copy; split on "\n" into paragraphs.
 * @returns {HTMLButtonElement} the "?" trigger button (caller inserts it into DOM).
 */
export function createInfoTip({ title, body }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'info-tip-btn';
  btn.textContent = '?';
  btn.setAttribute('aria-label', `More info: ${title}`);
  btn.setAttribute('aria-expanded', 'false');

  // Hover model (desktop): pointerenter opens, pointerleave closes — but only
  // when not pinned by a click, so a deliberate click keeps it open.
  btn.addEventListener('pointerenter', () => {
    if (!pinned) openTip(btn, title, body);
  });
  btn.addEventListener('pointerleave', () => {
    if (!pinned && popOwner === btn) closeTip();
  });

  // Click model (touch + click): toggle a pinned open state so the popover
  // stays put. Clicking again (or on an already-open pinned tip) closes it.
  btn.addEventListener('click', () => {
    if (pinned && popOwner === btn) {
      closeTip();
    } else {
      openTip(btn, title, body);
      pinned = true;
    }
  });

  return btn;
}
