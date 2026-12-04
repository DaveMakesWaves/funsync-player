/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Settings > Help > Updates (forum #485, Mruno69o: "update the app within
// the menu system"): electron/auto-updater.js keeps where the update stands
// (getUpdaterStatus) for the Settings row, which asks for it when it opens
// and on every update event. The REAL module, with electron-updater replaced
// by an EventEmitter like its autoUpdater (auto-updater-broadcast.test.js
// does the same).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import Module, { createRequire } from 'node:module';

const require_ = createRequire(import.meta.url);

let updater;
let mod;
let main;

function loadModule() {
  updater = new EventEmitter();
  // A real check resolves after its events; tests that need otherwise replace it.
  updater.checkForUpdates = vi.fn(() => Promise.resolve({ updateInfo: {} }));
  updater.downloadUpdate = vi.fn(() => Promise.resolve([]));
  updater.quitAndInstall = vi.fn();
  const stubs = {
    'electron-updater': { autoUpdater: updater },
    './logger': { info() {}, warn() {}, error() {} },
  };
  const resolved = require_.resolve('../../electron/auto-updater.js');
  delete require_.cache[resolved];
  const origLoad = Module._load;
  Module._load = function patchedLoad(request, ...rest) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
    return origLoad.call(this, request, ...rest);
  };
  try {
    return require_(resolved);
  } finally {
    Module._load = origLoad;
  }
}

function fakeWindow() {
  const w = { sent: [], isDestroyed: () => false, webContents: { send: (ch, data) => w.sent.push([ch, data]) } };
  return w;
}

