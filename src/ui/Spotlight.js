// Spotlight.js — the overlay + cut-out + callout engine (TUTORIAL_CONTRACT §4).
//
// This is the *presentational* core of the first-run tour: it dims the screen,
// punches a clickable hole over a single live control, and floats a coach-mark
// callout (with the lemon mascot avatar) beside it.
//
// INTERACTION LOCKOUT (scrim-strip approach):
//   - #tutorial-layer is ALWAYS `pointer-events:none` (pass-through host).
//   - Anchored step: FOUR scrim strips (top/bottom/left/right) frame the padded
//     target rect, each `pointer-events:auto` to block stray clicks. The target
//     rect region is left UNCOVERED — no element there — so clicks fall straight
//     through to the live control. A `pointer-events:none` ring element gives the
//     rounded-corner highlight look.
//   - Centered card (target null): one full-screen scrim div `pointer-events:auto`
//     covers everything; the callout is `pointer-events:auto` (set in CSS) so its
//     buttons work.
//   - The callout is ALWAYS `pointer-events:auto` (CSS sets this).
//
// Hard rules honored here (TUTORIAL_CONTRACT §0):
//   - Never touches the game bus or state.
//   - Degrades to instant under `prefers-reduced-motion`.
//   - Centered cards use role="dialog"/aria-modal, focus the first action on show,
//     Esc → onSkip, restore focus on destroy.
//   - Keyboard is never trapped away from the spotlit control.
//
// No external assets, no build step, ES module, named export only.

import { createMascot } from './LemonMascot.js';

// Geometry of the cut-out hole around the target's live bounding rect.
const HOLE_PAD = 8;   // px of breathing room around the spotlit control
const HOLE_RADIUS = 10; // px corner radius of the ring element
// Gap between the hole edge and the callout card when anchored.
const CALLOUT_GAP = 14;
// Keep the callout this far from the viewport edges when clamping.
const VIEWPORT_MARGIN = 12;
// Size of the CSS-triangle arrow (must match tutorial.css .tut-arrow border).
const ARROW = 10;

// Detect reduced-motion once per show() so we can branch to instant behavior.
function prefersReducedMotion() {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch (_) {
    return false;
  }
}

// Resolve an `opts.target` (selector string | Element | null) to an Element or
// null. A string that resolves to nothing is treated as null (centered card)
// with a console.warn, per the contract.
function resolveTarget(target) {
  if (target == null) return null;
  if (typeof target === 'string') {
    let el = null;
    try {
      el = document.querySelector(target);
    } catch (_) {
      el = null;
    }
    if (!el) {
      try {
        console.warn(`[Spotlight] target selector matched nothing: ${target}`);
      } catch (_) {}
    }
    return el;
  }
  return target && target.nodeType === 1 ? target : null;
}

// True when the element is at least partially outside the viewport.
function isOffScreen(rect) {
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const vw = window.innerWidth || document.documentElement.clientWidth;
  return rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw;
}

