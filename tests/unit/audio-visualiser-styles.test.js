/**
 * @vitest-environment jsdom
 * jsdom: the tile, the canvas and the right-click menu are DOM; i18n.js branches on `typeof window`
 * (notes/CLAUDE.md "Test environments").
 */
// The audio visualiser's styles, picked by right-clicking the player's audio tile (Dave, 2026-12-15: "you should be
// able to change the audio visualiser style by right clicking on it ... i want one of the options to be a hypnosis
// spinner similar to the player on shibbydex but still on theme for funsync"): loudness strip (as it was), spectrum,
// waveform, hypnosis spiral. The choice is the `player.audioVisualiser` setting; the pop-out has no settings store, so
// main saves what either window picks and the other window follows (SET_AUDIO_VIZ_STYLE).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import {
  VISUALISER_STYLES, normaliseVisualiserStyle, bandEdges, spectrumLevels, drawSpectrum, wavePoints, drawWave,
  spiralBands, drawSpiral, spiralDotRadius, withAlpha, SPIRAL_ARMS, SPIRAL_TURNS, SPIRAL_SPIN, SPIRAL_MAX_PASS_HZ,
  SPIRAL_BREATH_S, _resetSharedContextForTests,
} from '../../renderer/js/audio-visualiser.js';
import { setPlayerAudioTile, setPlayerAudioVisualiserStyle } from '../../renderer/js/player-audio-tile.js';
import { closeContextMenu } from '../../renderer/js/editor-context-menu.js';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import * as PLAYERWIN from '../../renderer/js/player-popout-protocol.js';
import { APP_SRC, liftMethod } from './helpers/app-methods.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));

/** A 2d context that records what is drawn. */
function recorder() {
  const calls = [];
  let path = [];
  return {
    calls,
    fillStyle: null,
    strokeStyle: null,
    globalAlpha: 1,
    lineWidth: 1,
    clearRect() { calls.push(['clear']); },
    fillRect(x, y, w, h) { calls.push(['rect', x, y, w, h, this.fillStyle, this.globalAlpha]); },
    beginPath() { path = []; },
    moveTo(x, y) { path.push([x, y]); },
    lineTo(x, y) { path.push([x, y]); },
    closePath() {},
    arc(x, y, r) { path.push(['arc', x, y, r]); },
    createRadialGradient(...a) { const stops = []; return { kind: 'radial', a, stops, addColorStop(o, c) { stops.push([o, c]); } }; },
    fill() { calls.push(['fill', path.slice(), this.fillStyle, this.globalAlpha]); },
    stroke() { calls.push(['stroke', path.slice(), this.strokeStyle]); },
  };
}

/** Even-odd point in polygon. */
function inside(poly, x, y) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const onBand = (bands, x, y) => bands.some((p) => inside(p, x, y));

describe('the styles', () => {
  it('four, in the menu\'s order; anything else (an old or broken setting) is the loudness strip', () => {
    expect(VISUALISER_STYLES).toEqual(['strip', 'spectrum', 'wave', 'spiral']);
    for (const s of VISUALISER_STYLES) expect(normaliseVisualiserStyle(s)).toBe(s);
    for (const s of [undefined, null, '', 'bars', 42]) expect(normaliseVisualiserStyle(s)).toBe('strip');
  });

  it('every style has its menu label in all 8 languages', () => {
    for (const l of ['en', 'de', 'es', 'fr', 'ja', 'ko', 'ru', 'zh']) {
      const v = JSON.parse(fs.readFileSync(`renderer/locales/${l}.json`, 'utf8')).player.audioViz;
      for (const k of ['menu', ...VISUALISER_STYLES]) expect(typeof v[k] === 'string' && v[k].length > 0, `${l} ${k}`).toBe(true);
    }
  });
});

