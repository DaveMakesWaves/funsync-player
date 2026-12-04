// Stop all's key, Shift+Space (DESIGN.md §1.6 S1, §2.15): ONE rule for the main
// window, the player pop-out and the editor pop-out.
//
// It works with any dialog open and whatever control has the focus, so each
// window asks this BEFORE its own "does the focused control keep this key"
// checks. They gave Space to a focused button, where a dialog puts the focus,
// so Shift+Space pressed the button and nothing stopped (2026-11-30).
//
// Only typing keeps it: Shift held while typing a space must type it. The
// caller prevents the default, so a focused button is not pressed as well.

const TYPED_INTO = [
  'textarea', '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]', '[role="searchbox"]', '[role="combobox"]', '[role="spinbutton"]',
].join(', ');

// Inputs nothing is typed into: Space ticks, presses or does nothing there.
const NOT_TYPED_INPUTS = new Set([
  'range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'color', 'file',
]);

/** Is text being typed into this element? */
export function isTyping(el) {
  if (!el || typeof el.closest !== 'function') return false;
  if (String(el.tagName).toUpperCase() === 'INPUT') {
    return !NOT_TYPED_INPUTS.has(String(el.type || 'text').toLowerCase());
  }
  return !!el.isContentEditable || !!el.closest(TYPED_INTO);
}

/**
 * Is this key press Stop all? Not one a control already handled
 * (preventDefault), and not one that types a space.
 * @param {KeyboardEvent} e
 */
export function isStopAllKey(e) {
  return e.key === ' ' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey
    && !e.defaultPrevented && !isTyping(e.target);
}
