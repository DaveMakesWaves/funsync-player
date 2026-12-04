/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL Modal, dialog and SettingsPanel are built as DOM,
 * and i18n.js / settings-panel.js branch on `window` (notes/CLAUDE.md
 * "Test environments").
 */
// What's new after an update: the dialog, when it opens, and Settings > Help
// (notes/features/SCOPE-whats-new.md). The dialog, the Modal, the Settings
// panel (with app.js's own options) and app.js's methods are all REAL; only
// main's answers are faked. Asserted is what the user sees and what is saved.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { liftAppClass, liftCtorOptions } from './helpers/app-methods.js';
import { _setBundlesForTests, t } from '../../renderer/js/i18n.js';
import { openWhatsNewModal } from '../../renderer/components/whats-new-modal.js';
import { SettingsPanel, SETTINGS_ELSEWHERE } from '../../renderer/components/settings-panel.js';
import { newsSince, latestNews } from '../../renderer/js/whats-new.js';
import { isTyping } from '../../renderer/js/stop-all-key.js';
import { Modal } from '../../renderer/components/modal.js';

const LOCALES = ['en', 'de', 'es', 'fr', 'ja', 'ko', 'ru', 'zh'];
const bundle = (loc) => JSON.parse(fs.readFileSync(`renderer/locales/${loc}.json`, 'utf8'));
const ITEMS = {};
for (const id of ['one', 'two', 'older', 'moved', 'noOpen']) ITEMS[id] = { title: `${id} title`, text: `${id} text` };
ITEMS.one.text = 'A & B "quoted" text';
const withItems = (b) => ({ ...b, whatsNew: { ...b.whatsNew, items: ITEMS } });
const EN = withItems(bundle('en'));

const ENTRIES = [
  {
    version: '0.12.0',
    highlights: [{ id: 'one' }, { id: 'two' }],
    changed: [{ id: 'moved', elsewhere: 'buttplug' }, { id: 'noOpen', elsewhere: 'videoOptions' }],
  },
  { version: '0.11.0', highlights: [{ id: 'older' }] },
];

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const dialog = () => $('.modal-panel--whats-new');
const button = (text) => $$('.modal-panel button').find((b) => b.textContent.trim() === text);
const key = (target, k) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
// Modal focuses in a frame; a promise chain or two settles around it.
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => requestAnimationFrame(() => r()));
  await new Promise((r) => setTimeout(r, 5));
};

let funsync;
let Lifted;
let appOptions;

beforeAll(() => {
  Lifted = liftAppClass(
    ['_initWhatsNew', '_maybeShowWhatsNew', '_whatsNewWaitsFor', '_whatsNewForHelp', '_openWhatsNew', '_markWhatsNewSeen',
      '_onEnterView'],
    {
      openWhatsNewModal, newsSince, latestNews, isTyping, SETTINGS_ELSEWHERE,
      WHATS_NEW: ENTRIES,
      window: { get funsync() { return funsync; } },
    },
  );
  appOptions = liftCtorOptions('SettingsPanel', { showToast: vi.fn(), t });
});

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  _setBundlesForTests('en', EN, EN);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  funsync = {
    platform: 'win32',
    state: { version: '0.12.0', lastSeen: '0.11.0', pending: true, changed: [] },
    whatsNewGet: vi.fn(async () => ({ ...funsync.state })),
    whatsNewSeen: vi.fn(async () => true),
    openExternal: vi.fn(),
    setSetting: () => {},
    onGlobalShortcut: () => {},
    setGlobalShortcuts: async () => [],
  };
  window.funsync = funsync;
});
afterEach(async () => {
  for (let i = 0; i < 4 && $('.modal-overlay'); i++) { key(document, 'Escape'); await settle(); }
  vi.restoreAllMocks();
});

/** An app with nothing going on. `enterLibrary()` enters the Library as app.js does. */
function makeApp(saved = {}) {
  const app = new Lifted();
  app.saved = { ...saved };
  app.writes = [];
  app.settings = {
    get: (k) => app.saved[k],
    set: (k, v) => { app.saved[k] = v; app.writes.push([k, v]); },
    getAll: () => ({}),
  };
  app.view = 'library';
  app._currentView = () => app.view;
  app._openSettingElsewhere = vi.fn();
  app._orgasmSummaryText = () => ''; // Settings asks for it
  app._syncCaptionOverlay = () => {};
  app._clearMiniplayer = () => {};
  app._getViewEl = () => document.getElementById('app');
  app._refreshCollectionsUI = async () => {};
  app.navBar = { show: () => {}, hide: () => {}, setActive: () => {} };
  app.library = { show: vi.fn() };
  app.videoPlayer = { video: { paused: true } };
  app.enterLibrary = async () => { app._onEnterView('library'); await settle(); };
  return app;
}

