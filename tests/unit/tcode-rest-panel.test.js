/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL Devices panel renders its T-Code axis rows into
 * a document; i18n.js branches on `typeof window` (notes/CLAUDE.md "Test
 * environments").
 */
// wireless12xy (EroScripts #510): letting go of a T-Code limit or cutoff
// slider moves an axis nothing drives to the middle of its new limits
// (TCodeSync.restAxis), through the live preview's rate limit so it lands
// after the drag's last jog. A driven axis asks for nothing: the drag's last
// jog still goes out (range-preview.js: "wherever you let go is where the
// device ends up"). The engine side: tcode-rest-at-limits.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { ConnectionPanel } from '../../renderer/components/connection-panel.js';
import { TCodeManager } from '../../renderer/js/tcode-manager.js';
import { TCodeSync } from '../../renderer/js/tcode-sync.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const stroke = (n = 80) => Array.from({ length: n }, (_, i) => ({ at: i * 250, pos: i % 2 ? 90 : 10 }));

let lines;

async function makePanel() {
  lines = [];
  window.funsync = {
    setSetting: () => {},
    tcodeListPorts: async () => [],
    tcodeConnect: async () => ({ success: true }),
    onTcodeDisconnected: () => () => {},
    tcodeSend: async (line) => { lines.push(line); return true; },
    tcodeDisconnect: async () => {},
  };
  const values = new Map([['player.language', 'en']]);
  const settings = { get: (k) => values.get(k), set: (k, v) => values.set(k, v), getAll: () => ({}) };
  const tcodeManager = new TCodeManager();
  const video = Object.assign(new EventTarget(), { paused: true, currentTime: 0, duration: 600 });
  const player = { video, get paused() { return video.paused; }, get currentTime() { return video.currentTime; } };
  const engine = { isLoaded: true, getActions: () => stroke(), getAuthoredActions: () => stroke() };
  const tcodeSync = new TCodeSync({ videoPlayer: player, tcodeManager, funscriptEngine: engine });
  const panel = new ConnectionPanel({
    handyManager: { connected: false, setOffset: async () => {}, setStrokeZone: async () => {}, on() {}, off() {} },
    buttplugManager: { connected: false, devices: [] },
    tcodeManager, tcodeSync, settings,
  });
  expect(await tcodeManager.connect('udp', { host: '127.0.0.1', port: 18099 })).toBe(true);
  panel._renderTCodeAxes();
  lines = [];
  return { panel, tcodeSync, tcodeManager };
}

/** The axis row's sliders: [min, max, cutoff min, cutoff max]. */
const sliders = (axis) => [...document.querySelectorAll(`.connection-panel__tcode-axis-row[data-axis="${axis}"] input[type="range"]`)].slice(0, 4);

/** Drag a slider to `value` (focus held, as a pointer drag) and let go. */
function dragTo(el, value, { release = true } = {}) {
  el.focus();
  el.value = String(value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  if (release) el.dispatchEvent(new Event('change', { bubbles: true }));
}

beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  document.body.innerHTML = '<div id="app"></div><div id="toast-container"></div>';
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
});
afterEach(() => vi.useRealTimers());

describe('Devices > T-Code: letting go of a limit rests an undriven axis in its middle', () => {
  it('R2 (Pitch, no script): min to 60 then let go: it eases to 80, the middle of 60-100, over 1 s', async () => {
    await makePanel();
    const [min] = sliders('R2');
    dragTo(min, 60);
    await vi.advanceTimersByTimeAsync(200);
    expect(lines).toEqual(['R2799I1000\n']);
  });

  it('a cutoff let go of rests it too, inside the new cutoff', async () => {
    await makePanel();
    const [, , , cutMax] = sliders('R2');
    dragTo(cutMax, 30);
    await vi.advanceTimersByTimeAsync(200);
    expect(lines).toEqual(['R2300I1000\n']);
  });

  it('a linear axis (L1): the drag\'s jog to the boundary, then the rest after it, never before', async () => {
    await makePanel();
    const [min] = sliders('L1');
    dragTo(min, 40);
    await vi.advanceTimersByTimeAsync(0);
    expect(lines, 'the jog goes out at once').toEqual(['L1400I250\n']);
    await vi.advanceTimersByTimeAsync(200);
    expect(lines).toEqual(['L1400I250\n', 'L1699I1000\n']);
  });

  it('a jog still queued from a fast drag is replaced by the rest, not sent after it', async () => {
    await makePanel();
    const [min] = sliders('L1');
    dragTo(min, 20, { release: false });
    dragTo(min, 40);                       // inside the rate limit: its jog is queued, then let go
    await vi.advanceTimersByTimeAsync(200);
    expect(lines).toEqual(['L1200I250\n', 'L1699I1000\n']);
  });

  it('an axis with a script: nothing on let go, and the drag\'s last jog still lands', async () => {
    const { tcodeSync } = await makePanel();
    tcodeSync.setAxisActions('L1', stroke());
    const [min] = sliders('L1');
    dragTo(min, 20, { release: false });
    dragTo(min, 40);
    await vi.advanceTimersByTimeAsync(200);
    expect(lines).toEqual(['L1200I250\n', 'L1400I250\n']);
  });

  it('L0, the stroke, is never rested: the jog only', async () => {
    await makePanel();
    const [min] = sliders('L0');
    dragTo(min, 30);
    await vi.advanceTimersByTimeAsync(200);
    expect(lines).toEqual(['L0300I250\n']);
  });

  it('live preview off: no jog, the rest still goes when you let go', async () => {
    const { panel } = await makePanel();
    panel.settings.set('player.rangeLivePreview', false);
    const [min] = sliders('L1');
    dragTo(min, 40);
    await vi.advanceTimersByTimeAsync(200);
    expect(lines).toEqual(['L1699I1000\n']);
  });
});
