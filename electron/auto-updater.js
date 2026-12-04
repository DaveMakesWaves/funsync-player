// Auto-updater — checks GitHub Releases for new versions
const { autoUpdater } = require('electron-updater');
const log = require('./logger');

let _mainWindow = null;
// The other windows that show the update notices, asked at each send: the
// detached player window, whenever it is open (FT-101).
let _getExtraWindows = () => [];
// Set by initAutoUpdater: only an installed (packaged, non-portable) build
// starts the updater, so this is also "can this build update itself".
let _started = false;

// Where the update stands, for Settings > Help > Updates (forum #485,
// Mruno69o: "update the app within the menu system"). The row asks for it
// when it opens (the check at start may have run long before) and again on
// every update event. Updated BEFORE each event is sent, so a renderer that
// asks on the event gets the new state.
//   state: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading'
//        | 'downloaded' | 'error'
//   version: the new version (available / downloading / downloaded), or the
//     running one once a check says it is the latest
//   percent: download progress, 0-100 (downloading)
//   failed: 'check' | 'download' (error)
let _status = { state: 'idle', version: null, percent: null, failed: null };
// The check running now was asked for in Settings, which shows the answer
// itself: "update:available" says so, and the windows show no toast for it.
let _manualCheck = false;

function _setStatus(patch) {
  _status = { ..._status, ...patch };
}

/** A download is under way or done: a check's answer must not undo that. */
function _downloadHeld() {
  return _status.state === 'downloading' || _status.state === 'downloaded';
}

/**
 * Initialize auto-updater. Call once after the main window is created.
 * @param {BrowserWindow} mainWindow
 * @param {{ getExtraWindows?: () => Array<BrowserWindow|null> }} [opts]
 *   other windows to tell as well (null or destroyed ones are skipped)
 */