/** Start the app: the Library shows, and the news is worked out. */
async function start(app, languageAsked = Promise.resolve()) {
  app._onEnterView('library');
  app.started = app._initWhatsNew(languageAsked);
  await settle();
}

describe('the dialog', () => {
  it('lists what changed, then the highlights, as plain text', async () => {
    await start(makeApp());
    expect($('.modal-title').textContent).toBe("What's new in FunSync 0.12.0");
    expect($$('.whats-new__heading').map((h) => h.textContent)).toEqual(['Changed for you', 'New']);
    expect($$('.whats-new__item').map((i) => i.dataset.item)).toEqual(['moved', 'noOpen', 'one', 'two']);
    expect($('[data-item="one"] .whats-new__item-text').textContent).toBe(ITEMS.one.text);
  });

  it('one release links to its own notes and stays open', async () => {
    await start(makeApp());
    button('Full release notes').click();
    expect(funsync.openExternal).toHaveBeenCalledWith('https://github.com/DaveMakesWaves/funsync-player/releases/tag/v0.12.0');
    expect(dialog()).toBeTruthy();
  });

  it('skipped versions name each release and link to the list', async () => {
    funsync.state.lastSeen = '0.10.0';
    await start(makeApp());
    expect($$('.whats-new__heading').map((h) => h.textContent))
      .toEqual(['Changed for you', 'New in 0.12.0', 'New in 0.11.0']);
    button('All release notes').click();
    expect(funsync.openExternal).toHaveBeenCalledWith('https://github.com/DaveMakesWaves/funsync-player/releases');
  });

  it('starts on the list, so a stray Space or Enter presses nothing', async () => {
    await start(makeApp());
    const list = $('.whats-new__list');
    expect(document.activeElement).toBe(list);
    expect(list.matches('button, input, a, [role="button"]')).toBe(false);
    expect(list.closest('button, label, a')).toBeNull();
  });

  it.each([
    ['Done', () => button('Done').click()],
    ['the X', () => $('.modal-close-btn').click()],
    ['Escape', () => key(document, 'Escape')],
    ['the backdrop', () => $('.modal-overlay').click()],
  ])('%s closes it, counts as seen once and changes no setting', async (_name, leave) => {
    const app = makeApp();
    await start(app);
    expect(funsync.whatsNewSeen).not.toHaveBeenCalled();
    leave();
    await settle();
    expect(dialog()).toBeNull();
    expect(funsync.whatsNewSeen).toHaveBeenCalledTimes(1);
    expect(app.writes).toEqual([]);
    await app.enterLibrary();
    expect(dialog()).toBeNull();
    expect(funsync.whatsNewSeen).toHaveBeenCalledTimes(1);
  });

  it('the checkbox saves at once, both ways', async () => {
    const app = makeApp({ 'player.showWhatsNew': true });
    await start(app);
    const box = $('.whats-new__check input');
    expect(box.closest('label').textContent).toBe("Don't show this after updates");
    expect(box.checked).toBe(false);
    box.click();
    expect(app.saved['player.showWhatsNew']).toBe(false);
    box.click();
    expect(app.saved['player.showWhatsNew']).toBe(true);
  });

  it('Open closes it first, then goes there; no Open where the app cannot go', async () => {
    const app = makeApp();
    let dialogsThen = null;
    app._openSettingElsewhere = vi.fn(() => { dialogsThen = $$('.modal-overlay').length; });
    await start(app);
    expect($('[data-item="noOpen"] button')).toBeNull();
    $('[data-item="moved"] button').click();
    await settle();
    expect(app._openSettingElsewhere).toHaveBeenCalledWith('buttplug');
    expect(dialogsThen).toBe(0);
    expect(funsync.whatsNewSeen).toHaveBeenCalledTimes(1);
  });

  it.each(LOCALES)('every word is there in %s', async (loc) => {
    const b = withItems(bundle(loc));
    _setBundlesForTests(loc, b, EN);
    funsync.state.lastSeen = '0.10.0';
    await start(makeApp());
    expect($('.modal-title').textContent).toBe(b.whatsNew.title.replace('{version}', '0.12.0'));
    expect($$('.whats-new__heading')[1].textContent).toBe(b.whatsNew.newInHeading.replace('{version}', '0.12.0'));
    expect(dialog().textContent).toContain(b.whatsNew.dontShow);
    expect(dialog().textContent).not.toMatch(/whatsNew\.|[{}]/);
  });
});

