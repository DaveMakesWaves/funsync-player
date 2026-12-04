/**
 * @vitest-environment jsdom
 * jsdom on purpose: the Settings panel's Playback tab is built in the
 * document, and settings-panel.js branches on `window` (notes/CLAUDE.md
 * "Test environments").
 */
// Up Next "Close the player" (lr_x3, forum #464, 2026-11-29: "I'd prefer when
// the video reaches the end the video window would close and I'm back in the
// library window ... an option in Settings/Playback/Player?"). Dave: an
// optional setting. A third Up Next choice, so the card is off by
// definition. What runs is REAL: app.js's _closePlayerAtEnd and
// _onPopoutVideoEnded (lifted), the UpNextEngine, the Settings panel's
// Playback tab. Asserted is what the user sees: the player closes (Back, or
// the pop-out window), or it stays.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { liftAppClass } from './helpers/app-methods.js';

const { UpNextEngine } = await import('../../renderer/js/up-next.js');
const { _setBundlesForTests } = await import('../../renderer/js/i18n.js');
const { SettingsPanel } = await import('../../renderer/components/settings-panel.js');

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const PB = EN.settingsPanel.playback;
const WAIT = 1200;

let funsync;
let Lifted;

beforeAll(() => {
  _setBundlesForTests('en', EN, EN);
  funsync = { playerPopoutClose: vi.fn() };
  Lifted = liftAppClass(['_closePlayerAtEnd', '_onPopoutVideoEnded'], {
    CLOSE_AT_END_MS: WAIT,
    window: { get funsync() { return funsync; } },
  });
});

/** An app in the player view with `mode` chosen, the inline video at its end. */
function makeApp(mode, { stack = ['library', 'player'] } = {}) {
  const app = new Lifted();
  const store = new Map([['player.upNext', { mode, countdownSec: 10 }]]);
  app.settings = { get: (k) => store.get(k) };
  app._navStack = [...stack];
  app._videoLoadGen = 7;
  app._playerWindowActive = false;
  app.scriptEditor = { isOpen: false };
  app.videoPlayer = { video: { ended: true, paused: true } };
  app._currentView = () => app._navStack[app._navStack.length - 1];
  app._navigateBack = vi.fn(() => { app._navStack.pop(); });
  app._navigateTo = vi.fn();
  app.upNextEngine = { check: vi.fn(), visible: false, mode };
  app._advanceQueueOnEnded = vi.fn(() => false);
  return app;
}

