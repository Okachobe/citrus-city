// AudioControls.js — browser glue between the #btn-mute button and the Sfx
// layer + a persisted audio preference (CONTRACT §12.4).
//
// This is the ONLY place that touches the DOM and localStorage for sound, so
// Sfx.js stays a pure leaf synth module and never reaches for `window`. There
// is no game logic and no three here — just: load the saved preference, apply
// it to the passed `sfx`, paint the button to match, and toggle/persist on
// click.
//
// Robustness mirrors Sfx.js: audio (and storage) are nice-to-haves, never
// load-bearing. Every storage touch is wrapped in try/catch and a missing
// button is a quiet no-op, so a blocked/absent feature degrades to "sound just
// works at the defaults" rather than throwing into main's boot sequence.

// The localStorage key for the audio preference. Distinct from persistence.js'
// SAVE_KEY ('lst.save'): this is a UI setting, not game progress.
const AUDIO_PREF_KEY = 'lst.audio';

// Defaults match Sfx.js' own defaults (master gain 0.6, unmuted) so a player
// with no saved preference hears the unchanged out-of-the-box loudness.
const DEFAULT_VOLUME = 0.6;
const DEFAULT_MUTED = false;

// initAudioControls(sfx) — load + apply the saved audio preference, then wire
// the mute button. Called once from main.js after `sfx` exists. Never throws.
export function initAudioControls(sfx) {
  if (!sfx) return;

  // ---- load the saved preference (fail-silent to the defaults) ----------
  // localStorage can throw (private mode, disabled storage) and the stored
  // JSON could be malformed; either way fall back to the defaults.
  let pref = null;
  try {
    const raw = localStorage.getItem(AUDIO_PREF_KEY);
    if (raw) pref = JSON.parse(raw);
  } catch (_) {
    // ignore — pref stays null and we use the defaults below
  }
  if (!pref || typeof pref !== 'object') pref = {};

  // Apply to sfx: volume first, then mute (mute is the effective override).
  // `?? default` keeps a partially-written pref (only one field) sensible.
  try { sfx.setVolume(pref.volume ?? DEFAULT_VOLUME); } catch (_) { /* ignore */ }
  try { sfx.setMuted(pref.muted ?? DEFAULT_MUTED); } catch (_) { /* ignore */ }

  // ---- find the button; absent is a quiet no-op -------------------------
  const btn = document.getElementById('btn-mute');
  if (!btn) return;

  // paint() — sync the button's icon, aria-pressed and .muted class to the
  // current mute state of sfx. 🔊 unmuted / 🔇 muted; aria-pressed reads
  // "true" when muted (the toggle is engaged).
  const paint = () => {
    let muted = DEFAULT_MUTED;
    try { muted = !!sfx.isMuted(); } catch (_) { /* keep default */ }
    btn.textContent = muted ? '\u{1F507}' : '\u{1F50A}'; // 🔇 / 🔊
    btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    btn.classList.toggle('muted', muted);
  };

  // Initial paint to match the preference we just applied.
  paint();

  // On click: flip mute on the sfx, repaint, and persist {muted, volume}.
  // A click is also a user gesture, so Sfx unlocks audio here too (its setters
  // resume the context); no extra resume() call is needed.
  btn.addEventListener('click', () => {
    let muted = DEFAULT_MUTED;
    try { muted = !!sfx.toggleMute(); } catch (_) { /* sfx unavailable */ }
    paint();
    // Persist the new state alongside the current volume so a reload restores
    // exactly what the player set. Read the live volume back from sfx.
    let volume = DEFAULT_VOLUME;
    try { volume = sfx.getVolume(); } catch (_) { /* keep default */ }
    try {
      localStorage.setItem(AUDIO_PREF_KEY, JSON.stringify({ muted, volume }));
    } catch (_) {
      // storage blocked: the toggle still works for this session, just won't
      // survive a reload.
    }
  });
}