const flush = () => new Promise((r) => setImmediate(r));
const status = () => mod.getUpdaterStatus();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // the 5 s first check
  mod = loadModule();
  main = fakeWindow();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Settings > Help > Updates: the status main keeps', () => {
  it('before the updater starts (a dev run, a portable build): not started, idle', () => {
    expect(status()).toEqual({ started: false, state: 'idle', version: null, percent: null, failed: null });
  });

  it('started; the check at start: checking, then the answer', () => {
    mod.initAutoUpdater(main);
    expect(status().started).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(status().state).toBe('checking');
    updater.emit('checking-for-update');
    updater.emit('update-not-available', { version: '0.11.0' });
    expect(status()).toMatchObject({ state: 'up-to-date', version: '0.11.0' });
  });

  it('the state is updated BEFORE the event goes out (a row asking on the event gets the new state)', () => {
    let seen = null;
    const w = { isDestroyed: () => false, webContents: { send: () => { seen = mod.getUpdaterStatus().state; } } };
    mod.initAutoUpdater(w);
    updater.emit('update-available', { version: '9.9.9' });
    expect(seen).toBe('available');
  });

  it('a check from Settings: "available" says manual (no toast); the check at start does not', () => {
    mod.initAutoUpdater(main);
    mod.checkForUpdates({ manual: true });
    updater.emit('update-available', { version: '9.9.9' });
    expect(main.sent.at(-1)).toEqual(['update:available', { version: '9.9.9', releaseDate: undefined, releaseNotes: undefined, manual: true }]);
    expect(status()).toMatchObject({ state: 'available', version: '9.9.9' });
    // The flag is for that one check only.
    updater.emit('update-available', { version: '9.9.9' });
    expect(main.sent.at(-1)[1]).not.toHaveProperty('manual');
  });

  it('download: downloading at once, then progress, then downloaded', () => {
    mod.initAutoUpdater(main);
    updater.emit('update-available', { version: '9.9.9' });
    mod.downloadUpdate();
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(status()).toMatchObject({ state: 'downloading', percent: 0, version: '9.9.9' });
    updater.emit('download-progress', { percent: 41.6, transferred: 1, total: 2 });
    expect(status()).toMatchObject({ state: 'downloading', percent: 42 });
    updater.emit('update-downloaded', { version: '9.9.9' });
    expect(status()).toMatchObject({ state: 'downloaded', version: '9.9.9', percent: 100 });
  });

  it('a second Download (the toast and Settings, or both windows) starts nothing more', () => {
    mod.initAutoUpdater(main);
    updater.emit('update-available', { version: '9.9.9' });
    mod.downloadUpdate();
    mod.downloadUpdate();
    updater.emit('update-downloaded', { version: '9.9.9' });
    mod.downloadUpdate();
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('checking again after the download keeps Restart Now (not back to Download)', () => {
    mod.initAutoUpdater(main);
    updater.emit('update-available', { version: '9.9.9' });
    mod.downloadUpdate();
    updater.emit('update-downloaded', { version: '9.9.9' });
    mod.checkForUpdates({ manual: true });
    updater.emit('checking-for-update');
    updater.emit('update-available', { version: '9.9.9' });
    expect(status()).toMatchObject({ state: 'downloaded', version: '9.9.9' });
    updater.emit('error', new Error('net down'));
    expect(status().state).toBe('downloaded');
  });

  it('one check at a time, and none during a download', () => {
    mod.initAutoUpdater(main);
    mod.checkForUpdates({ manual: true });
    mod.checkForUpdates({ manual: true });
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    updater.emit('update-available', { version: '9.9.9' });
    mod.downloadUpdate();
    mod.checkForUpdates({ manual: true });
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('a failed check: error, failed "check"; a failed download: failed "download"', () => {
    mod.initAutoUpdater(main);
    mod.checkForUpdates({ manual: true });
    updater.emit('error', new Error('net down'));
    expect(status()).toMatchObject({ state: 'error', failed: 'check' });
    mod.checkForUpdates({ manual: true }); // a retry is allowed
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    updater.emit('update-available', { version: '9.9.9' });
    mod.downloadUpdate();
    updater.emit('error', new Error('cut off'));
    expect(status()).toMatchObject({ state: 'error', failed: 'download', version: '9.9.9' });
    mod.downloadUpdate(); // and a retry of the download
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(2);
  });

  it('a check that rejects without an error event still ends (Settings never stuck on Checking)', async () => {
    mod.initAutoUpdater(main);
    updater.checkForUpdates = vi.fn(() => Promise.reject(new Error('offline')));
    mod.checkForUpdates({ manual: true });
    await flush();
    expect(status()).toMatchObject({ state: 'error', failed: 'check' });
    expect(main.sent.at(-1)[0]).toBe('update:error');
  });

  it('a check that answers nothing (updater not active) ends as an error', async () => {
    mod.initAutoUpdater(main);
    updater.checkForUpdates = vi.fn(() => Promise.resolve(null));
    mod.checkForUpdates({ manual: true });
    await flush();
    expect(status()).toMatchObject({ state: 'error', failed: 'check' });
  });

  it('a download that rejects ends as a failed download, once', async () => {
    mod.initAutoUpdater(main);
    updater.emit('update-available', { version: '9.9.9' });
    updater.downloadUpdate = vi.fn(() => Promise.reject(new Error('disk full')));
    mod.downloadUpdate();
    await flush();
    expect(status()).toMatchObject({ state: 'error', failed: 'download' });
    expect(main.sent.filter((s) => s[0] === 'update:error')).toHaveLength(1);
  });

  it('a successful check that resolves after its events changes nothing more', async () => {
    mod.initAutoUpdater(main);
    mod.checkForUpdates({ manual: true });
    updater.emit('update-not-available', { version: '0.11.0' });
    await flush();
    expect(status().state).toBe('up-to-date');
    expect(main.sent.some((s) => s[0] === 'update:error')).toBe(false);
  });
});

describe('main.js: the IPC Settings uses', () => {
  it('updater-status, updater-check (manual) and updater-download answer with the status; supported only when started and not portable', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync('electron/main.js', 'utf8');
    expect(src).toMatch(/ipcMain\.handle\('updater-status', \(\) => _updaterStatus\(\)\)/);
    expect(src).toMatch(/checkForUpdates\(\{ manual: true \}\);\s*return _updaterStatus\(\);/);
    expect(src).toMatch(/downloadUpdate\(\);\s*return _updaterStatus\(\);/);
    expect(src).toMatch(/const supported = !!status\.started && !IS_PORTABLE;/);
    const pre = fs.readFileSync('electron/preload.js', 'utf8');
    expect(pre).toMatch(/updaterStatus: \(\) => ipcRenderer\.invoke\('updater-status'\)/);
  });
});
