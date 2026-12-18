/**
 * @vitest-environment jsdom
 * jsdom: the phone's player is DOM (the tile, the canvas, the keep-awake video); i18n branches on `typeof window`
 * (notes/CLAUDE.md "Test environments").
 */
// Dave, 2026-12-15: "i cant see the audio visuliser on web remote, i want it there so that the screen doesnt go off
// during playback". An audio file on the phone showed a black box and the screen went off part way through. Now the
// desktop's own visualiser (a byte copy of renderer/js/audio-visualiser.js) shows over the box, a control-bar button
// steps through its styles, and keep-awake.js holds the screen on while it plays: the Screen Wake Lock API where the
// browser allows it (a secure page), otherwise a tiny looping silent video (a playing video keeps a phone's screen on).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { isAudioName, attachAudioTile, buildAudioVizButton, VIZ_STYLE_KEY } from '../../backend/web-remote/audio-tile.js';
import { createKeepAwake } from '../../backend/web-remote/keep-awake.js';
import { _setBundlesForTests } from '../../backend/web-remote/i18n.js';
import { _resetSharedContextForTests } from '../../backend/web-remote/audio-visualiser.js';
import { isAudioPath } from '../../renderer/js/video-load-check.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const lf = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

describe('the phone uses the desktop\'s own visualiser', () => {
  it('backend/web-remote/audio-visualiser.js is the same file as renderer/js/audio-visualiser.js (change one, change both)', () => {
    expect(lf('backend/web-remote/audio-visualiser.js')).toBe(lf('renderer/js/audio-visualiser.js'));
  });

  it('audio files are the desktop\'s audio files', () => {
    for (const n of ['a.mp3', 'b.M4A', 'c.wav', 'd.ogg', 'e.oga', 'f.flac', 'g.aac', 'h.opus', 'i.wma', 'v.mp4', 'v.mkv', 'x', 'C:/a/b.m4a']) {
      expect(isAudioName(n), n).toBe(isAudioPath(n));
    }
  });
});

// ---------- the tile ----------
let wrap, video, st, store, analysers, rafQueue, win, timers;
function fakeWin({ secure = false, wakeLock = null } = {}) {
  timers = [];
  return {
    navigator: wakeLock ? { wakeLock } : {},
    isSecureContext: secure,
    localStorage: store,
    setInterval: (f, ms) => { timers.push({ f, ms }); return timers.length; },
    clearInterval: vi.fn(),
  };
}
function env({ tap = true } = {}) {
  analysers = [];
  rafQueue = [];
  class AC {
    constructor() { this.state = 'running'; this.sampleRate = 48000; }
    createAnalyser() { const a = { fftSize: 2048, get frequencyBinCount() { return 1024; }, context: this, getByteFrequencyData: vi.fn(), getFloatTimeDomainData: vi.fn() }; analysers.push(a); return a; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    resume() { return Promise.resolve(); }
    suspend() { return Promise.resolve(); }
  }
  if (tap) video.captureStream = vi.fn(() => { const tr = { stop() {} }; return { getAudioTracks: () => [tr], getTracks: () => [tr] }; });
  else delete video.captureStream;
  return {
    AudioContext: AC,
    raf: (f) => { rafQueue.push(f); return rafQueue.length; },
    caf: vi.fn(),
    setTimeout: () => 0,
    clearTimeout: vi.fn(),
    getComputedStyle: () => ({ getPropertyValue: (k) => ({ '--accent': '#e94560', '--novideo-bg': '#24242c' }[k] || '') }),
    now: () => st.now,
    reducedMotion: false,
  };
}
const play = () => { st.paused = false; video.dispatchEvent(new Event('playing')); };
const pause = () => { st.paused = true; video.dispatchEvent(new Event('pause')); };

beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  _resetSharedContextForTests();
  document.body.innerHTML = '<div class="player__video-wrap"><video class="player__video"></video></div>';
  wrap = document.querySelector('.player__video-wrap');
  video = document.querySelector('video');
  st = { paused: true, now: 1000 };
  Object.defineProperty(video, 'paused', { get: () => st.paused, configurable: true });
  Object.defineProperty(video, 'ended', { get: () => false, configurable: true });
  const m = new Map();
  store = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _m: m };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } }));
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  Object.defineProperty(HTMLCanvasElement.prototype, 'clientWidth', { get: () => 360, configurable: true });
  Object.defineProperty(HTMLCanvasElement.prototype, 'clientHeight', { get: () => 203, configurable: true });
  win = fakeWin();
});
afterEach(() => {
  vi.restoreAllMocks();
  delete HTMLCanvasElement.prototype.clientWidth;
  delete HTMLCanvasElement.prototype.clientHeight;
});