describe('spectrum', () => {
  it('bands are spaced by pitch, each with its own bins, low to high, inside the analyser\'s range', () => {
    const e = bandEdges(32, 48000, 2048);
    expect(e).toHaveLength(32);
    for (let i = 0; i < e.length; i++) {
      expect(e[i][1]).toBeGreaterThan(e[i][0]);
      if (i) expect(e[i][0]).toBe(e[i - 1][1]);
    }
    expect(e[0][0]).toBeGreaterThanOrEqual(1);
    expect(e.at(-1)[1]).toBeLessThanOrEqual(1024);
    // pitch spacing: the top bands are far wider (in bins) than the bottom ones
    expect(e.at(-1)[1] - e.at(-1)[0]).toBeGreaterThan(5 * (e[0][1] - e[0][0]));
  });

  it('silence is 0; a tone lifts only its own band', () => {
    const e = bandEdges(24, 48000, 2048);
    expect(Array.from(spectrumLevels(new Uint8Array(1024), e, 48000 / 2048)).every((v) => v === 0)).toBe(true);
    const bytes = new Uint8Array(1024);
    const [s, en] = e[12];
    for (let i = s; i < en; i++) bytes[i] = 200;
    const lv = spectrumLevels(bytes, e, 48000 / 2048);
    expect(lv[12]).toBeGreaterThan(0.7);
    expect(lv.filter((v, i) => i !== 12).every((v) => v === 0)).toBe(true);
  });

  it('bars stand on the bottom edge, one per band, louder is taller, a peak cap above, in the given colour', () => {
    const g = recorder();
    drawSpectrum(g, [0, 0.5, 1], [0, 0.5, 1], { width: 90, height: 60, colour: '#e94560' });
    const rects = g.calls.filter((c) => c[0] === 'rect');
    const bars = rects.slice(0, 3);
    for (const r of bars) expect(r[2] + r[4]).toBeCloseTo(60, 6);
    expect(bars[2][4]).toBeGreaterThan(bars[1][4]);
    expect(bars[0][4]).toBeGreaterThanOrEqual(1);                 // silent: a resting line
    expect(rects).toHaveLength(5);                                // + 2 caps (a zero peak has none)
    expect(rects.every((r) => r[5] === '#e94560')).toBe(true);
    expect(g.globalAlpha).toBe(1);
  });
});

