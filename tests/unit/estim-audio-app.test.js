/**
 * @vitest-environment node
 * No DOM required: the REAL app.js methods are lifted (helpers/app-methods.js) and run against the REAL e-stim
 * engine with its fakes (helpers/fake-estim-audio.js). notes/CLAUDE.md "Test environments".
 */
// E-stim audio in the app (lr_x3, 2026-12-11): the file is looked for only while an output is set, beside the
// video under ScriptPlayer's names, the first one that exists wins, an unknown answer never counts, a newer video
// wins over a slow lookup; Z silences it and its release brings it back; Stop all silences it and says so.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { liftAppClass } from './helpers/app-methods.js';
import { estimCandidates } from '../../renderer/js/estim-audio.js';
import { setup } from './helpers/fake-estim-audio.js';
import * as PLAYERWIN from '../../renderer/js/player-popout-protocol.js';

const toasts = [];
const els = {};
const deps = {
  document: { getElementById: (id) => els[id] || null },
  estimCandidates,
  t: (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k),
  showToast: (msg, type) => toasts.push([msg, type]),
  PLAYERWIN,
  STOP_ALL_HOLD_OWNER: 'stop-all-hold',
};
const App = liftAppClass(['_loadEstimForCurrent', '_onEstimEvent', '_onEdgeHold', '_stopAllDevicesIdle', 'stopEverything',
  '_estimOutputReady', '_updatePlayerSyncChip', '_computeSyncChipState', '_getConnectedDeviceCount', '_connectedDevices', '_paintNavDevices'], deps);

let asked;
let answer;
beforeEach(() => {
  toasts.length = 0;
  asked = [];
  answer = () => [];
  globalThis.window = { funsync: { filesExist: async (paths) => { asked.push(paths); return answer(paths); } } };
});
afterEach(() => { delete globalThis.window; });

function makeApp(w, videoPath = 'C:/v/Scene.mp4') {
  const store = new Map();
  const app = Object.assign(new App(), {
    estimAudio: w.engine,
    _currentVideoPath: videoPath,
    settings: { get: (k) => (k === 'player.edgeHoldMode' ? 'hold' : store.get(k)), set: (k, v) => store.set(k, v) },
    videoPlayer: { video: w.video },
  });
  w.engine.onEvent((e) => app._onEstimEvent(e));
  return { app, store };
}

describe('the e-stim file for the loaded video', () => {
  it('no output set: nothing is looked for, nothing loaded', async () => {
    const w = setup();
    const { app } = makeApp(w);
    await app._loadEstimForCurrent();
    expect(asked).toHaveLength(0);
    expect(w.engine.file).toBeNull();
  });

  it('the first name that exists wins (added extension before swapped), and it says which', async () => {
    const w = setup();
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    const { app } = makeApp(w);
    answer = (paths) => paths.map((p) => p === 'C:/v/Scene.mp3' || p === 'C:/v/Scene.wav');
    await app._loadEstimForCurrent();
    expect(asked[0]).toEqual(estimCandidates('C:/v/Scene.mp4'));
    expect(w.engine.file).toBe('C:/v/Scene.mp3');
    expect(toasts.at(-1)).toEqual(['toast.estimLoaded {"file":"Scene.mp3"}', 'info']);
  });

  it('a song opened with the same song beside it in other formats: nothing goes to the e-stim output', async () => {
    const w = setup();
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    const { app } = makeApp(w, 'C:/v/Song.mp3');
    const onDisk = new Set(['C:/v/Song.mp3', 'C:/v/Song.flac', 'C:/v/Song.wav', 'C:/v/Song.m4a']);
    answer = (paths) => paths.map((p) => onDisk.has(p));
    await app._loadEstimForCurrent();
    expect(w.engine.file).toBeNull();
    expect(toasts).toHaveLength(0);
    // named for it on purpose: that one plays
    onDisk.add('C:/v/Song.mp3.wav');
    await app._loadEstimForCurrent();
    expect(w.engine.file).toBe('C:/v/Song.mp3.wav');
  });

  it('an unknown answer (null: timed out, no permission) never counts as found', async () => {
    const w = setup();
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    const { app } = makeApp(w);
    answer = (paths) => paths.map(() => null);
    await app._loadEstimForCurrent();
    expect(w.engine.file).toBeNull();
    expect(toasts).toHaveLength(0);
  });

  it('a newer video wins over a slow lookup for the previous one', async () => {
    const w = setup();
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    const { app } = makeApp(w);
    let release;
    answer = (paths) => (paths[0].startsWith('C:/v/Old') ? new Promise((r) => { release = () => r(paths.map(() => true)); }) : paths.map((p) => p === 'C:/v/New.mp3'));
    app._currentVideoPath = 'C:/v/Old.mp4';
    const first = app._loadEstimForCurrent();
    app._currentVideoPath = 'C:/v/New.mp4';
    await app._loadEstimForCurrent();
    release();
    await first;
    expect(w.engine.file).toBe('C:/v/New.mp3');
  });

  it('a file found while the output is not connected: says so instead of "loaded"', async () => {
    const w = setup({ present: ['spk'] });
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    const { app } = makeApp(w);
    answer = (paths) => paths.map((p) => p === 'C:/v/Scene.mp3');
    await app._loadEstimForCurrent();
    expect(toasts.at(-1)[0]).toContain('toast.estimDeviceMissing');
    expect(toasts.at(-1)[1]).toBe('warn');
  });

  it('an output chosen while a video is loaded: its file is looked for then', async () => {
    const w = setup();
    makeApp(w);
    answer = (paths) => paths.map((p) => p === 'C:/v/Scene.mp3');
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(asked).toHaveLength(1);
    expect(w.engine.file).toBe('C:/v/Scene.mp3');
  });

  it('found again under a new id: the new id is saved', async () => {
    const w = setup({ present: ['usb-new'], devices: [{ kind: 'audiooutput', deviceId: 'usb-new', label: 'USB Audio (e-stim)' }] });
    const { store } = makeApp(w);
    await w.engine.configure({ deviceId: 'usb1', deviceLabel: 'USB Audio (e-stim)' });
    expect(store.get('estim')).toMatchObject({ deviceId: 'usb-new', deviceLabel: 'USB Audio (e-stim)' });
  });
});

