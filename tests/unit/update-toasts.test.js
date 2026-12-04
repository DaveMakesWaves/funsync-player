/**
 * @vitest-environment jsdom
 * jsdom: the toasts are real DOM in #toast-container (renderer/js/toast.js).
 */
// Forum #485 (Mruno69o, 2026-12-04): "Update vX available" went after 15 s,
// before they got to Download, and nothing else in the app starts an update.
// It now stays until closed, like the "ready" toast.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showUpdateAvailableToast, showUpdateReadyToast, holdUpdateToasts, dismissUpdateAvailableToast } from '../../renderer/js/update-toasts.js';

const live = (handle) => handle.el.isConnected && !handle.el.classList.contains('toast--out');

beforeEach(() => {
  document.body.innerHTML = '<div id="toast-container"></div>';
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('update toasts stay until closed', () => {
  it('"update available" is still up after 10 minutes', () => {
    const api = { updaterDownload: vi.fn() };
    const handle = showUpdateAvailableToast({ version: '9.9.9' }, api);
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(live(handle)).toBe(true);
    expect(handle.el.textContent).toContain('9.9.9');
  });

  it('its X closes it', () => {
    const handle = showUpdateAvailableToast({ version: '9.9.9' }, {});
    handle.el.querySelector('.toast__close').click();
    expect(live(handle)).toBe(false);
  });

  it('Download asks main to download and closes it', () => {
    const api = { updaterDownload: vi.fn() };
    const handle = showUpdateAvailableToast({ version: '9.9.9' }, api);
    handle.el.querySelector('.update-toast__btn').click();
    expect(api.updaterDownload).toHaveBeenCalledTimes(1);
    expect(live(handle)).toBe(false);
  });

  it('"ready" stays too (unchanged)', () => {
    const handle = showUpdateReadyToast({ version: '9.9.9' }, {});
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(live(handle)).toBe(true);
  });
});

// Settings > Help > Updates can check any number of times, so the toasts must
// not stack, and a check asked for there shows its answer there.
describe('one of each at a time; none for a check from Settings', () => {
  const toasts = () => document.querySelectorAll('#toast-container .toast:not(.toast--out)').length;

  it('a check from Settings (manual) shows no toast', () => {
    expect(showUpdateAvailableToast({ version: '9.9.9', manual: true }, {})).toBeNull();
    expect(toasts()).toBe(0);
  });

  it('a second "available" while one is up: the same toast, not another', () => {
    const a = showUpdateAvailableToast({ version: '9.9.9' }, {});
    const b = showUpdateAvailableToast({ version: '9.9.9' }, {});
    expect(b).toBe(a);
    expect(toasts()).toBe(1);
    a.el.querySelector('.toast__close').click();
    const c = showUpdateAvailableToast({ version: '9.9.9' }, {}); // closed: the next one shows
    expect(c).not.toBe(a);
    expect(live(c)).toBe(true);
  });

  it('"ready" takes the place of an "available" still up, and comes once', () => {
    const a = showUpdateAvailableToast({ version: '9.9.9' }, {});
    const r = showUpdateReadyToast({ version: '9.9.9' }, {});
    expect(live(a)).toBe(false);
    expect(live(r)).toBe(true);
    expect(showUpdateReadyToast({ version: '9.9.9' }, {})).toBe(r);
    // With the download ready, "available" (a later check) has nothing to add.
    expect(showUpdateAvailableToast({ version: '9.9.9' }, {})).toBeNull();
    expect(toasts()).toBe(1);
  });
});

// While Settings is open (its Help > Updates says the same), no update toast
// covers it: a persistent one sat over Settings' Done button.
describe('held while Settings is open', () => {
  const texts = () => [...document.querySelectorAll('#toast-container .toast:not(.toast--out)')].map((el) => el.textContent);

  it('one up when Settings opens goes, and comes back when it closes', () => {
    showUpdateAvailableToast({ version: '9.9.9' }, {});
    const release = holdUpdateToasts();
    expect(texts()).toHaveLength(0);
    release();
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('9.9.9');
  });

  it('one that comes meanwhile shows when Settings closes ("ready" over "available")', () => {
    const release = holdUpdateToasts();
    expect(showUpdateAvailableToast({ version: '9.9.9' }, {})).toBeNull();
    expect(showUpdateReadyToast({ version: '9.9.9' }, {})).toBeNull();
    expect(texts()).toHaveLength(0);
    release();
    release(); // a second release changes nothing
    expect(texts()).toHaveLength(1);
    expect(document.querySelector('#toast-container .toast:not(.toast--out) .update-toast__btn').textContent).toBe('Restart Now');
  });

  it('Download pressed in Settings: the held "available" does not come back', () => {
    showUpdateAvailableToast({ version: '9.9.9' }, {});
    const release = holdUpdateToasts();
    dismissUpdateAvailableToast();
    release();
    expect(texts()).toHaveLength(0);
  });

  it('two holds (Settings rebuilt): shown again only when the last goes', () => {
    showUpdateAvailableToast({ version: '9.9.9' }, {});
    const a = holdUpdateToasts();
    const b = holdUpdateToasts();
    a();
    expect(texts()).toHaveLength(0);
    b();
    expect(texts()).toHaveLength(1);
  });
});
