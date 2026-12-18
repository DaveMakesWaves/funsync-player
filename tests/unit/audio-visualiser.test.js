/**
 * @vitest-environment jsdom
 * jsdom: the tile and the canvas are DOM; i18n.js branches on `typeof window` (notes/CLAUDE.md "Test environments").
 */
// The audio visualiser in the player's audio tile (Dave, 2026-12-10: "for audios instead of the logo can we have an
// audio visuliser that looks on theme with our thme colours"). Since 2026-12-11 a loudness strip (Dave picked it from
// three renders; the mirrored bars were "too symmetrical"): the last 10 s as columns on the bottom edge, newest at the
// right, in --accent; the audio TAPPED with captureStream (never rerouted), drawn only while it can be seen.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { loudness01, LoudnessHistory, drawStrip, stripLayout, STRIP_SECONDS, _resetSharedContextForTests } from '../../renderer/js/audio-visualiser.js';
import { setPlayerAudioTile } from '../../renderer/js/player-audio-tile.js';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const CSS = fs.readFileSync('renderer/styles/player.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function recorder() {
  const calls = [];
  return {
    calls,
    fillStyle: null,
    globalAlpha: 1,
    clearRect() { calls.push(['clear']); },
    fillRect(x, y, w, h) { calls.push(['rect', x, y, w, h, this.fillStyle, this.globalAlpha]); },
  };
}

describe('the loudness strip', () => {
  it('loudness is RMS in dB, -48..0 dBFS as 0..1: silence 0, full scale 1, -24 dB a half', () => {
    expect(loudness01(new Float32Array(512))).toBe(0);
    expect(loudness01(new Float32Array(512).fill(1))).toBe(1);
    expect(loudness01(new Float32Array(512).fill(10 ** (-24 / 20)))).toBeCloseTo(0.5, 5);
    expect(loudness01(new Float32Array(512).fill(1e-4))).toBe(0);           // hiss below -48 dB: at rest
  });

  it('each column holds the loudest moment of its slice of the 10 s, and the strip scrolls one column per slice', () => {
    const hst = new LoudnessHistory(100);                                   // 100 columns over 10 s: 100 ms each
    expect(hst.slotMs).toBe(STRIP_SECONDS * 1000 / 100);
    hst.push(0.3, 40);
    hst.push(0.9, 40);
    hst.push(0.2, 40);                                                       // 120 ms: one column done
    expect(hst.cols[99]).toBeCloseTo(0.9, 5);
    expect(hst.current).toBeCloseTo(0.2, 5);
    expect(hst.elapsed).toBeCloseTo(20, 5);
    hst.push(0.5, 100);
    expect(hst.cols[98]).toBeCloseTo(0.9, 5);                                // moved one place left
  });

  it('paused it sinks to rest; a resize keeps the newest columns', () => {
    const hst = new LoudnessHistory(10);
    for (let i = 0; i < 10; i++) hst.push(i / 10, 1000);
    expect(hst.max()).toBeGreaterThan(0.8);
    hst.decay(500);
    expect(hst.max()).toBeLessThan(0.3);
    hst.decay(1000);
    expect(hst.max()).toBe(0);
    const k = new LoudnessHistory(4);
    for (const v of [0.1, 0.2, 0.3, 0.4, 0.5]) k.push(v, 2500);
    k.resize(2);
    expect(Array.from(k.cols).map((v) => +v.toFixed(2))).toEqual([0.4, 0.5]);
  });

  it('draws columns on the bottom edge in the given colour: newest at the right, older ones fainter, silence a thin line', () => {
    const g = recorder();
    const hst = new LoudnessHistory(4);
    hst.cols.set([0, 0.5, 1, 0.25]);
    drawStrip(g, hst, { width: 100, height: 50, colour: '#e94560', colW: 3, gap: 1 });
    const rects = g.calls.filter((c) => c[0] === 'rect');
    expect(rects).toHaveLength(5);                                           // 4 columns + the live one
    expect(rects.every((r) => r[5] === '#e94560')).toBe(true);
    for (const r of rects) expect(r[2] + r[4]).toBeCloseTo(50, 6);           // standing on the bottom edge
    const xs = rects.map((r) => r[1]);
    expect(xs).toEqual([...xs].sort((p, q) => p - q));                       // oldest left, newest right
    expect(rects[4][1]).toBe(97);                                            // the live column at the right edge
    const alphas = rects.map((r) => r[6]);
    expect(alphas[0]).toBeLessThan(alphas[3]);                               // older = fainter
    expect(alphas[4]).toBe(1);
    expect(rects[0][4]).toBeGreaterThanOrEqual(1);                           // silent: a resting line, not nothing
    expect(rects[2][4]).toBeGreaterThan(rects[1][4]);                        // louder = taller
    expect(g.globalAlpha).toBe(1);                                           // left as it found it
  });

  it('not symmetrical: one loud moment is one column at one place, no mirror image', () => {
    const g = recorder();
    const hst = new LoudnessHistory(8);
    hst.cols[6] = 1;
    drawStrip(g, hst, { width: 200, height: 40, colour: '#fff', colW: 3, gap: 1 });
    const tall = g.calls.filter((c) => c[0] === 'rect' && c[4] > 10);
    expect(tall).toHaveLength(1);
  });

  it('more columns on a wider canvas: 3 px columns with 1 px gaps, at least 20', () => {
    expect(stripLayout(400)).toEqual({ colW: 3, gap: 1, columns: 100 });
    expect(stripLayout(800, 2)).toEqual({ colW: 6, gap: 2, columns: 100 });
    expect(stripLayout(40).columns).toBe(20);
  });
});

