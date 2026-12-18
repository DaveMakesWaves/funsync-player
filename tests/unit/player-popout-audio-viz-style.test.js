/**
 * @vitest-environment jsdom
 * jsdom on purpose: this imports the REAL pop-out renderer (renderer/player-popout.js), which builds its player on
 * the DOM of player-popout.html at import time.
 */
// The audio visualiser's style in the pop-out player (Dave, 2026-12-15: right-click the audio tile to change the
// style; one of them a hypnosis spiral). The pop-out has no settings store: it opens with main's saved style
// (INITIAL_STATE.audioVisualiser), sends a pick made here up to main to be saved (SET_AUDIO_VIZ_STYLE), and follows a
// pick made in the main window (the same message, down) without sending it back.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import fs from 'node:fs';
import * as PLAYERWIN from '../../renderer/js/player-popout-protocol.js';

const html = fs.readFileSync('renderer/player-popout.html', 'utf8');
const bodyInner = html.slice(html.indexOf('>', html.indexOf('<body')) + 1, html.lastIndexOf('</body>'))
  .replace(/<script[\s\S]*?<\/script>/g, '');

const up = [];
let onEvent = null;
const send = (payload) => onEvent({ type: 'message', payload });
const wrapper = () => document.getElementById('video-wrapper');
const host = () => wrapper().querySelector(':scope > .player__audio-tile');
const card = () => host()?.querySelector('.library__thumb-novideo');
const items = () => [...document.querySelectorAll('.editor-context-menu [role="menuitemradio"]')];

async function until(fn, ms = 3000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

beforeAll(async () => {
  document.body.innerHTML = bodyInner;
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  // a tappable element and Web Audio, so the tile gets its visualiser (and so its menu)
  HTMLMediaElement.prototype.captureStream = function captureStream() { const tr = { stop() {} }; return { getAudioTracks: () => [tr], getTracks: () => [tr] }; };
  window.AudioContext = class {
    constructor() { this.state = 'running'; this.sampleRate = 48000; }
    createAnalyser() { return { fftSize: 2048, frequencyBinCount: 1024, getByteFrequencyData() {}, getFloatTimeDomainData() {} }; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    resume() { return Promise.resolve(); }
    suspend() { return Promise.resolve(); }
  };
  const g = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => g), set: (t, k, v) => { t[k] = v; return true; } });
  HTMLCanvasElement.prototype.getContext = () => g;
  const realRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function rect() {
    return this.classList?.contains('library__thumb-novideo')
      ? { left: 50, top: 50, right: 450, bottom: 275, width: 400, height: 225, x: 50, y: 50 }
      : realRect.call(this);
  };
  window.funsync = {
    playerPopoutRelay: (direction, payload) => { if (direction === 'to-parent') up.push(payload); },
    onPlayerPopoutEvent: (cb) => { onEvent = cb; },
  };
  await import('../../renderer/player-popout.js');
  onEvent({ type: 'opened' });
  await until(() => up.some((m) => m.type === PLAYERWIN.READY));
}, 20000);

describe('the pop-out player\'s audio visualiser style', () => {
  it('opens with the style main saved', () => {
    send(PLAYERWIN.makeMessage(PLAYERWIN.INITIAL_STATE, { theme: 'dark', audioVisualiser: 'spiral', inlineViz: {}, video: null }));
    send(PLAYERWIN.makeMessage(PLAYERWIN.LOAD_VIDEO, { src: 'file:///C:/audio/Song.mp3', title: 'Song', timeMs: 0, autoplay: false }));
    expect(host()).not.toBeNull();
    expect(host()._visualiser.style).toBe('spiral');
    expect(card().classList.contains('library__thumb-novideo--spiral')).toBe(true);
  });

  it('a pick from its right-click menu goes up to main to be saved', () => {
    up.length = 0;
    card().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
    expect(items()).toHaveLength(4);
    expect(items()[3].getAttribute('aria-checked')).toBe('true');
    items()[2].click();                                            // Waveform
    expect(up).toContainEqual({ type: PLAYERWIN.SET_AUDIO_VIZ_STYLE, style: 'wave' });
    expect(host()._visualiser.style).toBe('wave');
  });

  it('a pick in the main window is followed here and not sent back; the next file keeps it', () => {
    up.length = 0;
    send(PLAYERWIN.makeMessage(PLAYERWIN.SET_AUDIO_VIZ_STYLE, { style: 'spectrum' }));
    expect(host()._visualiser.style).toBe('spectrum');
    expect(up.filter((m) => m.type === PLAYERWIN.SET_AUDIO_VIZ_STYLE)).toEqual([]);
    send(PLAYERWIN.makeMessage(PLAYERWIN.LOAD_VIDEO, { src: 'file:///C:/audio/Next.m4a', title: 'Next', timeMs: 0, autoplay: false }));
    expect(host()._visualiser.style).toBe('spectrum');
  });
});