describe('when it opens', () => {
  it('nothing pending: nothing opens and nothing is saved', async () => {
    funsync.state.pending = false;
    await start(makeApp());
    expect(funsync.whatsNewGet).toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(funsync.whatsNewSeen).not.toHaveBeenCalled();
  });

  it('no news for this version: seen, nothing opens', async () => {
    funsync.state = { version: '0.12.5', lastSeen: '0.12.0', pending: true, changed: [] };
    await start(makeApp());
    expect(dialog()).toBeNull();
    expect(funsync.whatsNewSeen).toHaveBeenCalledTimes(1);
  });

  it('turned off: seen, nothing opens, and turning it back on brings up nothing old', async () => {
    const app = makeApp({ 'player.showWhatsNew': false });
    await start(app);
    expect(dialog()).toBeNull();
    expect(funsync.whatsNewSeen).toHaveBeenCalledTimes(1);
    app.saved['player.showWhatsNew'] = true;
    await app.enterLibrary();
    expect(dialog()).toBeNull();
  });

  it('turned off while a video plays: seen at once, not at the next quiet moment', async () => {
    const app = makeApp({ 'player.showWhatsNew': false });
    app.videoPlayer.video.paused = false;
    await start(app);
    expect(funsync.whatsNewSeen).toHaveBeenCalledTimes(1);
  });

  it('after the language question has closed, never on top of it', async () => {
    const asked = Modal.open({ title: 'Choose your language' });
    await start(makeApp(), asked);
    expect($$('.modal-overlay')).toHaveLength(1);
    expect(dialog()).toBeNull();
    key(document, 'Escape');
    await settle();
    expect(dialog()).toBeTruthy();
    expect($$('.modal-overlay')).toHaveLength(1);
  });

  it('a language question that fails does not stop it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await start(makeApp(), Promise.reject(new Error('no')));
    expect(dialog()).toBeTruthy();
  });

  it('only once the Library has been shown', async () => {
    const app = makeApp();
    let showLibrary;
    app._refreshCollectionsUI = () => new Promise((r) => { showLibrary = r; });
    await start(app);
    expect(dialog()).toBeNull();
    showLibrary();
    await settle();
    expect(app.library.show).toHaveBeenCalled();
    expect(dialog()).toBeTruthy();
  });

  it('main failing to answer opens nothing and throws nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    funsync.whatsNewGet = async () => { throw new Error('no handler'); };
    const app = makeApp();
    await start(app);
    await expect(app.started).resolves.toBeUndefined();
    expect(dialog()).toBeNull();
  });

  it('a failed save does not open it again in this session', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    funsync.whatsNewSeen = vi.fn(async () => { throw new Error('gone'); });
    const app = makeApp();
    await start(app);
    button('Done').click();
    await settle();
    await app.enterLibrary();
    expect(dialog()).toBeNull();
  });

  // Each of these on its own keeps it waiting. Once it is over, the next
  // visit to the Library opens it.
  const prop = (name, on, off) => (app) => { app[name] = on; return () => { app[name] = off; }; };
  it.each([
    ['another view', prop('view', 'playlists', 'library')],
    ['fullscreen', () => {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: document.getElementById('app') });
      return () => { delete document.fullscreenElement; };
    }],
    ['another dialog', () => { Modal.open({ title: 'Other' }); return () => key(document, 'Escape'); }],
    ['Devices', prop('connectionPanel', { _visible: true }, { _visible: false })],
    ['the EroScripts panel', prop('eroscriptsPanel', { _visible: true }, { _visible: false })],
    ['typing in a search box', () => {
      const input = document.createElement('input');
      input.type = 'search';
      document.body.appendChild(input);
      input.focus();
      return () => input.remove();
    }],
    ['the script editor', prop('scriptEditor', { isOpen: true }, { isOpen: false })],
    ['a playing video, the mini player too', prop('videoPlayer', { video: { paused: false } }, { video: { paused: true } })],
    ['the player window', prop('_playerWindowActive', true, false)],
    ['the phone', prop('_remoteActive', true, false)],
    ['a headset', prop('_vrPlayerRef', {}, null)],
    ['a phone or headset session', prop('sessionTracker', { getSession: () => ({}) }, { getSession: () => null })],
    ['the script player', prop('scriptPlayer', { active: true }, { active: false })],
    ['X', prop('orgasmSwitch', { active: true }, { active: false })],
    ['Z', prop('_edgeActive', true, false)],
    ['the pattern Z plays', prop('_edgePatternOn', true, false)],
    ['a pattern Test', prop('_fillerTest', { running: true }, { running: false })],
    ['a Handy Test', prop('_handyTest', {}, null)],
    ['the sync test', prop('_btSyncTestRunning', () => true, () => false)],
    ['an Audience room', prop('audienceBridge', { roomActive: true }, { roomActive: false })],
  ])('waits for: %s', async (_name, block) => {
    const app = makeApp();
    const over = block(app);
    await start(app);
    expect(dialog()).toBeNull();
    expect(funsync.whatsNewSeen).not.toHaveBeenCalled();
    over();
    await settle();
    expect(dialog()).toBeNull();
    await app.enterLibrary();
    expect(dialog()).toBeTruthy();
  });
});

