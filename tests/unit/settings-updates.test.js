/**
 * @vitest-environment jsdom
 * jsdom: the section is real DOM (buttons, focus); settings-panel.js and
 * i18n.js branch on `typeof window` (notes/CLAUDE.md "Test environments").
 */
// Settings > Help > Updates (forum #485, Mruno69o: "it would be nice to be
// able to update the app within the menu system"): see where the update
// stands, Check, Download, Restart Now, and the releases page for a portable
// build.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import fs from 'node:fs';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { updateStatusView, UpdatesSettingsBlock, RELEASES_URL } from '../../renderer/components/settings-updates.js';
import { SettingsPanel } from '../../renderer/components/settings-panel.js';
import { showUpdateAvailableToast } from '../../renderer/js/update-toasts.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const U = EN.settingsPanel.updates;
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => vars[k]);

const tick = () => new Promise((r) => setTimeout(r, 0));
const $ = (s) => document.querySelector(s);
const visible = (root) => [...root.querySelectorAll('button')].filter((b) => !b.hidden).map((b) => b.id);

const ok = (over = {}) => ({ supported: true, reason: null, current: '0.11.0', state: 'idle', version: null, percent: null, failed: null, ...over });

/** The preload API as the section uses it; `status` is what main answers. */
function fakeApi(start) {
  const api = {
    status: start,
    listeners: [],
    updaterStatus: vi.fn(async () => api.status),
    updaterCheck: vi.fn(async () => { api.status = { ...api.status, state: 'checking' }; return api.status; }),
    updaterDownload: vi.fn(async () => { api.status = { ...api.status, state: 'downloading', percent: 0 }; return api.status; }),
    updaterInstall: vi.fn(),
    openExternal: vi.fn(),
    onUpdateEvent: vi.fn((cb) => { api.listeners.push(cb); return () => { api.listeners = api.listeners.filter((l) => l !== cb); }; }),
    emit(channel, next) { api.status = next; for (const l of [...api.listeners]) l(channel, {}); },
  };
  return api;
}

beforeEach(() => {
  document.body.innerHTML = '';
  _setBundlesForTests('en', EN, EN);
});
afterAll(() => _setBundlesForTests('en', EN, EN));

describe('updateStatusView: what each state shows', () => {
  it('every state', () => {
    expect(updateStatusView(ok())).toEqual({ text: U.idle, show: ['check'] });
    expect(updateStatusView(ok({ state: 'checking' }))).toEqual({ text: U.checking, show: ['check'], waiting: true });
    expect(updateStatusView(ok({ state: 'up-to-date', version: '0.11.0' }))).toEqual({ text: fill(U.upToDate, { version: '0.11.0' }), show: ['check'] });
    expect(updateStatusView(ok({ state: 'available', version: '0.12.0' }))).toEqual({ text: fill(U.available, { version: '0.12.0' }), show: ['download'] });
    expect(updateStatusView(ok({ state: 'downloading', percent: 41.6 }))).toEqual({ text: fill(U.downloading, { percent: 42 }), show: [] });
    expect(updateStatusView(ok({ state: 'downloaded', version: '0.12.0' }))).toEqual({ text: fill(U.ready, { version: '0.12.0' }), show: ['install'] });
    expect(updateStatusView(ok({ state: 'error', failed: 'check' }))).toEqual({ text: U.checkFailed, show: ['check', 'releases'] });
    expect(updateStatusView(ok({ state: 'error', failed: 'download', version: '0.12.0' }))).toEqual({ text: U.downloadFailed, show: ['download', 'releases'] });
  });

  it('a portable build: the releases page; a dev run (or no answer): nothing to press', () => {
    expect(updateStatusView({ supported: false, reason: 'portable' })).toEqual({ text: U.portable, show: ['releases'] });
    expect(updateStatusView({ supported: false, reason: 'dev' })).toEqual({ text: U.devBuild, show: [] });
    expect(updateStatusView(null)).toEqual({ text: U.devBuild, show: [] });
  });

  it('up to date names the running version', () => {
    expect(updateStatusView(ok({ state: 'up-to-date', version: '0.11.0', current: '0.11.1' })).text).toBe(fill(U.upToDate, { version: '0.11.1' }));
  });
});

