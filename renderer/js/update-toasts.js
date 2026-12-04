// Update toasts — "Update vX available [Download]" and "vX ready [Restart Now]".
//
// One copy for every window that shows them: the main window and the
// detached player window (FT-101, also in v0.9.2). The updater in main sent
// its events to the main window only, and the pop-out had no toast container
// or handler, so someone watching in the pop-out never heard of an update.
// Both windows now get the events (electron/auto-updater.js) and show the
// same toasts from here. Download is safe to press in either window, or in
// both, or in Settings: main runs one download and a second press does
// nothing more.
//
// Both toasts stay until closed, and each window shows at most one of each
// (forum #485): a check from Settings > Help > Updates can run any number of
// times, so a second "available" while the first is still up is not shown
// again, and a check asked for there (`manual`) shows its answer in Settings,
// not in a toast.

import { t } from './i18n.js';
import { showToast } from './toast.js';

// The toast of each kind this window has up now, with what it was shown for
// (per window: each has its own copy of this module).
let _available = null; // { handle, data, api }
let _ready = null;
// Settings shows the update with its own buttons (Help > Updates), so while
// it is open this window shows no update toast: a persistent one sat over
// Settings' Done button. One up when Settings opens is taken down and comes
// back when it closes; one that comes meanwhile is kept and shown then (the
// user may never have looked at Help, or the download finished after they
// stopped looking). "ready" wins over "available".
let _holds = 0;
let _pendingReady = null; // { data, api }
let _pendingAvailable = null;

const _isUp = (entry) => {
  const el = entry?.handle?.el;
  return !!el?.isConnected && !el.classList.contains('toast--out');
};

/**
 * Hold this window's update toasts while Settings is open.
 * @returns {() => void} release (once): what was held shows again
 */
export function holdUpdateToasts() {
  _holds += 1;
  if (_holds === 1) {
    if (_isUp(_ready)) {
      _pendingReady = { data: _ready.data, api: _ready.api };
      _ready.handle.dismiss();
    }
    _ready = null;
    if (_isUp(_available)) {
      _pendingAvailable = { data: _available.data, api: _available.api };
      _available.handle.dismiss();
    }
    _available = null;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    _holds = Math.max(0, _holds - 1);
    if (_holds > 0) return;
    const ready = _pendingReady;
    const available = _pendingAvailable;
    _pendingReady = null;
    _pendingAvailable = null;
    if (ready) showUpdateReadyToast(ready.data, ready.api);
    else if (available) showUpdateAvailableToast(available.data, available.api);
  };
}

/**
 * Take down an "available" toast still up, or held for later: its Download
 * was pressed elsewhere (Settings), so it has nothing left to offer.
 */
export function dismissUpdateAvailableToast() {
  if (_isUp(_available)) _available.handle.dismiss();
  _available = null;
  _pendingAvailable = null;
}

/**
 * "Update vX available" with a Download button; stays until dismissed (the X,
 * a click on it, or Download, whose click also closes it). It used to go after
 * 15 s, before a slow reader got to Download (forum #485, Mruno69o).
 * Returns the toast's handle: the one already up if there is one; null for a
 * check asked for in Settings (`data.manual`), which shows the answer there,
 * and while Settings is open (held, shown when it closes).
 */
export function showUpdateAvailableToast(data, api = globalThis.window?.funsync) {
  if (data?.manual) return null;
  // Once the download is ready, "available" has nothing left to offer.
  if (_isUp(_ready) || _pendingReady) return null;
  if (_holds > 0) {
    _pendingAvailable = { data, api };
    return null;
  }
  if (_isUp(_available)) return _available.handle;

  const container = document.createElement('div');
  container.className = 'update-toast';

  const text = document.createElement('span');
  text.textContent = t('updater.available', { version: data?.version });
  container.appendChild(text);

  const btn = document.createElement('button');
  btn.className = 'update-toast__btn';
  btn.textContent = t('updater.download');
  btn.addEventListener('click', () => {
    api?.updaterDownload?.();
    btn.disabled = true;
    btn.textContent = t('updater.downloading');
  });
  container.appendChild(btn);

  const handle = showToast(container, 'info', 0); // Persistent until dismissed
  _available = handle ? { handle, data, api } : null;
  return handle || null;
}

/**
 * "vX ready, restart to update" with Restart Now; stays until dismissed.
 * Takes the place of an "available" toast still up (its Download is done,
 * from Settings or the other window). One at a time, like "available".
 */
export function showUpdateReadyToast(data, api = globalThis.window?.funsync) {
  dismissUpdateAvailableToast();
  if (_isUp(_ready)) return _ready.handle;
  if (_holds > 0) {
    _pendingReady = { data, api };
    return null;
  }

  const container = document.createElement('div');
  container.className = 'update-toast';

  const text = document.createElement('span');
  text.textContent = t('updater.ready', { version: data?.version });
  container.appendChild(text);

  const btn = document.createElement('button');
  btn.className = 'update-toast__btn';
  btn.textContent = t('updater.restartNow');
  btn.addEventListener('click', () => {
    api?.updaterInstall?.();
  });
  container.appendChild(btn);

  const handle = showToast(container, 'info', 0); // Persistent until dismissed
  _ready = handle ? { handle, data, api } : null;
  return handle || null;
}