// ---------- the tile, with a fake Web Audio and a controllable video ----------
let wrapper, video, st, env, ctxs, sources, analysers, rafQueue, timers, g, captured;

function fakeEnv(over = {}) {
  ctxs = []; sources = []; analysers = []; rafQueue = []; timers = []; captured = [];
  class AC {
    constructor() { this.state = 'running'; this.sampleRate = 48000; this.destination = { dest: true }; ctxs.push(this); }
    createAnalyser() {
      const a = { fftSize: 2048, smoothingTimeConstant: 0.8, get frequencyBinCount() { return this.fftSize / 2; }, context: this,
        getByteFrequencyData(buf) { buf.fill(st.level); },
        getFloatTimeDomainData(buf) { buf.fill(st.level / 255); } };
      analysers.push(a);
      return a;
    }
    createMediaStreamSource(stream) {
      const s = { stream, connected: [], connect(n) { this.connected.push(n); }, disconnect: vi.fn() };
      sources.push(s);
      return s;
    }
    resume() { this.state = 'running'; return Promise.resolve(); }
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
  }
  return {
    AudioContext: AC,
    raf: (f) => { rafQueue.push(f); return rafQueue.length; },
    caf: vi.fn(),
    setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; },
    clearTimeout: vi.fn(),
    getComputedStyle: () => ({ getPropertyValue: (k) => (k === '--accent' ? ' #00ccaa ' : '') }),
    now: () => st.now,
    reducedMotion: false,
    ...over,
  };
}
const runFrames = (n) => { for (let i = 0; i < n && rafQueue.length; i++) { const f = rafQueue.shift(); st.now += 16; f(); } };
const tile = () => wrapper.querySelector('.player__audio-tile');

beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  _resetSharedContextForTests();
  document.body.innerHTML = '<div id="video-wrapper" class="player__video-wrapper"><video id="video"></video><button id="center-play-btn"></button></div>';
  wrapper = document.getElementById('video-wrapper');
  video = wrapper.querySelector('video');
  st = { paused: true, ended: false, readyState: 0, level: 200, now: 1000, width: 400, height: 120 };
  Object.defineProperty(video, 'paused', { get: () => st.paused, configurable: true });
  Object.defineProperty(video, 'ended', { get: () => st.ended, configurable: true });
  Object.defineProperty(video, 'readyState', { get: () => st.readyState, configurable: true });
  video.captureStream = vi.fn(() => {
    const track = { kind: 'audio', stop: vi.fn() };
    const stream = { track, getAudioTracks: () => [track], getTracks: () => [track] };
    captured.push(stream);
    return stream;
  });
  g = recorder();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => g);
  Object.defineProperty(HTMLCanvasElement.prototype, 'clientWidth', { get: () => st.width, configurable: true });
  Object.defineProperty(HTMLCanvasElement.prototype, 'clientHeight', { get: () => st.height, configurable: true });
  env = fakeEnv();
});
afterEach(() => {
  vi.restoreAllMocks();
  delete HTMLCanvasElement.prototype.clientWidth;
  delete HTMLCanvasElement.prototype.clientHeight;
});

const play = () => { st.paused = false; st.readyState = 4; video.dispatchEvent(new Event('playing')); };
const pause = () => { st.paused = true; video.dispatchEvent(new Event('pause')); };

