// LemonMascot.js — the friendly lemon coaching character for the first-run
// tutorial (TUTORIAL_CONTRACT §3). Pure presentational factory: it builds the
// character ENTIRELY from DOM nodes so that `styles/tutorial.css` can paint and
// animate it. There is NO imagery, NO canvas, NO audio, and — critically — NO
// game knowledge here: this file imports nothing from `sim`, never touches the
// event bus or state, and never throws. It is safe to create, mutate, and
// destroy at any time.
//
// The class names below are part of the public contract with the CSS agent:
//   - root:          .lemon-mascot  +  size modifier .lemon-mascot--sm | --lg
//   - expression:    .is-idle | .is-happy | .is-point | .is-cheer | .is-wave
// CSS supplies the lemon look (round body, blink + bob keyframes) and the
// per-expression poses, all guarded behind prefers-reduced-motion. JS only
// assembles the structure and swaps the single active expression modifier.

const EXPRESSIONS = ['idle', 'happy', 'point', 'cheer', 'wave'];
const SIZES = ['sm', 'lg'];
const DEFAULT_EXPRESSION = 'idle';

// createMascot({ size }) -> { el, setExpression(name), destroy() }
// `size`: 'sm' (small avatar inside a coach-mark callout) or 'lg' (hero on the
// centered welcome / finish cards). Unknown sizes fall back to 'sm'. The
// returned object is a tiny, framework-free handle; the caller owns mounting
// `el` into the DOM and tearing it down via `destroy()`.
export function createMascot({ size = 'sm' } = {}) {
  // --- normalise the size into a known modifier -------------------------------
  const safeSize = SIZES.includes(size) ? size : 'sm';

  // --- root element -----------------------------------------------------------
  // <div class="lemon-mascot lemon-mascot--{size} is-idle" role="img" ...>
  const el = document.createElement('div');
  el.className = `lemon-mascot lemon-mascot--${safeSize} is-${DEFAULT_EXPRESSION}`;
  // Decorative by default — the callout's own text is the accessible label, so
  // we keep the mascot out of the a11y tree to avoid noisy / duplicate output.
  el.setAttribute('role', 'img');
  el.setAttribute('aria-hidden', 'true');
  // Track the current expression so setExpression can swap exactly one modifier
  // without scanning the class list.
  let currentExpression = DEFAULT_EXPRESSION;

  // --- helper to build a styled child node ------------------------------------
  const make = (className, parent) => {
    const node = document.createElement('div');
    node.className = className;
    (parent || el).appendChild(node);
    return node;
  };

  // --- character anatomy (all pure DOM; CSS draws the rest) -------------------
  // A little leaf sprouting from the top of the lemon.
  make('lemon-mascot__leaf');

  // The lemon body, which hosts the face. Eyes/mouth live inside the body so
  // the CSS can position the face relative to the lemon, not the root.
  const body = make('lemon-mascot__body');

  // A face wrapper keeps the two eyes + mouth grouped for easy centering.
  const face = make('lemon-mascot__face', body);

  // Two eyes (CSS adds pupils + the shared blink keyframe). Left/right
  // modifiers let expressions tweak one eye (e.g. a wink) if desired.
  make('lemon-mascot__eye lemon-mascot__eye--left', face);
  make('lemon-mascot__eye lemon-mascot__eye--right', face);

  // The mouth — CSS reshapes it per expression (smile / open cheer / etc.).
  make('lemon-mascot__mouth', face);

  // A rosy cheek pair for warmth on happy/cheer poses (CSS decides visibility).
  make('lemon-mascot__cheek lemon-mascot__cheek--left', body);
  make('lemon-mascot__cheek lemon-mascot__cheek--right', body);

  // A pointing/waving arm. Present on every size so 'lg' welcome/finish cards
  // can wave too; CSS hides or repositions it as the design dictates. The arm
  // owns a hand tip so CSS can animate the gesture from the shoulder.
  const arm = make('lemon-mascot__arm');
  make('lemon-mascot__hand', arm);

  // --- public API -------------------------------------------------------------

  // setExpression(name): swap the single active expression modifier. Unknown or
  // missing names degrade to 'idle'. Never throws; a detached/garbage `el` is
  // tolerated because classList operations on a live element can't fail here.
  function setExpression(name) {
    try {
      const next = EXPRESSIONS.includes(name) ? name : DEFAULT_EXPRESSION;
      if (next === currentExpression) return;
      el.classList.remove(`is-${currentExpression}`);
      el.classList.add(`is-${next}`);
      currentExpression = next;
    } catch (_) {
      /* presentational only — never let a class swap break the tutorial */
    }
  }

  // destroy(): detach `el` from the DOM and drop references. There are no JS
  // timers to clear (all animation is CSS-driven), but we keep the contract's
  // "clear any timers" promise future-proof and idempotent. Never throws.
  function destroy() {
    try {
      if (el && el.parentNode) {
        el.parentNode.removeChild(el);
      }
    } catch (_) {
      /* already detached or no parent — nothing to do */
    }
  }

  return { el, setExpression, destroy };
}