beforeEach(() => { vi.useFakeTimers(); funsync.playerPopoutClose.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe('at the end of a video, with "Close the player"', () => {
  it('closes the player: Back to where it was opened from, after a short wait', () => {
    const app = makeApp('close', { stack: ['playlists', 'player'] });
    app._closePlayerAtEnd();
    vi.advanceTimersByTime(WAIT - 1);
    expect(app._navigateBack).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(app._navigateBack).toHaveBeenCalledTimes(1);
    expect(app._currentView()).toBe('playlists');
  });

  it('opened with nothing behind it: the library', () => {
    const app = makeApp('close', { stack: ['player'] });
    app._closePlayerAtEnd();
    vi.advanceTimersByTime(WAIT);
    expect(app._navigateTo).toHaveBeenCalledWith('library');
  });

  it('the other choices leave the player alone', () => {
    for (const mode of ['auto', 'off', undefined]) {
      const app = makeApp(mode);
      app._closePlayerAtEnd();
      vi.advanceTimersByTime(WAIT);
      expect(app._navigateBack, String(mode)).not.toHaveBeenCalled();
    }
  });

  it('stays when Play All or the queue loaded the next video meanwhile', () => {
    const app = makeApp('close');
    app._closePlayerAtEnd();
    app._videoLoadGen++;                       // the queue's end handler loaded its next video
    vi.advanceTimersByTime(WAIT);
    expect(app._navigateBack).not.toHaveBeenCalled();
  });

  it('stays with the script editor open, or the video played or seeked again', () => {
    let app = makeApp('close');
    app.scriptEditor.isOpen = true;
    app._closePlayerAtEnd();
    vi.advanceTimersByTime(WAIT);
    expect(app._navigateBack).not.toHaveBeenCalled();

    app = makeApp('close');
    app._closePlayerAtEnd();
    app.videoPlayer.video.ended = false;       // Play pressed, or a seek back
    vi.advanceTimersByTime(WAIT);
    expect(app._navigateBack).not.toHaveBeenCalled();
  });

  it('nothing when the player was already left, or the choice changed meanwhile', () => {
    let app = makeApp('close');
    app._closePlayerAtEnd();
    app._navStack.pop();                       // Back pressed by hand
    vi.advanceTimersByTime(WAIT);
    expect(app._navigateBack).not.toHaveBeenCalled();

    app = makeApp('close');
    app._closePlayerAtEnd();
    app.settings = { get: () => ({ mode: 'auto' }) };
    vi.advanceTimersByTime(WAIT);
    expect(app._navigateBack).not.toHaveBeenCalled();
  });

  it('played in the pop-out window: that window closes; not if it plays again', () => {
    let app = makeApp('close', { stack: ['library'] });   // the main window is on the library
    app._playerWindowActive = true;
    app._playerWinProxy = { paused: true };
    app._onPopoutVideoEnded();                 // the pop-out's end, over IPC
    expect(app._advanceQueueOnEnded).toHaveBeenCalled();  // Play All still gets its turn first
    vi.advanceTimersByTime(WAIT);
    expect(funsync.playerPopoutClose).toHaveBeenCalledTimes(1);
    expect(app._navigateBack).not.toHaveBeenCalled();

    funsync.playerPopoutClose.mockClear();
    app = makeApp('close', { stack: ['library'] });
    app._playerWindowActive = true;
    app._playerWinProxy = { paused: true };
    app._onPopoutVideoEnded();
    app._playerWinProxy.paused = false;        // played again over there
    vi.advanceTimersByTime(WAIT);
    expect(funsync.playerPopoutClose).not.toHaveBeenCalled();
  });
});

describe('the Up Next card', () => {
  it('"Close the player" never shows the card, as Off', () => {
    const clip = { currentTime: 9, duration: 13, paused: false, ended: false };
    const engine = new UpNextEngine({ videoPlayer: clip, funscriptEngine: { isLoaded: false } });
    engine.setPlayContext({ source: 'library', sourceLabel: 'Library', sourceContext: {}, list: ['D:\\a.mp4', 'D:\\b.mp4'], index: 0 });
    engine.setSettings('auto', 10);
    engine.check();
    expect(engine.visible).toBe(true);         // in the last 10 s: the card, with Auto
    engine.setSettings('close', 10);
    expect(engine.visible).toBe(false);
    engine.check();
    expect(engine.visible).toBe(false);
    engine.hide();
  });
});

describe('Settings > Playback > Up Next', () => {
  it('offers "Close the player"; choosing it saves it, hides the countdown and auto-play rows, and says what it does', () => {
    window.funsync = { setSetting: () => {}, onGlobalShortcut: () => {}, setGlobalShortcuts: async () => [] };
    const saved = new Map();
    const settings = { get: (k) => saved.get(k), set: vi.fn((k, v) => saved.set(k, v)), getAll: () => ({}) };
    const panel = new SettingsPanel({ settings });
    panel.onUpNextChanged = vi.fn();
    const tab = panel._buildPlaybackTab();
    document.body.appendChild(tab);
    vi.advanceTimersByTime(1);                 // the tab wires its controls in a zero timeout
    const select = tab.querySelector('#sp-upnext-mode');
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['auto', PB.upNextModeAuto], ['off', PB.upNextModeOff], ['close', PB.upNextModeClose],
    ]);
    const hint = tab.querySelector('#sp-upnext-close-hint');
    expect(hint.textContent).toBe(PB.upNextCloseHint);
    expect(hint.hidden).toBe(true);
    select.value = 'close';
    select.dispatchEvent(new Event('change'));
    expect(saved.get('player.upNext')).toEqual({ mode: 'close', countdownSec: 10 });
    expect(panel.onUpNextChanged).toHaveBeenCalledWith('close', 10);
    expect(tab.querySelector('#sp-upnext-countdown-row').hidden).toBe(true);
    expect(tab.querySelector('#sp-autoplay-on-advance-row').hidden).toBe(true);
    expect(hint.hidden).toBe(false);
    // One explanation at a time (live, 2026-11-29: the card's "with an
    // autoplay countdown" showed above "the player closes").
    expect(tab.querySelector('#sp-upnext-hint').hidden).toBe(true);
    expect(select.getAttribute('aria-describedby')).toBe('sp-upnext-close-hint');
    select.value = 'auto';
    select.dispatchEvent(new Event('change'));
    expect(tab.querySelector('#sp-upnext-countdown-row').hidden).toBe(false);
    expect(hint.hidden).toBe(true);
    expect(tab.querySelector('#sp-upnext-hint').hidden).toBe(false);
    expect(select.getAttribute('aria-describedby')).toBe('sp-upnext-hint');
    tab.remove();
    delete window.funsync;
  });
});
