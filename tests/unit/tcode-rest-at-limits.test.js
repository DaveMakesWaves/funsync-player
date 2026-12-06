/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// wireless12xy (EroScripts #510, 2026-12-06; an SR6 over T-Code UDP): "it
// seems to only apply [the axis limits] to the device if there's a script
// actively playing AND there's a script for that axis". With limits on L0 and
// R2 and a stroke-only script, R2 stayed in the middle of its travel:
//   - nothing was ever sent to an axis the video did not drive (only Go home
//     and the FT-095 homing of an axis the LAST video moved placed one), and
//   - every pause over UDP / WebSocket sent the rest frame with every
//     position axis at the middle of its whole travel, ignoring the limits
//     (an L0 limited to 0-40 went to 50 on every pause).
// Now an axis rests in the middle of its own limits (TCodeSync.restPosition):
// the rest frame uses it, a video's first play moves each axis it does not
// drive there, and letting go of a limit moves an undriven axis there
// (restAxis). The script player's engine, which got none of the axis
// settings, now shares the video engine's (adoptAxisSettings).
// The REAL TCodeSync and TCodeManager over a stubbed IPC: asserted on the
// T-Code lines that would go down the wire. 3-digit T-Code spans 0-999, so
// 70 % is `699` and 50 % rounds to `500`.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TCodeSync } from '../../renderer/js/tcode-sync.js';
import { TCodeManager } from '../../renderer/js/tcode-manager.js';
import { liftAppClass } from './helpers/app-methods.js';

const stroke = (n = 80) => Array.from({ length: n }, (_, i) => ({ at: i * 250, pos: i % 2 ? 90 : 10 }));
const wave = (lo, hi, n = 80) => Array.from({ length: n }, (_, i) => ({ at: i * 250, pos: i % 2 ? hi : lo }));

class FakeVideo extends EventTarget {
  constructor() { super(); this.paused = true; this.currentTime = 0; this.duration = 600; }
}

let lines;
let savedWindow;

const OPTS = {
  serial: { path: 'COM3', baudRate: 115200 },
  udp: { host: '127.0.0.1', port: 18099 },
  websocket: { url: 'ws://restim.local:81' },
};

/** A video engine on a player of its own. */
function engineOn(tcode, mainActions = stroke()) {
  const video = new FakeVideo();
  const player = {
    video,
    get paused() { return video.paused; },
    get currentTime() { return video.currentTime; },
  };
  let actions = mainActions;
  const engine = { get isLoaded() { return true; }, getActions: () => actions, getAuthoredActions: () => actions };
  const sync = new TCodeSync({ videoPlayer: player, tcodeManager: tcode, funscriptEngine: engine });
  const play = async (ms = 1500) => {
    video.paused = false;
    video.dispatchEvent(new Event('playing'));
    for (let t = 0; t < ms; t += 16) {
      video.currentTime += 0.016;
      await vi.advanceTimersByTimeAsync(16);
    }
  };
  const pause = () => { video.paused = true; video.dispatchEvent(new Event('pause')); };
  /** The app's video change: loadVideo stops the engine and clears the axes. */
  const nextVideo = (next = stroke()) => {
    sync.stop();
    sync.clearAxisActions();
    actions = next;
    video.paused = true;
    video.currentTime = 0;
  };
  return { sync, video, play, pause, nextVideo };
}

async function rig({ transport = 'udp' } = {}) {
  const tcode = new TCodeManager();
  expect(await tcode.connect(transport, OPTS[transport])).toBe(true);
  return { tcode, ...engineOn(tcode) };
}

const tokens = (axis, from = lines) => from.flatMap((l) => l.trim().split(' ')).filter((p) => p.startsWith(axis));
/** The resting line(s): axes sent with the 1 s rest interval, no stroke. */
const restLines = () => lines.filter((l) => /I1000\b/.test(l) && !/L0/.test(l));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'Date'] });
  lines = [];
  savedWindow = globalThis.window;
  globalThis.window = {
    funsync: {
      tcodeConnect: async () => ({ success: true }),
      onTcodeDisconnected: () => () => {},
      tcodeSend: async (line) => { lines.push(line); return true; },
      tcodeDisconnect: async () => {},
    },
  };
});
afterEach(() => {
  globalThis.window = savedWindow;
  vi.useRealTimers();
});