describe('waveform', () => {
  it('starts on a rising zero crossing, so the wave does not slide sideways from frame to frame', () => {
    // the same tone caught at two moments (different phases): the same line
    const block = (phase) => Float32Array.from({ length: 2048 }, (_, i) => Math.sin((i + phase) / 20));
    const a = wavePoints(block(37), 64, 1);
    const b = wavePoints(block(81), 64, 1);
    for (let i = 0; i < 64; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(0.05);
    expect(a[1]).toBeGreaterThan(a[0]);                            // rising from the crossing
  });

  it('one line across the canvas, over a faint resting line', () => {
    const g = recorder();
    drawWave(g, new Float32Array([0, 1, -1, 0]), { width: 200, height: 100, colour: '#abc' });
    const line = g.calls.find((c) => c[0] === 'stroke');
    expect(line[2]).toBe('#abc');
    expect(line[1]).toHaveLength(4);
    expect(line[1][1][1]).toBeLessThan(50);                        // up for +1
    expect(line[1][2][1]).toBeGreaterThan(50);                     // down for -1
    expect(g.calls.find((c) => c[0] === 'rect')[6]).toBeLessThan(0.5);
  });
});

describe('the hypnosis spiral', () => {
  const W = 1280;
  const H = 800;
  const C = [W / 2, H / 2];
  const at = (bands, r, dir) => onBand(bands, C[0] + r * Math.cos(dir), C[1] + r * Math.sin(dir));

  it('logarithmic: accent and background take turns at equal widths on a log scale, from the centre point out past the corners', () => {
    const { bands, k, r0, reach } = spiralBands({ width: W, height: H, angle: 0 });
    expect(bands).toHaveLength(SPIRAL_ARMS);
    expect(k).toBeGreaterThan(0);
    let on = 0;
    let n = 0;
    for (let lr = Math.log(r0 * 1.5); lr < Math.log(reach * 0.95); lr += 0.01) { on += at(bands, Math.exp(lr), 0.7); n++; }
    expect(on / n).toBeGreaterThan(0.4);
    expect(on / n).toBeLessThan(0.6);
    const far = Math.max(...bands.flat().map(([x, y]) => Math.hypot(x - C[0], y - C[1])));
    expect(far).toBeGreaterThan(Math.hypot(W / 2, H / 2));        // the corners are covered too
  });

  it('turning it moves every band INWARD by the same factor: an endless fall toward the centre', () => {
    const d = 0.3;
    const a = spiralBands({ width: W, height: H, angle: 0 });
    const t = spiralBands({ width: W, height: H, angle: d });
    const f = Math.exp(a.k * d);                                     // what was at r * f is now at r
    let same = 0;
    let n = 0;
    for (let lr = Math.log(a.r0 * 2); lr < Math.log(a.reach / f / 1.05); lr += 0.01) {
      same += at(t.bands, Math.exp(lr), 2.1) === at(a.bands, Math.exp(lr) * f, 2.1);
      n++;
    }
    expect(same / n).toBeGreaterThan(0.95);
  });

  it('photosensitivity: at most five light-dark pairs along ANY line from the centre point to the edge', () => {
    for (const [w, h] of [[1920, 1080], [340, 191]]) {
      const { bands, r0, reach } = spiralBands({ width: w, height: h, angle: 0.4 });
      for (let dir = 0.05; dir < 2 * Math.PI; dir += Math.PI / 6) {
        let flips = 0;
        let last = null;
        for (let r = r0 * 1.05; r < reach; r += 1) {
          const x = w / 2 + r * Math.cos(dir);
          const y = h / 2 + r * Math.sin(dir);
          if (x < 0 || y < 0 || x > w || y > h) break;           // what is on the screen
          const v = onBand(bands, x, y);
          if (last !== null && v !== last) flips++;
          last = v;
        }
        expect(flips / 2, `${w}x${h} at ${dir.toFixed(2)}`).toBeLessThanOrEqual(5);
      }
    }
    expect(SPIRAL_ARMS * SPIRAL_TURNS).toBeLessThanOrEqual(5);
  }, 60000);

  it('photosensitivity: bands pass any point well under once a second, never flashing', () => {
    const passHz = (SPIRAL_SPIN * SPIRAL_ARMS) / (2 * Math.PI);
    expect(passHz).toBeLessThanOrEqual(SPIRAL_MAX_PASS_HZ);
    expect(SPIRAL_MAX_PASS_HZ).toBeLessThanOrEqual(1);              // far below the 3 a second flash limit
  });

  it('drawn as the accent bands at one steady strength, the edges fading into the card, and a still centre point ringed in the accent', () => {
    const g = recorder();
    drawSpiral(g, { width: W, height: H, colour: '#e94560', background: '#24242c', angle: 0, breath: 0 });
    const fills = g.calls.filter((c) => c[0] === 'fill');
    const bandFills = fills.filter((c) => c[2] === '#e94560');
    expect(bandFills).toHaveLength(SPIRAL_ARMS);
    // no pulsing strength: the bands are as strong breathing in as out (only the centre point breathes)
    drawSpiral(g, { width: W, height: H, colour: '#e94560', background: '#24242c', angle: 0, breath: 1 });
    drawSpiral(g, { width: W, height: H, colour: '#e94560', background: '#24242c', angle: 0, breath: 0.5 });
    const allBands = g.calls.filter((c) => c[0] === 'fill' && c[2] === '#e94560');
    expect(allBands).toHaveLength(3 * SPIRAL_ARMS);
    expect(new Set(allBands.map((c) => c[3])).size).toBe(1);
    const vignette = g.calls.find((c) => c[0] === 'rect' && c[5]?.kind === 'radial');
    expect(vignette[3]).toBe(W);
    expect(vignette[5].stops.at(0)[1]).toBe('rgba(36, 36, 44, 0)');  // clear in the middle
    expect(vignette[5].stops.at(-1)[1]).toBe('rgba(36, 36, 44, 0.9)'); // the card's colour at the edge
    const dot = fills.find((c) => c[1][0]?.[0] === 'arc');
    expect(dot[2]).toBe('#24242c');
    expect(dot[1][0].slice(1, 3)).toEqual(C);                       // dead centre
    expect(g.calls.find((c) => c[0] === 'stroke')[2]).toBe('#e94560');
    expect(g.globalAlpha).toBe(1);
  });

  it('the centre point breathes: biggest half way through, back where it was after 10 s (6 a minute)', () => {
    expect(SPIRAL_BREATH_S).toBe(10);
    expect(spiralDotRadius(W, H, 1)).toBeGreaterThan(spiralDotRadius(W, H, 0) * 1.5);
    expect(spiralDotRadius(340, 191, 0, 1)).toBeGreaterThanOrEqual(3);  // still visible in the mini player
  });

  it('colours keep their channels with a new alpha', () => {
    expect(withAlpha('#24242c', 0.5)).toBe('rgba(36, 36, 44, 0.5)');
    expect(withAlpha('#fff', 0)).toBe('rgba(255, 255, 255, 0)');
    expect(withAlpha('rgb(228, 228, 233)', 0.9)).toBe('rgba(228, 228, 233, 0.9)');
  });
});

// ---------- the tile, with a fake Web Audio and a controllable video (as audio-visualiser.test.js) ----------
let wrapper, video, st, env, analysers, rafQueue, g;

function fakeEnv(over = {}) {
  analysers = []; rafQueue = [];
  class AC {
    constructor() { this.state = 'running'; this.sampleRate = 48000; this.destination = {}; }
    createAnalyser() {
      const a = { fftSize: 2048, smoothingTimeConstant: 0.8, get frequencyBinCount() { return this.fftSize / 2; }, context: this,
        getByteFrequencyData: vi.fn((buf) => buf.fill(st.level)),
        getFloatTimeDomainData: vi.fn((buf) => { for (let i = 0; i < buf.length; i++) buf[i] = (st.level / 255) * Math.sin(i / 9); }) };
      analysers.push(a);
      return a;
    }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    resume() { return Promise.resolve(); }
    suspend() { return Promise.resolve(); }
  }
  return {
    AudioContext: AC,
    raf: (f) => { rafQueue.push(f); return rafQueue.length; },
    caf: vi.fn(),
    setTimeout: () => 0,
    clearTimeout: vi.fn(),
    getComputedStyle: () => ({ getPropertyValue: (k) => (k === '--accent' ? '#00ccaa' : '') }),
    now: () => st.now,
    reducedMotion: false,
    ...over,
  };
}
const runFrames = (n, ms = 16) => { for (let i = 0; i < n && rafQueue.length; i++) { const f = rafQueue.shift(); st.now += ms; f(); } };
const host = () => wrapper.querySelector('.player__audio-tile');
const card = () => wrapper.querySelector('.library__thumb-novideo');
const play = () => { st.paused = false; st.readyState = 4; video.dispatchEvent(new Event('playing')); };
const pause = () => { st.paused = true; video.dispatchEvent(new Event('pause')); };
const menu = () => document.querySelector('.editor-context-menu');
const items = () => [...document.querySelectorAll('.editor-context-menu [role="menuitemradio"]')];
function rightClick(x = 100, y = 100) {
  const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y });
  (card() || wrapper).dispatchEvent(e);
  return e;
}

beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  _resetSharedContextForTests();
  closeContextMenu();
  document.body.innerHTML = '<div id="video-wrapper" class="player__video-wrapper"><video id="video"></video></div>';
  wrapper = document.getElementById('video-wrapper');
  video = wrapper.querySelector('video');
  st = { paused: true, ended: false, readyState: 0, level: 200, now: 1000 };
  Object.defineProperty(video, 'paused', { get: () => st.paused, configurable: true });
  Object.defineProperty(video, 'ended', { get: () => st.ended, configurable: true });
  Object.defineProperty(video, 'readyState', { get: () => st.readyState, configurable: true });
  video.captureStream = vi.fn(() => { const tr = { stop() {} }; return { getAudioTracks: () => [tr], getTracks: () => [tr] }; });
  g = recorder();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => g);
  Object.defineProperty(HTMLCanvasElement.prototype, 'clientWidth', { get: () => 400, configurable: true });
  Object.defineProperty(HTMLCanvasElement.prototype, 'clientHeight', { get: () => 225, configurable: true });
  // the card is where the pointer lands: 50..450 x 50..275
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    return this.classList?.contains('library__thumb-novideo')
      ? { left: 50, top: 50, right: 450, bottom: 275, width: 400, height: 225, x: 50, y: 50 }
      : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  });
  env = fakeEnv();
});
afterEach(() => {
  closeContextMenu();
  vi.restoreAllMocks();
  delete HTMLCanvasElement.prototype.clientWidth;
  delete HTMLCanvasElement.prototype.clientHeight;
});

