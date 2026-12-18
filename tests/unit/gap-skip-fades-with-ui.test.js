/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL VideoPlayer is built on the real index.html controls and toggles `controls-visible` on
 * the real container; i18n.js branches on `typeof window` (notes/CLAUDE.md "Test environments").
 */
// Dave, 2026-12-15: "i think the skip to next action button should probablly dissapear when the rest of the ui does
// too". The plain button (gap skip in button mode) fades with the player's UI when the mouse rests and comes back with
// it; an auto-skip COUNTDOWN stays on screen, since it is about to move the video and its Cancel is the only way to
// stop it. A faded button lets the focus go, so Space cannot skip with nothing on screen.
//
// Asserted with the REAL VideoPlayer (its auto-hide puts `controls-visible` on and off the container), the REAL
// GapSkipEngine, the REAL app.js methods (lifted), and player.css's own fade selector matched against the buttons.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { _setBundlesForTests, t } from '../../renderer/js/i18n.js';
import { eventBus } from '../../renderer/js/event-bus.js';
import { VideoPlayer } from '../../renderer/js/video-player.js';
import { GapSkipEngine } from '../../renderer/js/gap-skip.js';
import { liftAppClass } from './helpers/app-methods.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const INDEX_BODY = /<body[^>]*>([\s\S]*)<\/body>/.exec(fs.readFileSync('renderer/index.html', 'utf8'))[1];
const CSS = fs.readFileSync('renderer/styles/player.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const $ = (id) => document.getElementById(id);

// player.css's own rule: the selector that fades the buttons, and what it sets
const FADE = /([^{}]*\.gap-skip:not\(\.gap-skip--countdown\)\s*>\s*\*)\s*\{([^}]*)\}/.exec(CSS);
const faded = (el) => el.matches(FADE[1].trim());

const ACTIONS = [{ at: 20000, pos: 0 }, { at: 21000, pos: 100 }, { at: 22000, pos: 0 }, { at: 60000, pos: 50 }];
let player, engine, app, video;

function wire(mode) {
  const App = liftAppClass(['_wireGapSkipUI', '_blurFadedGapSkip'], { t, eventBus, showToast: () => null });
  app = new App();
  app.settings = { get: (k) => (k === 'player.gapSkip' ? { mode, threshold: 10000 } : undefined) };
  app._applyFillerSettings = () => {};
  app.gapSkipEngine = new GapSkipEngine({
    videoPlayer: { duration: 60, currentTime: 5, paused: false },
    funscriptEngine: { isLoaded: true, getActions: () => ACTIONS },
  });
  app._wireGapSkipUI();
  engine = app.gapSkipEngine;
  engine._check();                                  // the playhead is in the leading gap: the overlay shows
}

beforeEach(() => {
  vi.useFakeTimers();
  _setBundlesForTests('en', EN, EN);
  eventBus.removeAll('language:changed');
  document.body.innerHTML = INDEX_BODY;
  video = $('video');
  Object.defineProperty(video, 'paused', { value: false, configurable: true });
  player = new VideoPlayer({ videoElement: video, controlsElement: $('controls'), containerElement: $('player-container') });
});
afterEach(() => {
  engine?.stop();
  vi.useRealTimers();
});

const showUi = () => player._showControls();       // what a mouse move does
const restMouse = () => vi.advanceTimersByTime(1600); // the auto-hide's 1.5 s

describe('the skip button fades with the player\'s UI (Dave 2026-12-15)', () => {
  it('player.css fades the buttons (not the overlay, whose entrance animation holds it at opacity 1), with the UI\'s timing', () => {
    expect(FADE).not.toBeNull();
    expect(FADE[2]).toMatch(/opacity:\s*0/);
    expect(FADE[2]).toMatch(/pointer-events:\s*none/);
    expect(FADE[1]).toMatch(/\.player-container:not\(\.controls-visible\)/);
    expect(CSS).toMatch(/\.gap-skip__btn,\s*\.gap-skip__cancel\s*\{[^}]*transition:[^}]*opacity var\(--transition-normal\)/);
  });

  it('button mode: shown with the UI, faded when the mouse rests, back on the next move', () => {
    wire('button');
    const btn = $('gap-skip-btn');
    expect($('gap-skip-overlay').hidden).toBe(false);
    showUi();
    expect(faded(btn)).toBe(false);
    restMouse();
    expect($('player-container').classList.contains('controls-visible')).toBe(false);
    expect(faded(btn)).toBe(true);
    showUi();
    expect(faded(btn)).toBe(false);
  });

  it('paused: the UI stays up, and so does the button', () => {
    wire('button');
    Object.defineProperty(video, 'paused', { value: true, configurable: true });
    showUi();
    restMouse();
    expect(faded($('gap-skip-btn'))).toBe(false);
  });

  it('a countdown (auto skip) stays on screen, button and Cancel, while the UI fades', () => {
    wire('auto');
    expect($('gap-skip-overlay').classList.contains('gap-skip--countdown')).toBe(true);
    showUi();
    restMouse();
    expect($('player-container').classList.contains('controls-visible')).toBe(false);
    expect(faded($('gap-skip-btn'))).toBe(false);
    expect(faded($('gap-skip-cancel'))).toBe(false);
  });

  it('hidden after a countdown, then a plain button: it fades again (the countdown mark is cleared)', () => {
    wire('auto');
    engine.onHideOverlay();
    expect($('gap-skip-overlay').classList.contains('gap-skip--countdown')).toBe(false);
    engine.onShowOverlay({ start: 0, end: 20000 }, null, 'leading');
    showUi();
    restMouse();
    expect(faded($('gap-skip-btn'))).toBe(true);
  });

  it('a faded button lets the focus go (Space must not skip with nothing on screen); a countdown keeps it', () => {
    wire('button');
    $('gap-skip-btn').focus();
    expect(document.activeElement).toBe($('gap-skip-btn'));
    app._blurFadedGapSkip();
    expect(document.activeElement).not.toBe($('gap-skip-btn'));
    engine.stop();
    wire('auto');
    $('gap-skip-btn').focus();
    app._blurFadedGapSkip();
    expect(document.activeElement).toBe($('gap-skip-btn'));
  });

  it('the app calls that when the controls fade', () => {
    const src = fs.readFileSync('renderer/js/app.js', 'utf8');
    const cb = /onControlsVisibilityChanged = \(visible\) => \{([\s\S]*?)\n {4}\};/.exec(src)[1];
    expect(cb).toMatch(/if \(!visible\) this\._blurFadedGapSkip\?\.\(\)/);
  });
});