describe('TCodeSync.restPosition: the middle of the travel the limits allow', () => {
  it('default limits: 50; a range: its middle; invert does not move the middle; the cutoff clamps it', async () => {
    const { sync } = await rig();
    expect(sync.restPosition('R2')).toBe(50);
    sync.setAxisRange('R2', 60, 80);
    expect(sync.restPosition('R2')).toBe(70);
    sync.setAxisInverted('R2', true);
    expect(sync.restPosition('R2')).toBe(70);
    sync.setAxisCutoff('R2', 0, 65);
    expect(sync.restPosition('R2')).toBe(65);
    sync.setAxisRange('L0', 0, 40);
    expect(sync.restPosition('L0')).toBe(20);
  });

  it('null for a switched-off axis and for an intensity channel (not placed)', async () => {
    const { sync } = await rig();
    sync.setAxisEnabled('R1', false);
    expect(sync.restPosition('R1')).toBeNull();
    for (const ch of ['V0', 'V1', 'A1', 'A2']) expect(sync.restPosition(ch), ch).toBeNull();
    expect(sync.restPosition('A0'), 'the valve is a position').toBe(50);
  });
});

describe('the rest frame (a stop over UDP / WebSocket) puts each axis in the middle of its own limits', () => {
  for (const transport of ['udp', 'websocket']) {
    it(`${transport}: L0 0-40 to 20, R2 60-80 to 70, a cutoff clamps, a switched-off axis to the middle of its travel`, async () => {
      const { sync, tcode } = await rig({ transport });
      sync.setAxisRange('L0', 0, 40);
      sync.setAxisRange('R2', 60, 80);
      sync.setAxisRange('R0', 10, 90);
      sync.setAxisCutoff('R0', 0, 40);
      sync.setAxisInverted('R1', true);
      sync.setAxisEnabled('L1', false);
      sync.setAxisRange('L1', 0, 20);   // off: its limits do not apply
      lines = [];
      const centred = tcode.stop();
      expect(lines).toEqual([
        'DSTOP\n',
        'L0200I2000 L1500I2000 L2500I2000 R0400I2000 R1500I2000 R2699I2000 A0500I2000 V0000 V1000 A1000 A2000\n',
      ]);
      expect(centred).toEqual(['L0', 'L1', 'L2', 'R0', 'R1', 'R2', 'A0']);
    });
  }

  it('default limits: the frame is byte-for-byte what it was', async () => {
    const { tcode } = await rig();
    lines = [];
    tcode.stop();
    expect(lines[1]).toBe('L0500I2000 L1500I2000 L2500I2000 R0500I2000 R1500I2000 R2500I2000 A0500I2000 V0000 V1000 A1000 A2000\n');
  });

  it('4-digit precision: scaled the same way', async () => {
    const { sync, tcode } = await rig();
    tcode.setPrecision(4);
    sync.setAxisRange('R2', 60, 80);
    lines = [];
    tcode.stop();
    expect(tokens('R2')).toEqual(['R26999I2000']);
  });

  it('serial is unchanged: DSTOP only, whatever the limits', async () => {
    const { sync, tcode } = await rig({ transport: 'serial' });
    sync.setAxisRange('R2', 60, 80);
    lines = [];
    expect(tcode.stop()).toEqual([]);
    expect(lines).toEqual(['DSTOP\n']);
  });

  it('a pause mid-video sends R2 to the middle of its limits, and the next play leaves it there', async () => {
    const r = await rig();
    r.sync.setAxisRange('R2', 60, 80);
    r.sync.start();
    await r.play(1500);
    lines = [];
    r.pause();
    expect(tokens('R2')).toEqual(['R2699I2000']);
    lines = [];
    await r.play(1500);
    expect(tokens('R2'), 'nothing drives R2, nothing moves it').toEqual([]);
  });

  it('the first engine made for a manager keeps the rest source: a later one (the script player\'s) does not replace it', async () => {
    const { sync, tcode } = await rig();
    sync.setAxisRange('R2', 60, 80);
    const later = engineOn(tcode);
    later.sync.setAxisRange('R2', 0, 20);
    expect(tcode.claimRestSource(() => 0)).toBe(false);
    lines = [];
    tcode.stop();
    expect(tokens('R2')).toEqual(['R2699I2000']);
  });

  it('a manager no engine has claimed: the middle of the travel, as before', async () => {
    const tcode = new TCodeManager();
    await tcode.connect('udp', OPTS.udp);
    lines = [];
    tcode.stop();
    expect(lines[1]).toBe('L0500I2000 L1500I2000 L2500I2000 R0500I2000 R1500I2000 R2500I2000 A0500I2000 V0000 V1000 A1000 A2000\n');
  });

  it('a rest source that throws or answers nonsense falls back to the middle, never a broken frame', async () => {
    const tcode = new TCodeManager();
    await tcode.connect('udp', OPTS.udp);
    tcode.claimRestSource((axis) => { if (axis === 'R0') throw new Error('x'); return axis === 'R1' ? NaN : (axis === 'R2' ? 140 : null); });
    lines = [];
    tcode.stop();
    expect(tokens('R0')).toEqual(['R0500I2000']);
    expect(tokens('R1')).toEqual(['R1500I2000']);
    expect(tokens('R2'), 'clamped to the travel').toEqual(['R2999I2000']);
  });
});