describe('Settings > Help > What\'s new', () => {
  async function openSettings(app) {
    const panel = new SettingsPanel({ ...appOptions.call(app), settings: app.settings });
    panel.show();
    await settle();
  }

  it('opens the newest news once Settings has closed, even when turned off and already seen', async () => {
    funsync.state = { version: '0.12.0', lastSeen: '0.12.0', pending: false, changed: [] };
    const app = makeApp({ 'player.showWhatsNew': false });
    await start(app);
    await openSettings(app);
    expect($('#sp-whats-new-auto').checked).toBe(false);
    $('#sp-whats-new-open').click();
    await settle();
    expect($$('.modal-overlay')).toHaveLength(1);
    expect($$('.whats-new__item').map((i) => i.dataset.item)).toEqual(['moved', 'noOpen', 'one', 'two']);
    expect($('.whats-new__check input').checked).toBe(true);
    button('Done').click();
    await settle();
    expect(funsync.whatsNewSeen).not.toHaveBeenCalled();
  });

  it('opening news that was still waiting counts as seen', async () => {
    const app = makeApp();
    app.videoPlayer.video.paused = false;
    await start(app);
    expect(dialog()).toBeNull();
    await openSettings(app);
    $('#sp-whats-new-open').click();
    await settle();
    expect(dialog()).toBeTruthy();
    button('Done').click();
    await settle();
    expect(funsync.whatsNewSeen).toHaveBeenCalledTimes(1);
  });

  it('Show after updates is in Help, on by default, and saves both ways', async () => {
    funsync.state.pending = false;
    const app = makeApp();
    await start(app);
    await openSettings(app);
    const auto = $('#sp-whats-new-auto');
    expect(auto.closest('[role="tabpanel"]').id).toBe('settings-tabpanel-help');
    expect(auto.checked).toBe(true);
    auto.click();
    expect(app.saved['player.showWhatsNew']).toBe(false);
    auto.click();
    expect(app.saved['player.showWhatsNew']).toBe(true);
  });

  it('is not there while there is nothing to show', async () => {
    funsync.state = { version: '0.1.0', lastSeen: '0.1.0', pending: false, changed: [] };
    const app = makeApp();
    await start(app);
    await openSettings(app);
    expect($('#sp-sec-about')).toBeTruthy();
    expect($('#sp-sec-whatsnew')).toBeNull();
  });

  it('failing to look for news leaves out only its own section: Settings still opens whole', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = makeApp();
    app._whatsNewForHelp = () => { throw new Error('broken'); };
    await openSettings(app);
    expect($('#sp-sec-whatsnew')).toBeNull();
    expect($('#sp-sec-about')).toBeTruthy();
    expect($('#sp-upnext-mode')).toBeTruthy();
    expect($('.settings-panel__done-btn')).toBeTruthy();
  });

  // settings-panel-search.test.js checks the sections it finds built, and
  // this one is not built there.
  it('has search words in every language', () => {
    for (const loc of LOCALES) {
      expect(bundle(loc).settingsPanel.search.aliases.whatsnew, loc).toBeTruthy();
    }
  });
});