describe('UpdatesSettingsBlock', () => {
  it('asks main when it is built and shows the answer (an update found at start)', async () => {
    const api = fakeApi(ok({ state: 'available', version: '0.12.0' }));
    const block = new UpdatesSettingsBlock({ api });
    document.body.appendChild(block.el);
    expect(block.el.id).toBe('sp-sec-updates');
    expect($('#sp-update-status').textContent).toBe(''); // nothing before main answers
    await tick();
    expect(api.updaterStatus).toHaveBeenCalledTimes(1);
    expect($('#sp-update-status').textContent).toBe(fill(U.available, { version: '0.12.0' }));
    expect(visible(block.el)).toEqual(['sp-update-download']);
    expect(block.el.querySelector('.settings-panel__hint:not(#sp-update-status)').hidden).toBe(false);
    block.destroy();
  });

  it('Check: "checking" at once with Check held, then the answer from the event', async () => {
    const api = fakeApi(ok({ state: 'up-to-date', version: '0.11.0' }));
    const block = new UpdatesSettingsBlock({ api });
    document.body.appendChild(block.el);
    await tick();
    const check = $('#sp-update-check');
    check.click();
    await tick();
    expect(api.updaterCheck).toHaveBeenCalledTimes(1);
    expect($('#sp-update-status').textContent).toBe(U.checking);
    expect(check.getAttribute('aria-disabled')).toBe('true');
    check.click(); // held: no second check
    await tick();
    expect(api.updaterCheck).toHaveBeenCalledTimes(1);
    api.emit('update:available', ok({ state: 'available', version: '0.12.0' }));
    await tick();
    expect($('#sp-update-status').textContent).toBe(fill(U.available, { version: '0.12.0' }));
    expect(check.hasAttribute('aria-disabled')).toBe(false);
    block.destroy();
  });

  it('Download: progress from the events, then Restart Now, which installs through onRestart', async () => {
    const api = fakeApi(ok({ state: 'available', version: '0.12.0' }));
    const onRestart = vi.fn();
    const block = new UpdatesSettingsBlock({ api, onRestart });
    document.body.appendChild(block.el);
    await tick();
    const dl = $('#sp-update-download');
    dl.focus();
    dl.click();
    await tick();
    expect(api.updaterDownload).toHaveBeenCalledTimes(1);
    expect($('#sp-update-status').textContent).toBe(fill(U.downloading, { percent: 0 }));
    // The pressed button went: the keyboard stays in the section.
    expect(dl.hidden).toBe(true);
    expect(document.activeElement).toBe($('#sp-update-status'));
    api.emit('update:download-progress', ok({ state: 'downloading', version: '0.12.0', percent: 63 }));
    await tick();
    expect($('#sp-update-status').textContent).toBe(fill(U.downloading, { percent: 63 }));
    api.emit('update:downloaded', ok({ state: 'downloaded', version: '0.12.0', percent: 100 }));
    await tick();
    expect(visible(block.el)).toEqual(['sp-update-install']);
    $('#sp-update-install').click();
    expect(onRestart).toHaveBeenCalledTimes(1);
    block.destroy();
  });

  it('a portable build: the releases page opens in the browser', async () => {
    const api = fakeApi({ supported: false, reason: 'portable', current: '0.11.0', state: 'idle' });
    const block = new UpdatesSettingsBlock({ api });
    document.body.appendChild(block.el);
    await tick();
    expect($('#sp-update-status').textContent).toBe(U.portable);
    expect(visible(block.el)).toEqual(['sp-update-releases']);
    // "Looks for a new version each time it starts" is not true of it.
    expect(block.el.querySelector('.settings-panel__hint:not(#sp-update-status)').hidden).toBe(true);
    $('#sp-update-releases').click();
    expect(api.openExternal).toHaveBeenCalledWith(RELEASES_URL);
    expect(RELEASES_URL).toBe('https://github.com/DaveMakesWaves/funsync-player/releases/latest');
    block.destroy();
  });

  it('destroy stops listening; a late answer is dropped', async () => {
    const api = fakeApi(ok({ state: 'up-to-date', version: '0.11.0' }));
    const block = new UpdatesSettingsBlock({ api });
    document.body.appendChild(block.el);
    await tick();
    expect(api.listeners).toHaveLength(1);
    block.destroy();
    expect(api.listeners).toHaveLength(0);
    const before = $('#sp-update-status').textContent;
    await block.refresh();
    expect($('#sp-update-status').textContent).toBe(before);
  });

  it('the newest question wins: an older answer arriving after a newer one is dropped', async () => {
    let releaseOld;
    const api = fakeApi(ok({ state: 'up-to-date', version: '0.11.0' }));
    const block = new UpdatesSettingsBlock({ api });
    document.body.appendChild(block.el);
    await tick();
    api.updaterStatus = vi.fn(() => new Promise((r) => { releaseOld = () => r(ok({ state: 'up-to-date', version: '0.11.0' })); }));
    const old = block.refresh();
    api.status = ok({ state: 'downloaded', version: '0.12.0' });
    api.updaterStatus = vi.fn(async () => api.status);
    await block.refresh();
    releaseOld();
    await old;
    expect($('#sp-update-status').textContent).toBe(fill(U.ready, { version: '0.12.0' }));
    block.destroy();
  });

  it('no update toast over Settings: held while the section exists, back when it goes; gone for good once Download is pressed', async () => {
    document.body.innerHTML = '<div id="toast-container"></div>';
    const up = () => document.querySelectorAll('#toast-container .toast:not(.toast--out)').length;
    showUpdateAvailableToast({ version: '0.12.0' }, {});
    expect(up()).toBe(1);
    const api = fakeApi(ok({ state: 'available', version: '0.12.0' }));
    let block = new UpdatesSettingsBlock({ api });
    await tick();
    expect(up()).toBe(0);
    block.destroy();
    expect(up()).toBe(1);
    // Settings again, and Download pressed there this time.
    block = new UpdatesSettingsBlock({ api });
    document.body.appendChild(block.el);
    await tick();
    $('#sp-update-download').click();
    await tick();
    block.destroy();
    expect(up()).toBe(0);
  });

  it('no updater API at all (an old preload): says so, never throws', async () => {
    const block = new UpdatesSettingsBlock({ api: {} });
    document.body.appendChild(block.el);
    await tick();
    expect(visible(block.el)).toEqual([]);
    block.destroy();
  });
});

