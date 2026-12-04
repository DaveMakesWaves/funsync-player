// Escape in the player's fullscreen (TedBaxter, forum #478, 2026-12-03: "the
// Escape key is used to clear an A to B loop, however doing so exits
// Fullscreen mode in the player").
//
// Chromium leaves an HTML fullscreen on Escape BEFORE the page sees the key,
// so no keydown handler could keep it. Checked in Electron 41.2 (2026-12-03,
// a bare page): one that preventDefaults Escape still left fullscreen and
// never got the keydown. With the Keyboard Lock API holding Escape the page
// gets the press and fullscreen stays; holding Esc for about 2 s still
// leaves it, the browser's own way out.
//
// So while the player is fullscreen Escape is locked, and Esc goes a layer at
// a time, as it does outside fullscreen: an open menu, the Up Next card, the
// queue panel, the A-B loop, each takes the press (preventDefault, or stops
// it) and the player stays fullscreen. A press nothing took leaves
// fullscreen, as Esc always did. That is decided once the whole press is
// over (a timer), so where a listener sits does not matter. A held Esc's
// repeats are left alone: the browser's hold is the way out then.

const INSTALLED = Symbol.for('funsync.fullscreenEscape');

/**
 * Wire it for one document (once; a second call returns the first's remover).
 * @param {{ doc?: Document, win?: Window, keyboard?: { lock?: Function, unlock?: Function } }} [opts]
 * @returns {() => void} removes it and lets Escape go
 */
export function installFullscreenEscape({
  doc = globalThis.document,
  win = globalThis.window,
  keyboard = globalThis.navigator?.keyboard,
} = {}) {
  if (!doc || !win) return () => {};
  if (doc[INSTALLED]) return doc[INSTALLED];

  const lock = () => {
    try { Promise.resolve(keyboard?.lock?.(['Escape'])).catch(() => {}); } catch { /* no Keyboard Lock */ }
  };
  const unlock = () => {
    try { keyboard?.unlock?.(); } catch { /* no Keyboard Lock */ }
  };
  const sync = () => { if (doc.fullscreenElement) lock(); else unlock(); };

  const onKey = (e) => {
    if (e.key !== 'Escape' || e.repeat || !doc.fullscreenElement) return;
    setTimeout(() => {
      if (e.defaultPrevented || !doc.fullscreenElement) return;
      try { Promise.resolve(doc.exitFullscreen?.()).catch(() => {}); } catch { /* already out */ }
    }, 0);
  };

  doc.addEventListener('fullscreenchange', sync);
  win.addEventListener('keydown', onKey);
  sync();

  const remove = () => {
    doc.removeEventListener('fullscreenchange', sync);
    win.removeEventListener('keydown', onKey);
    unlock();
    delete doc[INSTALLED];
  };
  doc[INSTALLED] = remove;
  return remove;
}