describe('each style draws its own picture', () => {
  it('spectrum: the frequency bands, as bars from the bottom (not the strip\'s loudness)', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'spectrum' });
    play();
    runFrames(3);
    expect(analysers[0].getByteFrequencyData).toHaveBeenCalled();
    const lastClear = g.calls.map((c) => c[0]).lastIndexOf('clear');
    const bars = g.calls.slice(lastClear).filter((c) => c[0] === 'rect' && c[6] === 1);
    expect(bars.length).toBeGreaterThanOrEqual(24);               // one per band
  });

  it('waveform: a line', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'wave' });
    play();
    runFrames(3);
    expect(g.calls.some((c) => c[0] === 'stroke' && c[2] === '#00ccaa')).toBe(true);
  });

  it('spiral: fills the card (the card is marked for it) and turns while it plays', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'spiral' });
    expect(card().classList.contains('library__thumb-novideo--spiral')).toBe(true);
    play();
    runFrames(10);
    const fills = g.calls.filter((c) => c[0] === 'fill');
    expect(fills.length).toBeGreaterThan(4);
    const first = fills.at(-2)[1][40];
    runFrames(20);
    const later = g.calls.filter((c) => c[0] === 'fill').at(-2)[1][40];
    expect(later).not.toEqual(first);                             // it turned
    // ... the way that pulls the bands inward (a rising angle: see 'turning it moves the bands INWARD')
    const a = host()._visualiser._angle;
    runFrames(5);
    expect(host()._visualiser._angle).toBeGreaterThan(a);
  });

  it('spiral paused: slows to a stop, then the frame loop stops; playing starts it turning again', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'spiral' });
    play();
    runFrames(30);
    pause();
    runFrames(600);
    expect(rafQueue).toHaveLength(0);
    play();
    expect(rafQueue.length).toBeGreaterThan(0);
  });

  it('prefers-reduced-motion: the spiral and its centre point stand still', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: fakeEnv({ reducedMotion: true }), style: 'spiral' });
    play();
    runFrames(5);
    const band = () => g.calls.filter((c) => c[0] === 'fill' && c[2] === '#00ccaa').at(-1)[1][40];
    const dot = () => g.calls.filter((c) => c[0] === 'fill' && c[1][0]?.[0] === 'arc').at(-1)[1][0][3];
    const a = band();
    const r = dot();
    runFrames(400);
    expect(band()).toEqual(a);
    expect(dot()).toBe(r);
  });

  it('a steady pace: a loud passage turns it no faster than a quiet one', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'spiral' });
    play();
    runFrames(100, 100);                                          // up to speed (10 s)
    const v = () => host()._visualiser;
    const turn = () => { const a0 = v()._angle; runFrames(30); return (v()._angle - a0 + 2 * Math.PI) % (2 * Math.PI); };
    st.level = 255;
    const loud = turn();
    st.level = 5;
    const quiet = turn();
    expect(loud).toBeCloseTo(quiet, 4);
    expect(loud / (30 * 0.016)).toBeCloseTo(SPIRAL_SPIN, 1);      // rad per second
  });

  it('never turns back: the angle only ever moves one way, playing and slowing to a stop', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'spiral' });
    play();
    const v = () => host()._visualiser;
    let last = v()._angle;
    let total = 0;
    const step = () => { runFrames(1); const d = (v()._angle - last + 2 * Math.PI) % (2 * Math.PI); expect(d).toBeLessThan(0.1); total += d; last = v()._angle; };
    for (let i = 0; i < 150; i++) step();
    pause();
    while (rafQueue.length) step();
    expect(total).toBeGreaterThan(1);
  });

  it('the centre point breathes while it turns: once every 10 s', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'spiral' });
    play();
    const dot = () => g.calls.filter((c) => c[0] === 'fill' && c[1][0]?.[0] === 'arc').at(-1)[1][0][3];
    runFrames(60, 100);                                           // up to speed, 6 s in (100 ms frames: a frame's cap is 150)
    const sizes = [];
    for (let i = 0; i < 240; i++) { runFrames(1, 100); sizes.push(dot()); }  // 24 s
    const max = Math.max(...sizes);
    const min = Math.min(...sizes);
    expect(max).toBeGreaterThan(min * 1.4);
    const peaks = [];
    sizes.forEach((s2, i) => { if (i > 0 && i < sizes.length - 1 && s2 >= sizes[i - 1] && s2 > sizes[i + 1] && s2 > (max + min) / 2) peaks.push(i); });
    expect(peaks.length).toBeGreaterThanOrEqual(2);
    expect(((peaks[1] - peaks[0]) * 100) / 1000).toBeCloseTo(SPIRAL_BREATH_S, 0); // one breath every 10 s
  });

  it('a saved style nobody knows: the loudness strip', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'bars' });
    expect(host()._visualiser.style).toBe('strip');
  });
});

