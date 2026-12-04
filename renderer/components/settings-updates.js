// Settings > Help > Updates: see where the update stands and act on it
// (forum #485, Mruno69o: "it would be nice to be able to update the app within
// the menu system because the update is available pop-up disappears before I
// click it"). Before this the only way in was that toast, shown once per
// launch.
//
// The state lives in main (electron/auto-updater.js `getUpdaterStatus`, the
// `updater-status` IPC): the check at start may have run long before Settings
// opens. The section asks for it when it is built and again on every update
// event, so it follows a check or a download from anywhere (a toast, the
// other window). Its buttons:
//   Check for updates  ->  updater-check (answers "checking" at once)
//   Download           ->  updater-download
//   Restart Now        ->  Settings closes, then updater-install (which asks
//                          about unsaved editor edits first)
//   Open releases page ->  the GitHub releases page: a portable build does
//                          not update itself, and a failed check or download
//                          can be done by hand there
// The buttons are made once and shown or hidden, so the one in focus is not
// replaced under the keyboard; "Check" while a check runs is aria-disabled
// rather than disabled, which would drop the focus.

import { t } from '../js/i18n.js';
import { holdUpdateToasts, dismissUpdateAvailableToast } from '../js/update-toasts.js';

export const RELEASES_URL = 'https://github.com/DaveMakesWaves/funsync-player/releases/latest';

/**
 * What the section shows for a status from main. Pure.
 * @param {{supported?: boolean, reason?: string|null, state?: string,
 *   version?: string|null, percent?: number|null, failed?: string|null,
 *   current?: string}|null} status
 * @returns {{ text: string, show: string[], waiting?: boolean }}
 *   show: the buttons to show, in order ('check' | 'download' | 'install' | 'releases')
 */
export function updateStatusView(status) {
  const s = status || {};
  if (s.supported !== true) {
    return s.reason === 'portable'
      ? { text: t('settingsPanel.updates.portable'), show: ['releases'] }
      : { text: t('settingsPanel.updates.devBuild'), show: [] };
  }
  switch (s.state) {
    case 'checking':
      return { text: t('settingsPanel.updates.checking'), show: ['check'], waiting: true };
    case 'up-to-date':
      return { text: t('settingsPanel.updates.upToDate', { version: s.current || s.version || '' }), show: ['check'] };
    case 'available':
      return { text: t('settingsPanel.updates.available', { version: s.version || '' }), show: ['download'] };
    case 'downloading':
      return { text: t('settingsPanel.updates.downloading', { percent: Math.max(0, Math.min(100, Math.round(Number(s.percent) || 0))) }), show: [] };
    case 'downloaded':
      return { text: t('settingsPanel.updates.ready', { version: s.version || '' }), show: ['install'] };
    case 'error':
      return s.failed === 'download'
        ? { text: t('settingsPanel.updates.downloadFailed'), show: ['download', 'releases'] }
        : { text: t('settingsPanel.updates.checkFailed'), show: ['check', 'releases'] };
    default:
      return { text: t('settingsPanel.updates.idle'), show: ['check'] };
  }
}