export function createSpotlight() {
  // ----------------------------------------------------------------- mounting
  const layer = document.getElementById('tutorial-layer');
  if (!layer) {
    try {
      console.warn('[Spotlight] #tutorial-layer not found; spotlight disabled.');
    } catch (_) {}
    const noop = () => {};
    return { show: noop, update: noop, hide: noop, destroy: noop };
  }

  // #tutorial-layer is ALWAYS pointer-events:none. All blocking comes from
  // child scrim elements that individually set pointer-events:auto.
  // (We do NOT set layer.style.pointerEvents = 'auto' anywhere.)

  // ---- four scrim strips (top/bottom/left/right) for anchored steps --------
  // Each strip is absolutely positioned to frame the hole, pointer-events:auto.
  // The hole region itself has NO element over it, so clicks fall through.
  function makeStrip() {
    const el = document.createElement('div');
    el.className = 'tut-strip';
    return el;
  }
  const strips = [makeStrip(), makeStrip(), makeStrip(), makeStrip()];
  // [0]=top [1]=bottom [2]=left [3]=right

  // A pointer-events:none ring over the hole for the rounded-corner highlight.
  const ring = document.createElement('div');
  ring.className = 'tut-hole';
  ring.setAttribute('aria-hidden', 'true');

  // Full-screen scrim for centered cards (target:null). pointer-events:auto.
  const fullScrim = document.createElement('div');
  fullScrim.className = 'tut-dim tut-dim--full';
  fullScrim.setAttribute('aria-hidden', 'true');

  // ---- callout card (shared for anchored and centered) ---------------------
  const callout = document.createElement('div');
  callout.className = 'tut-callout';
  callout.setAttribute('role', 'dialog');
  callout.setAttribute('aria-modal', 'true');

  const arrow = document.createElement('div');
  arrow.className = 'tut-arrow';

  let mascot = null;
  try {
    mascot = createMascot({ size: 'sm' });
  } catch (_) {
    mascot = null;
  }
  const avatarSlot = document.createElement('div');
  avatarSlot.className = 'tut-callout-avatar';
  if (mascot && mascot.el) avatarSlot.appendChild(mascot.el);

  const stepLabelEl = document.createElement('p');
  stepLabelEl.className = 'tut-steplabel';

  const titleEl = document.createElement('h2');
  titleEl.className = 'tut-card-title';
  const titleId = `tut-title-${Math.random().toString(36).slice(2)}`;
  titleEl.id = titleId;

  const bodyEl = document.createElement('p');
  bodyEl.className = 'tut-card-body';
  bodyEl.setAttribute('aria-live', 'polite');
  const bodyId = `tut-body-${Math.random().toString(36).slice(2)}`;
  bodyEl.id = bodyId;

  const actionsEl = document.createElement('div');
  actionsEl.className = 'tut-actions';

  const body = document.createElement('div');
  body.className = 'tut-callout-body';
  body.appendChild(stepLabelEl);
  body.appendChild(titleEl);
  body.appendChild(bodyEl);
  body.appendChild(actionsEl);

  callout.appendChild(arrow);
  callout.appendChild(avatarSlot);
  callout.appendChild(body);

  // ------------------------------------------------------------- module state
  let current = null;
  let targetEl = null;
  let onSkipCb = null;
  let mounted = false;
  let rafId = 0;
  let lastFocused = null;
  let reduced = false;
  let firstActionBtn = null;
  // Track whether we're in anchored vs centered mode (for update())
  let isAnchored = false;

  // ------------------------------------------------------ event handlers
  const onScrollResize = () => scheduleUpdate();
  const onKeyDown = (e) => {
    if (!current) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      if (typeof onSkipCb === 'function') {
        try { onSkipCb(); } catch (_) {}
      }
    }
  };

  function scheduleUpdate() {
    if (rafId) return;
    const raf =
      (typeof window !== 'undefined' && window.requestAnimationFrame) ||
      ((fn) => setTimeout(fn, 16));
    rafId = raf(() => {
      rafId = 0;
      update();
    });
  }

  function attachListeners() {
    window.addEventListener('scroll', onScrollResize, true);
    window.addEventListener('resize', onScrollResize);
    document.addEventListener('keydown', onKeyDown, true);
  }

  function detachListeners() {
    window.removeEventListener('scroll', onScrollResize, true);
    window.removeEventListener('resize', onScrollResize);
    document.removeEventListener('keydown', onKeyDown, true);
    if (rafId) {
      const caf =
        (typeof window !== 'undefined' && window.cancelAnimationFrame) ||
        clearTimeout;
      try { caf(rafId); } catch (_) {}
      rafId = 0;
    }
  }

  // --------------------------------------------------------------- rendering
  function renderActions(actions, hideSkip) {
    actionsEl.innerHTML = '';
    firstActionBtn = null;

    const list = Array.isArray(actions) ? actions : [];
    for (const action of list) {
      if (!action || typeof action.label !== 'string') continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      const kind = action.kind === 'ghost' ? 'btn-ghost' : 'btn-primary';
      btn.className = `btn ${kind} tut-action`;
      btn.textContent = action.label;
      const handler = action.onClick;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof handler === 'function') {
          try { handler(); } catch (_) {}
        }
      });
      actionsEl.appendChild(btn);
      if (!firstActionBtn) firstActionBtn = btn;
    }

    if (!hideSkip) {
      const skip = document.createElement('button');
      skip.type = 'button';
      skip.className = 'tut-skip';
      skip.textContent = 'Skip tour';
      skip.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof onSkipCb === 'function') {
          try { onSkipCb(); } catch (_) {}
        }
      });
      actionsEl.appendChild(skip);
      if (!firstActionBtn) firstActionBtn = skip;
    }
  }

  // Position the anchored callout beside the hole.
  function positionCallout(rect) {
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;

    const cw = callout.offsetWidth || 280;
    const ch = callout.offsetHeight || 140;

    const holeTop    = rect.top    - HOLE_PAD;
    const holeBottom = rect.bottom + HOLE_PAD;
    const holeLeft   = rect.left   - HOLE_PAD;
    const holeRight  = rect.right  + HOLE_PAD;
    const holeCx = (holeLeft + holeRight) / 2;
    const holeCy = (holeTop  + holeBottom) / 2;

    const room = {
      bottom: vh - holeBottom,
      top:    holeTop,
      right:  vw - holeRight,
      left:   holeLeft,
    };

    const fits = {
      bottom: room.bottom >= ch + CALLOUT_GAP + VIEWPORT_MARGIN,
      top:    room.top    >= ch + CALLOUT_GAP + VIEWPORT_MARGIN,
      right:  room.right  >= cw + CALLOUT_GAP + VIEWPORT_MARGIN,
      left:   room.left   >= cw + CALLOUT_GAP + VIEWPORT_MARGIN,
    };
    let side;
    if      (fits.bottom) side = 'bottom';
    else if (fits.top)    side = 'top';
    else if (fits.right)  side = 'right';
    else if (fits.left)   side = 'left';
    else {
      side = Object.keys(room).reduce((a, b) => (room[b] > room[a] ? b : a));
    }

    let left, top;
    if (side === 'bottom' || side === 'top') {
      left = holeCx - cw / 2;
      top  = side === 'bottom' ? holeBottom + CALLOUT_GAP : holeTop - CALLOUT_GAP - ch;
    } else {
      top  = holeCy - ch / 2;
      left = side === 'right' ? holeRight + CALLOUT_GAP : holeLeft - CALLOUT_GAP - cw;
    }

    left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - cw - VIEWPORT_MARGIN));
    top  = Math.max(VIEWPORT_MARGIN, Math.min(top,  vh - ch - VIEWPORT_MARGIN));

    callout.style.left = `${Math.round(left)}px`;
    callout.style.top  = `${Math.round(top)}px`;

    // Arrow direction: the class name indicates which SIDE of the callout the
    // arrow sits on (i.e. the side that faces the hole).
    // - hole is BELOW the callout → callout is above the hole → arrow on bottom
    // - hole is ABOVE the callout → callout is below the hole → arrow on top
    // - hole is to the RIGHT      → callout is to the left   → arrow on right
    // - hole is to the LEFT       → callout is to the right  → arrow on left
    const arrowSide = side === 'bottom' ? 'top'
                    : side === 'top'    ? 'bottom'
                    : side === 'right'  ? 'left'
                    :                    'right';
    callout.setAttribute('data-side', side);
    arrow.className = `tut-arrow tut-arrow--${arrowSide}`;

    if (side === 'bottom' || side === 'top') {
      let ax = holeCx - left;
      ax = Math.max(ARROW + 6, Math.min(ax, cw - ARROW - 6));
      arrow.style.left = `${Math.round(ax)}px`;
      arrow.style.top  = arrowSide === 'top' ? `${-ARROW * 2}px` : `${ch}px`;
    } else {
      let ay = holeCy - top;
      ay = Math.max(ARROW + 6, Math.min(ay, ch - ARROW - 6));
      arrow.style.top  = `${Math.round(ay)}px`;
      arrow.style.left = arrowSide === 'left' ? `${-ARROW * 2}px` : `${cw}px`;
    }
  }

  // Center the callout as a card (welcome/finish).
  function positionCentered() {
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const cw = callout.offsetWidth || 360;
    const ch = callout.offsetHeight || 200;
    const left = Math.max(VIEWPORT_MARGIN, (vw - cw) / 2);
    const top  = Math.max(VIEWPORT_MARGIN, (vh - ch) / 2);
    callout.style.left = `${Math.round(left)}px`;
    callout.style.top  = `${Math.round(top)}px`;
    arrow.style.left = '';
    arrow.style.top  = '';
  }

  // Position the four scrim strips to frame the padded target rect.
  // Strips: top covers [0, holeTop]; bottom covers [holeBottom, vh];
  // left covers [holeTop, holeBottom] on left side;
  // right covers [holeTop, holeBottom] on right side.
  function positionStrips(rect) {
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;

    const hx = Math.max(0, Math.floor(rect.left   - HOLE_PAD));
    const hy = Math.max(0, Math.floor(rect.top    - HOLE_PAD));
    const hx2 = Math.min(vw, Math.ceil(rect.right  + HOLE_PAD));
    const hy2 = Math.min(vh, Math.ceil(rect.bottom + HOLE_PAD));
    const hw = Math.max(0, hx2 - hx);
    const hh = Math.max(0, hy2 - hy);

    // top strip: full width, from top of viewport to top of hole
    const top = strips[0];
    top.style.top    = '0';
    top.style.left   = '0';
    top.style.width  = '100%';
    top.style.height = `${hy}px`;

    // bottom strip: full width, from bottom of hole to bottom of viewport
    const bot = strips[1];
    bot.style.top    = `${hy2}px`;
    bot.style.left   = '0';
    bot.style.width  = '100%';
    bot.style.height = `${Math.max(0, vh - hy2)}px`;

    // left strip: between top/bottom strips, left of hole
    const lft = strips[2];
    lft.style.top    = `${hy}px`;
    lft.style.left   = '0';
    lft.style.width  = `${hx}px`;
    lft.style.height = `${hh}px`;

    // right strip: between top/bottom strips, right of hole
    const rgt = strips[3];
    rgt.style.top    = `${hy}px`;
    rgt.style.left   = `${hx2}px`;
    rgt.style.width  = `${Math.max(0, vw - hx2)}px`;
    rgt.style.height = `${hh}px`;

    // Position the ring over the hole
    ring.style.top    = `${hy}px`;
    ring.style.left   = `${hx}px`;
    ring.style.width  = `${hw}px`;
    ring.style.height = `${hh}px`;
  }

  // Mount strips + ring into the layer (idempotent).
  function mountAnchored() {
    for (const s of strips) {
      if (!s.parentNode) layer.appendChild(s);
    }
    if (!ring.parentNode) layer.appendChild(ring);
    // Remove the full scrim if it was present (switching from centered).
    if (fullScrim.parentNode) fullScrim.parentNode.removeChild(fullScrim);
  }

  // Mount full scrim into the layer (idempotent).
  function mountCentered() {
    if (!fullScrim.parentNode) layer.appendChild(fullScrim);
    // Remove strips/ring if present (switching from anchored).
    for (const s of strips) {
      if (s.parentNode) s.parentNode.removeChild(s);
    }
    if (ring.parentNode) ring.parentNode.removeChild(ring);
  }

  function unmountAll() {
    if (fullScrim.parentNode) fullScrim.parentNode.removeChild(fullScrim);
    for (const s of strips) {
      if (s.parentNode) s.parentNode.removeChild(s);
    }
    if (ring.parentNode) ring.parentNode.removeChild(ring);
  }

  // ---------------------------------------------------------------- controller
  function show(opts) {
    opts = opts || {};
    reduced = prefersReducedMotion();

    if (!mounted) {
      lastFocused =
        document.activeElement && document.activeElement !== document.body
          ? document.activeElement
          : null;
    }

    current = opts;
    onSkipCb = typeof opts.onSkip === 'function' ? opts.onSkip : null;
    targetEl = resolveTarget(opts.target);

    // ----- text content
    const hasTitle = typeof opts.title === 'string' && opts.title.length > 0;
    titleEl.textContent = hasTitle ? opts.title : '';
    titleEl.hidden = !hasTitle;

    bodyEl.textContent = typeof opts.body === 'string' ? opts.body : '';

    const hasStep = typeof opts.stepLabel === 'string' && opts.stepLabel.length > 0;
    stepLabelEl.textContent = hasStep ? opts.stepLabel : '';
    stepLabelEl.hidden = !hasStep;

    if (hasTitle) callout.setAttribute('aria-labelledby', titleId);
    else callout.removeAttribute('aria-labelledby');
    callout.setAttribute('aria-describedby', bodyId);

    // ----- mascot expression
    const defaultExpr = targetEl ? 'point' : 'wave';
    const expr =
      typeof opts.mascotExpression === 'string' ? opts.mascotExpression : defaultExpr;
    if (mascot && typeof mascot.setExpression === 'function') {
      try { mascot.setExpression(expr); } catch (_) {}
    }

    // ----- actions + skip
    renderActions(opts.actions, opts.hideSkip === true);

    // ----- layout flavor: centered card vs anchored coach-mark
    const centered = !targetEl;
    isAnchored = !centered;
    callout.classList.toggle('tut-card', centered);
    callout.classList.toggle('tut-callout--anchored', !centered);
    arrow.hidden = centered;

    // ----- mount (idempotent)
    if (!mounted) {
      layer.setAttribute('aria-hidden', 'false');
      // NOTE: layer.style.pointerEvents stays 'none' always — strips/fullScrim
      // handle all blocking individually.
      attachListeners();
      mounted = true;
    }

    if (centered) {
      mountCentered();
    } else {
      mountAnchored();
    }

    // Mount callout last so it's on top.
    if (!callout.parentNode) layer.appendChild(callout);

    // ----- geometry
    if (centered) {
      positionCentered();
    } else {
      // Always scroll the target into view before measuring.
      // block:'nearest' is a no-op when the element is already fully visible in
      // ALL ancestor scroll containers, so it won't cause jumpy re-centering of
      // visible elements — but it WILL reveal an element clipped by an inner
      // scroll container (like .panel-scroll) even when the element is within
      // the viewport bounds. This replaces the prior MutationObserver workaround
      // in index.html that only handled .panel-scroll clipping after-the-fact.
      try {
        targetEl.scrollIntoView({
          block: 'nearest',
          inline: 'nearest',
          behavior: reduced ? 'auto' : 'smooth',
        });
      } catch (_) {
        try { targetEl.scrollIntoView(); } catch (_) {}
      }
      // If the element is also outside the viewport entirely, do a second pass
      // with block:'center' to bring it fully on-screen.
      let rect = targetEl.getBoundingClientRect();
      if (isOffScreen(rect)) {
        try {
          targetEl.scrollIntoView({
            block: 'center',
            inline: 'nearest',
            behavior: reduced ? 'auto' : 'smooth',
          });
        } catch (_) {}
        rect = targetEl.getBoundingClientRect();
      }
      // Schedule a deferred recompute so the hole/strips/callout settle on the
      // final rect after any smooth-scroll animation completes (~320 ms).
      scheduleUpdate();
      if (!reduced) setTimeout(scheduleUpdate, 320);
      positionStrips(rect);
      positionCallout(rect);
    }

    // ----- focus the first action on show (a11y)
    if (firstActionBtn) {
      const focusFn = () => {
        try {
          firstActionBtn.focus({ preventScroll: true });
        } catch (_) {
          try { firstActionBtn.focus(); } catch (_) {}
        }
      };
      const raf =
        (typeof window !== 'undefined' && window.requestAnimationFrame) ||
        ((fn) => setTimeout(fn, 0));
      raf(focusFn);
    }
  }

  function update() {
    if (!current || !mounted) return;
    if (!targetEl) {
      positionCentered();
      return;
    }
    // Re-resolve selectors live (restock list is rebuilt via innerHTML='').
    if (typeof current.target === 'string') {
      const fresh = resolveTarget(current.target);
      if (fresh) targetEl = fresh;
    }
    if (!targetEl || !targetEl.isConnected) {
      // Target vanished — fall back to centered full-dim.
      unmountAll();
      mountCentered();
      callout.classList.add('tut-card');
      callout.classList.remove('tut-callout--anchored');
      arrow.hidden = true;
      isAnchored = false;
      positionCentered();
      return;
    }
    const rect = targetEl.getBoundingClientRect();
    positionStrips(rect);
    positionCallout(rect);
  }

  function hide() {
    current = null;
    onSkipCb = null;
    targetEl = null;
    isAnchored = false;
    unmountAll();
    if (callout.parentNode) {
      callout.style.left = '-9999px';
      callout.style.top  = '-9999px';
    }
  }

  function destroy() {
    try { detachListeners(); } catch (_) {}
    try {
      if (mascot && typeof mascot.destroy === 'function') mascot.destroy();
    } catch (_) {}
    try { unmountAll(); } catch (_) {}
    try {
      if (callout.parentNode) callout.parentNode.removeChild(callout);
    } catch (_) {}
    // Restore the idle layer state.
    try {
      layer.setAttribute('aria-hidden', 'true');
      // layer.style.pointerEvents was never set to 'auto', so no need to reset it.
    } catch (_) {}
    // Return focus to where the player was before the tour opened.
    try {
      if (lastFocused && typeof lastFocused.focus === 'function' && lastFocused.isConnected) {
        lastFocused.focus({ preventScroll: true });
      }
    } catch (_) {}
    current = null;
    onSkipCb = null;
    targetEl = null;
    mounted = false;
    lastFocused = null;
    firstActionBtn = null;
  }

  return { show, update, hide, destroy };
}