describe('a video\'s first play rests each axis it does not drive in the middle of its limits', () => {
  for (const transport of ['serial', 'udp']) {
    it(`${transport}: R2 limited to 60-80, a stroke-only video: R2 eases to 70 over 1 s on the first play, alone`, async () => {
      const r = await rig({ transport });
      r.sync.setAxisRange('R2', 60, 80);
      r.sync.start();
      lines = [];
      await r.play(1500);
      expect(restLines()).toEqual(['R2699I1000\n']);
      expect(tokens('L0').length, 'the stroke plays as usual').toBeGreaterThan(3);
    });
  }

  it('limits left at 0-100: nothing extra is sent (an unmoved axis is in the middle already)', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.start();
    lines = [];
    await r.play(1500);
    expect(restLines()).toEqual([]);
    expect(lines.every((l) => /^L0\d+I\d+\n$/.test(l)), lines.join('')).toBe(true);
  });

  it('only once per video: a pause and play again does not send it again (serial)', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.setAxisRange('R2', 60, 80);
    r.sync.start();
    await r.play(1500);
    r.pause();
    lines = [];
    await r.play(1500);
    expect(tokens('R2')).toEqual([]);
  });

  it('the next video: R2 is at its rest already, so nothing; limits changed since: to the new middle', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.setAxisRange('R2', 60, 80);
    r.sync.start();
    await r.play(1500);
    r.nextVideo();
    r.sync.start();
    lines = [];
    await r.play(1500);
    expect(restLines(), 'R2 is at 70 already').toEqual([]);
    r.sync.setAxisRange('R2', 20, 40);
    r.nextVideo();
    r.sync.start();
    lines = [];
    await r.play(1500);
    expect(restLines()).toEqual(['R2300I1000\n']);
  });

  it('several axes at once, A0 (the valve, a position) included; L0 never', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.setAxisRange('R2', 60, 80);
    r.sync.setAxisRange('L1', 0, 40);
    r.sync.setAxisRange('A0', 70, 90);
    r.sync.setAxisRange('L0', 0, 40);
    r.sync.start();
    lines = [];
    await r.play(1500);
    expect(restLines()).toEqual(['L1200I1000 R2699I1000 A0799I1000\n']);
  });

  it('a video with an R2 script: R2 is not rested, its scripted values go through the limits', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.setAxisRange('R2', 60, 80);
    r.sync.setAxisActions('R2', wave(0, 100));
    r.sync.start();
    lines = [];
    await r.play(1500);
    expect(restLines()).toEqual([]);
    const values = tokens('R2').map((t) => Number(t.slice(2).split('I')[0]));
    expect(values.length).toBeGreaterThan(2);
    for (const v of values) expect(v).toBeGreaterThanOrEqual(599), expect(v).toBeLessThanOrEqual(799);
  });

  it('generated motion on R2 drives it: not rested', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.setAxisRange('R2', 60, 80);
    r.sync.setAxisMotion('R2', { mode: 'link', depth: 50 });
    r.sync.start();
    lines = [];
    await r.play(1500);
    expect(restLines()).toEqual([]);
  });

  it('a switched-off axis is never placed, whatever its limits', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.setAxisRange('R2', 60, 80);
    r.sync.setAxisEnabled('R2', false);
    r.sync.start();
    lines = [];
    await r.play(1500);
    expect(tokens('R2')).toEqual([]);
  });

  it('FT-095 still holds: an axis the last video moved goes back to its rest on the next one', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.setAxisActions('R0', wave(0, 100));
    r.sync.start();
    await r.play(1500);
    r.nextVideo();
    r.sync.start();
    lines = [];
    await r.play(1500);
    expect(restLines()).toEqual(['R0500I1000\n']);
  });
});