export class UpdatesSettingsBlock {
  /**
   * @param {object} [opts]
   * @param {object} [opts.api] the preload API (window.funsync)
   * @param {() => void} [opts.onRestart] Restart Now: close Settings, then install
   */
  constructor({ api = globalThis.window?.funsync, onRestart } = {}) {
    this._api = api || null;
    this._onRestart = onRestart || (() => this._api?.updaterInstall?.());
    this._destroyed = false;
    this._asked = 0;

    const el = document.createElement('div');
    el.className = 'settings-panel__section';
    el.id = 'sp-sec-updates';

    const header = document.createElement('h2');
    header.className = 'settings-panel__section-header';
    header.textContent = t('settingsPanel.updates.header');
    el.appendChild(header);

    const blurb = document.createElement('div');
    blurb.className = 'settings-panel__hint';
    blurb.style.marginBottom = '10px';
    blurb.textContent = t('settingsPanel.updates.blurb');
    // Only true of a build that updates itself (shown once main says so).
    blurb.hidden = true;
    el.appendChild(blurb);
    this._blurb = blurb;

    // One row: the status, then its buttons. role=status reads each change
    // out politely ("Checking", "Downloading 40%", "ready").
    const row = document.createElement('div');
    row.className = 'settings-panel__update-row';

    const statusEl = document.createElement('div');
    statusEl.id = 'sp-update-status';
    statusEl.className = 'settings-panel__hint';
    statusEl.style.marginBottom = '10px';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.tabIndex = -1; // focus lands here when the button in focus goes
    // Never folded behind "More" (settings-panel _foldLongHints): it changes
    // after the fold runs, and it is the answer, not a hint.
    statusEl.dataset.foldChecked = '1';
    row.appendChild(statusEl);

    const buttons = document.createElement('div');
    buttons.style.display = 'flex';
    buttons.style.gap = '8px';
    buttons.style.flexWrap = 'wrap';
    const mk = (id, key, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.id = id;
      b.className = 'settings-panel__add-btn';
      b.style.borderStyle = 'solid';
      b.textContent = t(key);
      b.hidden = true;
      b.addEventListener('click', () => {
        if (b.getAttribute('aria-disabled') === 'true') return;
        onClick();
      });
      buttons.appendChild(b);
      return b;
    };
    this._btn = {
      check: mk('sp-update-check', 'settingsPanel.updates.check', () => this._ask(() => this._api?.updaterCheck?.())),
      download: mk('sp-update-download', 'updater.download', () => this._ask(() => this._api?.updaterDownload?.())),
      install: mk('sp-update-install', 'updater.restartNow', () => this._onRestart()),
      releases: mk('sp-update-releases', 'settingsPanel.updates.releases', () => this._api?.openExternal?.(RELEASES_URL)),
    };
    row.appendChild(buttons);
    el.appendChild(row);

    this.el = el;
    this._statusEl = statusEl;
    // No update toast over Settings while it is open: this section says the
    // same (update-toasts.js; what was held shows again on destroy).
    this._releaseToasts = holdUpdateToasts();
    this.render(null, { initial: true });

    this._unsubscribe = typeof this._api?.onUpdateEvent === 'function'
      ? this._api.onUpdateEvent(() => this.refresh())
      : null;
    this.refresh();
  }

  /** Ask main where the update stands, and show it. */
  refresh() {
    return this._ask(() => this._api?.updaterStatus?.());
  }

  /**
   * Run an IPC that answers with the status and show the answer. The newest
   * question wins: an older answer arriving late is dropped.
   */
  async _ask(call) {
    const n = ++this._asked;
    let status = null;
    try {
      status = await call();
    } catch (err) {
      console.warn('[Settings] Update status unavailable:', err?.message || err);
    }
    if (this._destroyed || n !== this._asked || status == null) return;
    this.render(status);
  }

  /** Show a status (see updateStatusView). */
  render(status, { initial = false } = {}) {
    if (this._destroyed) return;
    // Before main has answered: no buttons yet, and no "not available here"
    // flash on an installed build.
    const view = initial ? { text: '', show: [] } : updateStatusView(status);
    this._status = status;
    // A download under way or done (from here or the other window): an
    // "available" toast held for later has nothing left to offer.
    if (status?.state === 'downloading' || status?.state === 'downloaded') dismissUpdateAvailableToast();
    this._blurb.hidden = initial || status?.supported !== true;
    if (this._statusEl.textContent !== view.text) this._statusEl.textContent = view.text;
    const focused = Object.values(this._btn).find((b) => b === document.activeElement);
    for (const [name, b] of Object.entries(this._btn)) {
      b.hidden = !view.show.includes(name);
      if (name === 'check') {
        if (view.waiting) b.setAttribute('aria-disabled', 'true');
        else b.removeAttribute('aria-disabled');
      }
    }
    // The button in focus went (Download once a download starts): keep the
    // keyboard in the section, on the next button or the status line.
    if (focused && focused.hidden) {
      const next = Object.values(this._btn).find((b) => !b.hidden);
      (next || this._statusEl).focus({ preventScroll: true });
    }
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    try { this._unsubscribe?.(); } catch { /* window going away */ }
    this._unsubscribe = null;
    this._releaseToasts?.();
    this._releaseToasts = null;
  }
}