describe('the player\'s audio tile with the visualiser', () => {
  it('a canvas in place of the logo; the title and the "Audio" chip stay', () => {
    setPlayerAudioTile(wrapper, 'Silken Strands.mp3', { visualiserEnv: env });
    expect(tile().querySelector('.library__thumb-novideo-logo')).toBeNull();
    expect(tile().querySelector('canvas.library__thumb-novideo-viz')).not.toBeNull();
    expect(tile().querySelector('.library__thumb-novideo-title').textContent).toBe('Silken Strands');
    expect(tile().querySelector('.library__thumb-novideo-mark').textContent).toBe(EN.library.audioTile.mark);
  });

  it('no captureStream or no Web Audio: the logo stays', () => {
    delete video.captureStream;
    setPlayerAudioTile(wrapper, 'Old.mp3', { visualiserEnv: env });
    expect(tile().querySelector('.library__thumb-novideo-logo')).not.toBeNull();
    expect(tile().querySelector('canvas')).toBeNull();
    video.captureStream = () => ({});
    setPlayerAudioTile(wrapper, 'Old.mp3', { visualiserEnv: { ...env, AudioContext: null, win: {} } });
    expect(tile().querySelector('.library__thumb-novideo-logo')).not.toBeNull();
  });

  it('taps the audio on "playing", never before (a stream taken before the file loads stays silent)', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    expect(video.captureStream).not.toHaveBeenCalled();
    play();
    expect(video.captureStream).toHaveBeenCalledTimes(1);
    expect(sources).toHaveLength(1);
    expect(sources[0].stream).toBe(captured[0]);
  });

  it('the tap goes to the analyser only, never to the speakers (the element keeps its own output)', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    play();
    expect(sources[0].connected).toEqual([analysers[0]]);
    expect(sources[0].connected).not.toContain(ctxs[0].destination);
  });

  it('draws the strip in the theme\'s --accent while it plays', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    play();
    runFrames(3);
    const rects = g.calls.filter((c) => c[0] === 'rect');
    expect(rects.length).toBeGreaterThan(0);
    expect(rects.every((r) => r[5] === '#00ccaa')).toBe(true);
    const last = rects.at(-1);                  // the live column, at the right edge
    expect(last[4]).toBeGreaterThan(10);        // the level is up, the newest column is up
    expect(last[1] + last[3]).toBeGreaterThan(400 * (globalThis.devicePixelRatio || 1) - 4);
  });

  it('paused: the strip sinks to rest, then the frame loop stops; playing again starts it', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    play();
    runFrames(5);
    pause();
    runFrames(400);
    expect(rafQueue).toHaveLength(0);           // settled and stopped
    const last = g.calls.filter((c) => c[0] === 'rect').slice(-3);
    for (const r of last) expect(r[4]).toBeLessThanOrEqual(2);  // at the resting line
    play();
    expect(rafQueue.length).toBeGreaterThan(0);
  });

  it('hidden (the pop-out plays instead, or a hidden page): no drawing, a look every 500 ms', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    play();
    st.width = 0;
    const before = g.calls.length;
    runFrames(1);
    expect(g.calls.length).toBe(before);
    expect(timers.at(-1).ms).toBe(500);
    expect(rafQueue).toHaveLength(0);
  });

  it('removed with the tile: the tap is undone (source disconnected, the captured copy stopped) and nothing draws again', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    play();
    setPlayerAudioTile(wrapper, null);
    expect(sources[0].disconnect).toHaveBeenCalled();
    expect(captured[0].track.stop).toHaveBeenCalled();
    play();
    expect(video.captureStream).toHaveBeenCalledTimes(1); // the old listeners are gone
  });

  it('the next audio file: the old visualiser goes, a new one taps the new file', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    play();
    setPlayerAudioTile(wrapper, 'B.mp3', { visualiserEnv: env });
    expect(sources[0].disconnect).toHaveBeenCalled();
    expect(wrapper.querySelectorAll('canvas')).toHaveLength(1);
    play();
    expect(sources).toHaveLength(2);
  });

  it('a new source on the same element (loadstart) drops the stale tap; "playing" taps again', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    play();
    video.dispatchEvent(new Event('loadstart'));
    expect(sources[0].disconnect).toHaveBeenCalled();
    play();
    expect(sources).toHaveLength(2);
  });

  it('the tap fails when it plays: back to the logo', () => {
    video.captureStream = vi.fn(() => { throw new Error('NotSupportedError'); });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    play();
    expect(tile().querySelector('canvas')).toBeNull();
    expect(tile().querySelector('.library__thumb-novideo-logo')).not.toBeNull();
  });

  it('the shared audio context is suspended when nothing is tapped', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    play();
    expect(ctxs).toHaveLength(1);
    expect(ctxs[0].state).toBe('running');
    setPlayerAudioTile(wrapper, null);
    expect(ctxs[0].state).toBe('suspended');
  });

  it('prefers-reduced-motion: about ten updates a second', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: fakeEnv({ reducedMotion: true }) });
    play();
    const draws = () => g.calls.filter((c) => c[0] === 'clear').length;
    const d0 = draws();
    runFrames(60); // about a second of frames
    expect(draws() - d0).toBeGreaterThanOrEqual(8);
    expect(draws() - d0).toBeLessThanOrEqual(12);
  });

  it('the canvas has a size in the player and a smaller one in the mini player', () => {
    expect(CSS).toMatch(/\.player__audio-tile \.library__thumb-novideo-viz\s*\{[^}]*height:\s*clamp\(/);
    expect(CSS).toMatch(/\.player-container--mini \.player__audio-tile \.library__thumb-novideo-viz\s*\{[^}]*height:\s*44px/);
  });
});