describe('TCodeSync.restAxis: letting go of a limit moves an undriven axis to the middle of its new limits', () => {
  it('while a stroke-only video plays: R2 to the new middle over 1 s', async () => {
    const r = await rig();
    r.sync.start();
    await r.play(1500);
    r.sync.setAxisRange('R2', 20, 40);
    lines = [];
    expect(r.sync.canRestAxis('R2')).toBe(true);
    expect(r.sync.restAxis('R2')).toBe(true);
    expect(lines).toEqual(['R2300I1000\n']);
  });

  it('with no video playing (engine not started) it moves too', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.setAxisRange('L2', 50, 100);
    lines = [];
    expect(r.sync.restAxis('L2')).toBe(true);
    expect(lines).toEqual(['L2749I1000\n']);
  });

  it('refuses L0, a scripted axis, generated motion, a switched-off axis, an intensity channel, and a closed link', async () => {
    const r = await rig({ transport: 'serial' });
    r.sync.setAxisActions('R1', wave(0, 100));
    r.sync.setAxisMotion('R0', { mode: 'link', depth: 50 });
    r.sync.setAxisEnabled('L1', false);
    lines = [];
    for (const axis of ['L0', 'R1', 'R0', 'L1', 'V0', 'A1']) {
      expect(r.sync.canRestAxis(axis), axis).toBe(false);
      expect(r.sync.restAxis(axis), axis).toBe(false);
    }
    await r.tcode.disconnect();
    expect(r.sync.canRestAxis('R2')).toBe(false);
    expect(r.sync.restAxis('R2')).toBe(false);
    expect(lines).toEqual([]);
  });
});

describe('the script player\'s engine uses the video engine\'s axis settings', () => {
  it('adoptAxisSettings: its strokes go through the video engine\'s L0 limits, including a change made after', async () => {
    const { tcode, sync: videoEngine } = await rig({ transport: 'serial' });
    const sp = engineOn(tcode);
    sp.sync.adoptAxisSettings(videoEngine);
    videoEngine.setAxisRange('L0', 20, 60);   // set in Devices after the script player started
    sp.sync.start();
    lines = [];
    await sp.play(1500);
    const values = tokens('L0').map((t) => Number(t.slice(2).split('I')[0]));
    expect(values.length).toBeGreaterThan(3);
    for (const v of values) expect(v).toBeGreaterThanOrEqual(200), expect(v).toBeLessThanOrEqual(599);
    expect(sp.sync.getAxisRange('L0')).toEqual({ min: 20, max: 60 });
  });

  it('app.js _configureTCodeSync shares them with any engine but the video engine itself', async () => {
    const tcode = new TCodeManager();
    const Lifted = liftAppClass(['_configureTCodeSync'], {});
    const app = new Lifted();
    app.settings = { get: () => undefined };
    app.tcodeSync = engineOn(tcode).sync;
    const sp = engineOn(tcode).sync;
    const adopt = vi.spyOn(app.tcodeSync, 'adoptAxisSettings');
    app._configureTCodeSync(app.tcodeSync);
    expect(adopt).not.toHaveBeenCalled();
    app._configureTCodeSync(sp);
    app.tcodeSync.setAxisRange('R2', 60, 80);
    app.tcodeSync.setAxisEnabled('R1', false);
    app.tcodeSync.setAxisInverted('L0', true);
    app.tcodeSync.setAxisCutoff('L0', 10, 90);
    expect(sp.getAxisRange('R2')).toEqual({ min: 60, max: 80 });
    expect(sp.isAxisEnabled('R1')).toBe(false);
    expect(sp.isAxisInverted('L0')).toBe(true);
    expect(sp.getAxisCutoff('L0')).toEqual({ min: 10, max: 90 });
  });
});