describe('Settings > Help has Updates, between What\'s new / Logs and About', () => {
  let showing = null;
  afterEach(async () => {
    $('.settings-panel__done-btn')?.click();
    await showing;
    showing = null;
  });

  it('placed in Help, answers from main, and its listener ends with Settings', async () => {
    const api = fakeApi(ok({ state: 'up-to-date', version: '0.11.0' }));
    window.funsync = { setSetting: () => {}, onGlobalShortcut: () => {}, setGlobalShortcuts: async () => [], ...api };
    const values = { 'player.language': 'en' };
    const panel = new SettingsPanel({ settings: { get: (k) => values[k], set: (k, v) => { values[k] = v; }, getAll: () => ({}) } });
    showing = panel.show();
    await tick();
    await tick();
    const help = $('#settings-tabpanel-help');
    const ids = [...help.querySelectorAll(':scope > .settings-panel__section')].map((s) => s.id);
    expect(ids.indexOf('sp-sec-updates')).toBe(ids.indexOf('sp-sec-about') - 1);
    expect(ids.indexOf('sp-sec-updates')).toBeGreaterThan(ids.indexOf('sp-sec-logs'));
    expect($('#sp-update-status').textContent).toBe(fill(U.upToDate, { version: '0.11.0' }));
    expect(api.listeners).toHaveLength(1);
    $('.settings-panel__done-btn').click();
    await showing;
    showing = null;
    expect(api.listeners).toHaveLength(0);
  });

  it('Restart Now closes Settings first, then installs', async () => {
    const api = fakeApi(ok({ state: 'downloaded', version: '0.12.0' }));
    window.funsync = { setSetting: () => {}, onGlobalShortcut: () => {}, setGlobalShortcuts: async () => [], ...api };
    const values = { 'player.language': 'en' };
    const panel = new SettingsPanel({ settings: { get: (k) => values[k], set: (k, v) => { values[k] = v; }, getAll: () => ({}) } });
    showing = panel.show();
    await tick();
    await tick();
    $('#sp-update-install').click();
    await showing;
    showing = null;
    expect($('#sp-sec-updates')).toBeNull();
    await tick();
    expect(api.updaterInstall).toHaveBeenCalledTimes(1);
  });
});