function initAutoUpdater(mainWindow, { getExtraWindows } = {}) {
  _mainWindow = mainWindow;
  _started = true;
  if (typeof getExtraWindows === 'function') _getExtraWindows = getExtraWindows;

  // Log to electron-log
  autoUpdater.logger = log;

  // Don't auto-download — let the user decide
  autoUpdater.autoDownload = false;

  // Don't auto-install on quit either — the user controls every step of
  // the update flow (download + install). Closing the app without clicking
  // "Restart Now" leaves the downloaded update cached; next launch the
  // renderer shows the update-available toast again, Download short-
  // circuits (electron-updater returns the cached artifact), and the user
  // can install on their own schedule.
  autoUpdater.autoInstallOnAppQuit = false;

  // --- Events ---

  autoUpdater.on('checking-for-update', () => {
    log.info('[AutoUpdater] Checking for update...');
    if (!_downloadHeld()) _setStatus({ state: 'checking', failed: null });
    _send('update:checking');
  });

  autoUpdater.on('update-available', (info) => {
    log.info('[AutoUpdater] Update available:', info.version);
    const manual = _manualCheck;
    _manualCheck = false;
    // Checking again after a download names the same version: it stays
    // downloaded (Restart Now), not back to Download.
    if (!_downloadHeld()) {
      _setStatus({ state: 'available', version: info.version, percent: null, failed: null });
    }
    _send('update:available', {
      version: info.version,
      releaseDate: info.releaseDate,
      releaseNotes: info.releaseNotes,
      ...(manual ? { manual: true } : {}),
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    log.info('[AutoUpdater] Up to date:', info.version);
    _manualCheck = false;
    if (!_downloadHeld()) _setStatus({ state: 'up-to-date', version: info.version, percent: null, failed: null });
    _send('update:not-available', { version: info.version });
  });

  autoUpdater.on('download-progress', (progress) => {
    const percent = Math.round(progress.percent);
    _setStatus({ state: 'downloading', percent, failed: null });
    _send('update:download-progress', {
      percent,
      transferred: progress.transferred,
      total: progress.total,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    log.info('[AutoUpdater] Update downloaded:', info.version);
    _setStatus({ state: 'downloaded', version: info.version, percent: 100, failed: null });
    _send('update:downloaded', { version: info.version });
  });

  autoUpdater.on('error', (err) => {
    log.error('[AutoUpdater] Error:', err.message);
    _manualCheck = false;
    _failed();
    _send('update:error', { message: err.message });
  });

  // Check for updates after a short delay (let the app finish loading)
  setTimeout(() => {
    checkForUpdates();
  }, 5000);
}

/**
 * A check or a download failed. A download already made stays ready (a later
 * check failing does not take Restart Now away).
 */
function _failed() {
  if (_status.state === 'downloaded') return;
  _setStatus({ state: 'error', failed: _status.state === 'downloading' ? 'download' : 'check', percent: null });
}

/**
 * Check for updates (silent — no error dialogs).
 * @param {{ manual?: boolean }} [opts] manual: asked for in Settings, whose
 *   row shows the answer (no "update available" toast for it)
 */
function checkForUpdates({ manual = false } = {}) {
  // One check at a time, and none over a download.
  if (_status.state === 'checking' || _status.state === 'downloading') return;
  _manualCheck = !!manual;
  if (!_downloadHeld()) _setStatus({ state: 'checking', failed: null });
  let pending;
  try {
    pending = autoUpdater.checkForUpdates();
  } catch (err) {
    log.warn('[AutoUpdater] Check failed:', err.message);
    _manualCheck = false;
    if (_status.state === 'checking') _failed();
    return;
  }
  // A failed check also emits 'error' (handled there); this keeps the
  // rejection from going unhandled, and ends a check that answered nothing
  // (electron-updater returns null when it is not active) instead of leaving
  // Settings on "Checking" for good.
  Promise.resolve(pending).then((result) => {
    if (result == null && _status.state === 'checking') {
      log.warn('[AutoUpdater] Check gave no answer (updater not active)');
      _manualCheck = false;
      _failed();
      _send('update:error', { message: 'no answer' });
    }
  }, (err) => {
    log.warn('[AutoUpdater] Check failed:', err?.message || err);
    if (_status.state === 'checking') {
      _manualCheck = false;
      _failed();
      _send('update:error', { message: err?.message || String(err) });
    }
  });
}

/**
 * Start downloading the available update. Pressed in a toast, in Settings,
 * or in both: one download runs, and a press during it (or after it) does
 * nothing more.
 */
function downloadUpdate() {
  if (_downloadHeld()) return;
  _setStatus({ state: 'downloading', percent: 0, failed: null });
  let pending;
  try {
    pending = autoUpdater.downloadUpdate();
  } catch (err) {
    log.error('[AutoUpdater] Download failed:', err.message);
    _failed();
    return;
  }
  Promise.resolve(pending).catch((err) => {
    log.error('[AutoUpdater] Download failed:', err?.message || err);
    if (_status.state === 'downloading') {
      _failed();
      _send('update:error', { message: err?.message || String(err) });
    }
  });
}

/**
 * Where the update stands (see _status), and whether this build runs the
 * updater at all (`started`: only an installed build does).
 */
function getUpdaterStatus() {
  return { started: _started, ..._status };
}

/**
 * Quit and install the downloaded update.
 */
function quitAndInstall() {
  // isSilent=true → passes `/S` to NSIS so the assisted installer doesn't
  // re-show its wizard during auto-update. The wizard only appears on the
  // initial manual install (where the user picks the destination folder
  // and toggles the desktop-shortcut checkbox); subsequent updates stay
  // silent. isForceRunAfter=true relaunches the app once install finishes.
  autoUpdater.quitAndInstall(true, true);
}

/**
 * Send an event to the main window and to every other live window that shows
 * the update notices (the player pop-out, FT-101: it only ever reached the
 * main window, so someone watching in the pop-out never saw an update).
 */
function _send(channel, data) {
  let extra = [];
  try { extra = _getExtraWindows() || []; } catch { extra = []; }
  const sent = new Set();
  for (const win of [_mainWindow, ...extra]) {
    if (!win || sent.has(win) || win.isDestroyed()) continue;
    sent.add(win);
    try { win.webContents.send(channel, data); } catch { /* window going away */ }
  }
}

module.exports = { initAutoUpdater, checkForUpdates, downloadUpdate, quitAndInstall, getUpdaterStatus };
