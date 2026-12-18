/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// pallokala2 (forum #508): global hotkeys that glide the stroke to the top or
// bottom (Dave 2026-12-10: no default keys). The REAL app.js
// `_onGlobalShortcut` and `_glideStroke`, lifted: every connected stroker is
// sent there over a second (T-Code L0 and a Buttplug.io stroker through their
// own limits, the Handy to its physical end); a playing video is paused
// first; it says what it did. The REAL electron/global-shortcuts.js and
// renderer global-hotkeys.js both know the two actions.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import { liftAppClass } from './helpers/app-methods.js';
import { GLOBAL_HOTKEY_ACTIONS } from '../../renderer/js/global-hotkeys.js';

const require_ = createRequire(import.meta.url);
const shortcutsSrc = require_('node:fs').readFileSync('electron/global-shortcuts.js', 'utf8');

let showToast;
const t = (k) => k;
function makeApp({ playing = false, tcode = true, buttplug = true, handy = true, handyFails = false } = {}) {
  showToast = vi.fn();
  const App = liftAppClass(['_onGlobalShortcut', '_glideStroke'], { showToast, t });
  const app = new App();
  const video = { paused: !playing, pause: vi.fn(function pause() { this.paused = true; }) };
  app.videoPlayer = { video };
  app._playerWindowActive = false;
  app._playerWindowPlayback = () => false;
  app.tcodeSync = { previewAxisPosition: vi.fn(() => tcode) };
  app.buttplugManager = { connected: buttplug, devices: [{ index: 3, canLinear: true }, { index: 4, canLinear: false }] };
  app.buttplugSync = { previewDevicePosition: vi.fn(() => true) };
  app.handyManager = { connected: handy, hdspMove: vi.fn(async () => { if (handyFails) throw new Error('offline'); }) };
  return { app, video };
}

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('the stroke hotkeys', () => {
  it('both actions are known to the renderer and to main (bindable, unbound by default)', () => {
    expect(GLOBAL_HOTKEY_ACTIONS).toEqual(expect.arrayContaining(['strokeTop', 'strokeBottom']));
    expect(shortcutsSrc).toMatch(/GLOBAL_ACTIONS = \[[^\]]*'strokeTop', 'strokeBottom'\]/);
  });

  it('Stroke to the top: every connected stroker glides to 100 over a second', async () => {
    const { app } = makeApp();
    const moved = await app._glideStroke(100);
    expect(moved).toBe(3);
    expect(app.tcodeSync.previewAxisPosition).toHaveBeenCalledWith('L0', 100, 1000);
    expect(app.buttplugSync.previewDevicePosition).toHaveBeenCalledTimes(1);          // the stroker, not the vibrator
    expect(app.buttplugSync.previewDevicePosition).toHaveBeenCalledWith(3, 100, 1000);
    expect(app.handyManager.hdspMove).toHaveBeenCalledWith(100, 1000);
    expect(showToast).toHaveBeenCalledWith('toast.strokeGlideTop', 'info', 2500);
  });

  it('the hotkey routes to it: top and bottom', async () => {
    const { app } = makeApp();
    app._onGlobalShortcut('strokeBottom');
    await vi.waitFor(() => expect(app.handyManager.hdspMove).toHaveBeenCalledWith(0, 1000));
    expect(showToast).toHaveBeenCalledWith('toast.strokeGlideBottom', 'info', 2500);
  });

  it('a playing video is paused first (its script would take the stroke straight back)', async () => {
    const { app, video } = makeApp({ playing: true });
    await app._glideStroke(0);
    expect(video.pause).toHaveBeenCalled();
    expect(video.pause.mock.invocationCallOrder[0]).toBeLessThan(app.tcodeSync.previewAxisPosition.mock.invocationCallOrder[0]);
  });

  it('a paused video is left as it is', async () => {
    const { app, video } = makeApp({ playing: false });
    await app._glideStroke(100);
    expect(video.pause).not.toHaveBeenCalled();
  });

  it('a Handy that fails does not stop the others; nothing connected says so', async () => {
    const a = makeApp({ handyFails: true });
    expect(await a.app._glideStroke(100)).toBe(2);
    const b = makeApp({ tcode: false, buttplug: false, handy: false });
    expect(await b.app._glideStroke(100)).toBe(0);
    expect(showToast).toHaveBeenCalledWith('toast.strokeGlideNoDevice', 'warn', 2500);
  });
});