describe('right-click on the tile', () => {
  it('opens the style menu: the four styles, the current one ticked and focused', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'wave' });
    const e = rightClick();
    expect(e.defaultPrevented).toBe(true);
    expect(menu()).not.toBeNull();
    expect(items().map((b) => b.textContent)).toEqual(['strip', 'spectrum', 'wave', 'spiral'].map((s) => EN.player.audioViz[s]));
    expect(items().map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true', 'false']);
    expect(document.activeElement).toBe(items()[2]);
  });

  it('picking the spiral: it fills the card, draws the spiral, and the choice is reported (to be saved)', () => {
    const onStyleChange = vi.fn();
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, onStyleChange });
    play();
    runFrames(2);
    rightClick();
    items()[3].click();
    expect(menu()).toBeNull();
    expect(onStyleChange).toHaveBeenCalledWith('spiral');
    expect(card().classList.contains('library__thumb-novideo--spiral')).toBe(true);
    const before = g.calls.filter((c) => c[0] === 'fill').length;
    runFrames(3);
    expect(g.calls.filter((c) => c[0] === 'fill').length).toBeGreaterThan(before);
    // and back to the strip: the card is a card again
    rightClick();
    items()[0].click();
    expect(onStyleChange).toHaveBeenLastCalledWith('strip');
    expect(card().classList.contains('library__thumb-novideo--spiral')).toBe(false);
  });

  it('picking the style it already has: nothing to save', () => {
    const onStyleChange = vi.fn();
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, style: 'spectrum', onStyleChange });
    rightClick();
    items()[1].click();
    expect(onStyleChange).not.toHaveBeenCalled();
  });

  it('the keyboard works the menu: Down then Enter picks the next style', () => {
    const onStyleChange = vi.fn();
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, onStyleChange });
    rightClick();
    const opts = { bubbles: true, cancelable: true };
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', ...opts }));
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ...opts }));
    expect(onStyleChange).toHaveBeenCalledWith('spectrum');
  });

  it('off the card (the black around it): no menu, the player\'s own right-click is left alone', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
    video.dispatchEvent(e);
    expect(menu()).toBeNull();
    expect(e.defaultPrevented).toBe(false);
  });

  it('no visualiser (the logo shows): no menu', () => {
    delete video.captureStream;
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    expect(wrapper.querySelector('.library__thumb-novideo-logo')).not.toBeNull();
    rightClick();
    expect(menu()).toBeNull();
  });

  it('a video (no tile): no menu', () => {
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    setPlayerAudioTile(wrapper, null);
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 });
    video.dispatchEvent(e);
    expect(menu()).toBeNull();
  });

  it('one listener per player however many files play (one menu, not one per file)', () => {
    const spy = vi.spyOn(wrapper, 'addEventListener');
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env });
    setPlayerAudioTile(wrapper, 'B.mp3', { visualiserEnv: env });
    setPlayerAudioTile(wrapper, 'C.mp3', { visualiserEnv: env });
    expect(spy.mock.calls.filter((c) => c[0] === 'contextmenu')).toHaveLength(1);
  });

  it('a pick in the other window: applied here, the next file keeps it, and nothing is reported back', () => {
    const onStyleChange = vi.fn();
    setPlayerAudioTile(wrapper, 'A.mp3', { visualiserEnv: env, onStyleChange });
    setPlayerAudioVisualiserStyle(wrapper, 'spiral');
    expect(host()._visualiser.style).toBe('spiral');
    expect(card().classList.contains('library__thumb-novideo--spiral')).toBe(true);
    expect(onStyleChange).not.toHaveBeenCalled();
  });

  it('the "Audio" chip and the title fade with the player\'s own UI: hidden while the controls are, shown with them', () => {
    // Dave 2026-12-15: "the audio badge and titile shoudl dissapear with the rest of the ui on mouse non movement".
    // The class is the one video-player.js puts on the container while its controls show (the top bar's too).
    const vp = fs.readFileSync('renderer/js/video-player.js', 'utf8');
    expect(vp).toMatch(/this\.container\.classList\.add\('controls-visible'\)/);
    expect(vp).toMatch(/this\.container\.classList\.remove\('controls-visible'\)/);
    const css = fs.readFileSync('renderer/styles/player.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const hidden = /\.player__audio-tile \.library__thumb-novideo-mark,\s*\.player__audio-tile \.library__thumb-novideo-title\s*\{[^}]*opacity:\s*0;/;
    const shown = /\.player-container\.controls-visible \.player__audio-tile \.library__thumb-novideo-mark,\s*\.player-container\.controls-visible \.player__audio-tile \.library__thumb-novideo-title\s*\{[^}]*opacity:\s*1;/;
    expect(css).toMatch(hidden);
    expect(css).toMatch(shown);
    expect(css.search(shown)).toBeGreaterThan(css.search(hidden));        // the shown rule wins (same weight, later)
  });

  it('the pop-out player loads the menu\'s stylesheet (editor.css, where it lived, styles html / body)', () => {
    for (const page of ['player-popout.html', 'index.html', 'editor-popout.html']) {
      expect(fs.readFileSync(`renderer/${page}`, 'utf8')).toMatch(/href="styles\/context-menu\.css"/);
    }
  });
});