describe('Z and Stop all reach the e-stim audio', () => {
  it('Z silences it; its release fades it back in', async () => {
    const w = setup();
    const { app } = makeApp(w);
    await w.ready();
    w.play();
    await w.step();
    expect(w.engine.on).toBe(true);
    app._onEdgeHold(true);
    await w.step();
    expect(w.engine.on).toBe(false);
    expect(w.audio().paused).toBe(true);
    app._onEdgeHold(false);
    await w.step();
    expect(w.engine.on).toBe(true);
    expect(w.ramps().at(-1).v).toBeCloseTo(0.7);
  });

  it('Stop all silences it and lists it', async () => {
    const w = setup();
    const { app } = makeApp(w);
    await w.ready();
    w.play();
    await w.step();
    w.video.pause = () => { w.video.paused = true; };
    const done = app.stopEverything({ source: 'key' });
    expect(done).toContain('e-stim audio');
    expect(w.engine.on).toBe(false);
    expect(w.gain().value).toBe(0);
    // Not "No device is connected": something was stopped (the in-app check of 2026-12-13).
    expect(toasts.at(-1)).toEqual(['toast.stopAllDone', 'info']);
  });

  it('with no e-stim output, Stop all still says that no device is connected', () => {
    const w = setup();
    const { app } = makeApp(w);
    w.video.pause = () => { w.video.paused = true; };
    app.stopEverything({ source: 'key' });
    expect(toasts.at(-1)).toEqual(['toast.stopAllNoDevices', 'info']);
  });

  it('both Stop all buttons show while the output is there, and go when it is unplugged or turned off', async () => {
    els['player-sync-chip'] = { hidden: true, dataset: {} };
    els['player-sync-chip-text'] = { textContent: '' };
    els['btn-player-stop-all'] = { hidden: true };
    try {
      const w = setup();
      const { app } = makeApp(w);
      const nav = [];
      app.navBar = { setDeviceStatus: (s) => nav.push(s) };
      const button = els['btn-player-stop-all'];
      app._updatePlayerSyncChip();
      expect(button.hidden).toBe(true);

      await w.ready();
      expect(button.hidden).toBe(false);
      expect(nav.at(-1)).toMatchObject({ devices: [], stoppable: true });

      w.md.list = [];
      w.md.dispatchEvent(new Event('devicechange'));
      await w.step();
      expect(w.engine.status).toBe('missing');
      expect(button.hidden).toBe(true);
      expect(nav.at(-1).stoppable).toBe(false);

      w.md.list = [{ kind: 'audiooutput', deviceId: 'usb1', label: 'USB Audio (e-stim)' }];
      w.md.dispatchEvent(new Event('devicechange'));
      await w.step();
      expect(button.hidden).toBe(false);

      await w.engine.configure({ deviceId: '', deviceLabel: '' });
      expect(button.hidden).toBe(true);
      expect(nav.at(-1).stoppable).toBe(false);
    } finally {
      for (const k of Object.keys(els)) delete els[k];
    }
  });
});