describe('the audio tile on the phone\'s player', () => {
  it('sits over the black box, right after the video (under the controls), with the visualiser\'s canvas', () => {
    const ctl = attachAudioTile(wrap, video, { env: env(), storage: store, win });
    expect(video.nextElementSibling).toBe(ctl.tile);
    expect(ctl.tile.className).toContain('player__audio-tile');
    expect(ctl.tile.querySelector('canvas.player__audio-viz')).not.toBeNull();
  });

  it('starts on the style saved on the phone, and each press of the button steps to the next one and saves it', () => {
    store.setItem(VIZ_STYLE_KEY, 'wave');
    const ctl = attachAudioTile(wrap, video, { env: env(), storage: store, win });
    expect(ctl.style).toBe('wave');
    expect(ctl.viz.style).toBe('wave');
    const btn = buildAudioVizButton(ctl);
    expect(btn.hidden).toBe(false);
    expect(btn.getAttribute('aria-label')).toBe(`${EN.player.audioViz.menu}: ${EN.player.audioViz.wave}`);
    btn.click();
    expect(ctl.viz.style).toBe('spiral');
    expect(ctl.tile.classList.contains('player__audio-tile--spiral')).toBe(true);
    expect(store.getItem(VIZ_STYLE_KEY)).toBe('spiral');
    expect(btn.getAttribute('aria-label')).toBe(`${EN.player.audioViz.menu}: ${EN.player.audioViz.spiral}`);
    btn.click();
    expect(ctl.viz.style).toBe('strip');
    expect(ctl.tile.classList.contains('player__audio-tile--spiral')).toBe(false);
  });

  it('the audio cannot be read (an iPhone): the spiral, which needs no audio, still turns; no style button', () => {
    store.setItem(VIZ_STYLE_KEY, 'spectrum');
    const ctl = attachAudioTile(wrap, video, { env: env({ tap: false }), storage: store, win });
    expect(ctl.viz.canTap).toBe(false);
    expect(ctl.viz.supported).toBe(true);
    expect(ctl.style).toBe('spiral');
    expect(buildAudioVizButton(ctl).hidden).toBe(true);
    play();
    const a0 = ctl.viz._angle;
    for (let i = 0; i < 30 && rafQueue.length; i++) { st.now += 50; rafQueue.shift()(); }
    expect(ctl.viz._angle).toBeGreaterThan(a0);               // turning
  });

  it('the browser\'s own controls chosen: nothing over the video (it would hide them), the screen still kept on', async () => {
    const ctl = attachAudioTile(wrap, video, { overlay: false, env: env(), storage: store, win });
    expect(ctl.tile).toBeNull();
    expect(wrap.querySelector('.player__audio-tile')).toBeNull();
    play();
    await Promise.resolve();
    expect(wrap.querySelector('video.player__keep-awake')).not.toBeNull();
  });

  it('taps go through the tile to the video (the controls show and hide, double-tap skips, as on a video)', () => {
    const css = fs.readFileSync('backend/web-remote/style.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.player__audio-tile\s*\{[^}]*pointer-events:\s*none/);
    expect(css).toMatch(/\.player__keep-awake\s*\{[^}]*pointer-events:\s*none/);
  });

  // Test run 2026-12-18 T9: in portrait the box is ~220 px tall and the loudness strip ran under the seek bar and
  // the end time. The middle styles sit above the control bar there (seek row + buttons: 22 + 32 + 2 + 44 + 6 px);
  // the spiral still fills the box. Checked live on a 390 x 844 window as well.
  it('portrait: the middle styles sit above the control bar; the spiral fills the box', () => {
    const css = fs.readFileSync('backend/web-remote/style.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const portrait = css.match(/@media \(orientation: portrait\)\s*\{\s*\.player__audio-tile:not\(\.player__audio-tile--spiral\)\s*\{([^}]*)\}/);
    expect(portrait).not.toBeNull();
    const pad = Number(portrait[1].match(/padding-bottom:\s*(\d+)px/)?.[1]);
    const bar = css.match(/\.pcx__bar\s*\{([^}]*)\}/)[1];
    const [top, , bottom] = bar.match(/padding:\s*(\d+)px\s+(\d+)px\s+(\d+)px/).slice(1).map(Number);
    expect(pad).toBeGreaterThanOrEqual(top + 32 + 2 + 44 + bottom);
    expect(portrait[1]).toMatch(/box-sizing:\s*border-box/);
  });

  it('keeps the screen on while it plays, lets go when paused', async () => {
    const ctl = attachAudioTile(wrap, video, { env: env(), storage: store, win });
    play();
    await Promise.resolve(); await Promise.resolve();
    const kv = ctl.tile.querySelector('video.player__keep-awake');
    expect(kv).not.toBeNull();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    expect(ctl.keepAwake.mode).toBe('video');
    pause();
    expect(ctl.keepAwake.mode).toBe('none');
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  });

  it('let go when the player is gone (the phone moved on)', () => {
    const ctl = attachAudioTile(wrap, video, { env: env(), storage: store, win });
    const destroy = vi.spyOn(ctl, 'destroy');
    wrap.remove();
    timers[0].f();
    expect(destroy).toHaveBeenCalled();
  });
});

describe('keep-awake', () => {
  it('a secure page with the Wake Lock API: a screen wake lock, released on stop, taken again when the page is back', async () => {
    const sentinels = [];
    const wakeLock = { request: vi.fn(async (type) => { const s = { type, release: vi.fn(), addEventListener() {} }; sentinels.push(s); return s; }) };
    const ka = createKeepAwake({ host: wrap, win: fakeWin({ secure: true, wakeLock }), doc: document });
    expect(await ka.start()).toBe('wakelock');
    expect(wakeLock.request).toHaveBeenCalledWith('screen');
    expect(wrap.querySelector('.player__keep-awake')).toBeNull();      // no video needed
    ka.stop();
    expect(sentinels[0].release).toHaveBeenCalled();
    await ka.start();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(wakeLock.request.mock.calls.length).toBeGreaterThanOrEqual(2);
    ka.destroy();
  });

  it('the web remote over plain http (not a secure page): the Wake Lock API is not used, the looping video is', async () => {
    const wakeLock = { request: vi.fn() };
    const ka = createKeepAwake({ host: wrap, win: fakeWin({ secure: false, wakeLock }), doc: document });
    expect(await ka.start()).toBe('video');
    expect(wakeLock.request).not.toHaveBeenCalled();
    const v = wrap.querySelector('video.player__keep-awake');
    expect(v.muted).toBe(true);
    expect(v.loop).toBe(true);
    expect(v.hasAttribute('playsinline')).toBe(true);
    expect(v.getAttribute('src')).toBe('keep-awake.mp4');
    ka.destroy();
    expect(wrap.querySelector('video.player__keep-awake')).toBeNull();
  });

  it('a refused wake lock falls back to the video', async () => {
    const wakeLock = { request: vi.fn(async () => { throw new Error('NotAllowedError'); }) };
    const ka = createKeepAwake({ host: wrap, win: fakeWin({ secure: true, wakeLock }), doc: document });
    expect(await ka.start()).toBe('video');
    ka.destroy();
  });

  it('keep-awake.mp4 is there, tiny, and a real MP4', () => {
    const buf = fs.readFileSync('backend/web-remote/keep-awake.mp4');
    expect(buf.length).toBeLessThan(10 * 1024);
    expect(buf.subarray(4, 8).toString('latin1')).toBe('ftyp');
  });
});

describe('the phone app uses it', () => {
  it('an audio file\'s player attaches the tile (or only the keep-awake with the browser\'s controls), and the bar gets the style button', () => {
    const app = fs.readFileSync('backend/web-remote/app.js', 'utf8');
    expect(app).toMatch(/isAudioName\(video\.path \|\| video\.name\)\s*\?\s*attachAudioTile\(videoWrap, videoEl, \{ overlay: !nativeControls \}\)/);
    expect(app).toMatch(/buildPlayerControls\(videoWrap, videoEl, video, \{ audioCtl \}\)/);
    expect(app).toMatch(/opts\.audioCtl\?\.tile \? buildAudioVizButton\(opts\.audioCtl\)/);
  });
});