describe('the app saves the choice and keeps the pop-out in step', () => {
  function lifted() {
    const relayed = [];
    const applied = [];
    const settings = { v: {}, set(k, v) { this.v[k] = v; }, get(k) { return this.v[k]; } };
    const doc = { getElementById: (id) => ({ id }), documentElement: { dataset: { theme: 'dark' } } };
    const win = { funsync: { playerPopoutRelay: (dir, msg) => relayed.push([dir, msg]) } };
    const Cls = new Function('VISUALISER_STYLES', 'PLAYERWIN', 'setPlayerAudioVisualiserStyle', 'document', 'window', 'INLINE_VIZ_OPACITY_DEFAULT',
      `return class { ${liftMethod(APP_SRC, '_onAudioVisualiserStyle')}\n${liftMethod(APP_SRC, '_sendPlayerWindowInitialState')} };`)(
      VISUALISER_STYLES, PLAYERWIN, (w, s) => applied.push([w.id, s]), doc, win, 0.8);
    const app = new Cls();
    app.settings = settings;
    app._inlineTimelineView = () => ({});
    return { app, relayed, applied, settings };
  }

  it('picked in the main window: saved, and sent to the pop-out', () => {
    const { app, relayed, applied, settings } = lifted();
    app._onAudioVisualiserStyle('spiral', 'main');
    expect(settings.v['player.audioVisualiser']).toBe('spiral');
    expect(relayed).toEqual([['to-popout', { type: PLAYERWIN.SET_AUDIO_VIZ_STYLE, style: 'spiral' }]]);
    expect(applied).toEqual([]);
  });

  it('picked in the pop-out: saved, and the main window\'s tile follows (nothing echoed back)', () => {
    const { app, relayed, applied, settings } = lifted();
    app._onAudioVisualiserStyle('wave', 'popout');
    expect(settings.v['player.audioVisualiser']).toBe('wave');
    expect(applied).toEqual([['video-wrapper', 'wave']]);
    expect(relayed).toEqual([]);
  });

  it('an unknown style is ignored', () => {
    const { app, relayed, settings } = lifted();
    app._onAudioVisualiserStyle('bars', 'main');
    expect(settings.v['player.audioVisualiser']).toBeUndefined();
    expect(relayed).toEqual([]);
  });

  it('the pop-out opens with the saved style', () => {
    const { app, relayed, settings } = lifted();
    settings.v['player.audioVisualiser'] = 'spectrum';
    app._sendPlayerWindowInitialState();
    expect(relayed[0][1].type).toBe(PLAYERWIN.INITIAL_STATE);
    expect(relayed[0][1].audioVisualiser).toBe('spectrum');
  });

  it('the message is a known pop-out message type', () => {
    expect(PLAYERWIN.ALL_MESSAGE_TYPES).toContain(PLAYERWIN.SET_AUDIO_VIZ_STYLE);
  });
});
