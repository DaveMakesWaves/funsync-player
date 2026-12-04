/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// The Lovense Solace (Pro) gets no stop and no Oscillate 0 (forum #455,
// brokenobj's check by private message 2026-12-02: after the Devices Test the
// toy stood still, and Shift+Space, which sent only Stop all, STARTED it
// moving; intiface-central #258). The real ButtplugManager and ButtplugSync;
// only the Intiface client and the devices are fakes. Every decision about
// the toy is logged with [Solace] so a toy that still moves can be traced.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ButtplugManager, stopStartsMotion } from '../../renderer/js/buttplug-manager.js';
import { ButtplugSync } from '../../renderer/js/buttplug-sync.js';

function device(index, name, outputs) {
  return {
    index,
    name,
    displayName: undefined,
    hasOutput: (type) => outputs.includes(type),
    runOutput: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    features: new Map([[0, { _feature: { Output: Object.fromEntries(outputs.map((o) => [o, { Value: [0, o === 'Oscillate' ? 20 : 100] }])) } }]]),
  };
}

const solacePro = () => device(0, 'Lovense Solace Pro', ['Oscillate', 'HwPositionWithDuration']);
const vibrator = () => device(1, 'Lovense Edge', ['Vibrate']);
const hismith = () => device(2, 'Hismith Pro', ['Oscillate']);

function managerWith(...devices) {
  const m = new ButtplugManager();
  m._client = { stopAllDevices: vi.fn().mockResolvedValue(undefined), disconnect: vi.fn().mockResolvedValue(undefined) };
  m._connected = true;
  for (const d of devices) m._devices.set(d.index, d);
  return m;
}

let logs;
beforeEach(() => {
  logs = [];
  const keep = (...args) => { logs.push(args.join(' ')); };
  vi.spyOn(console, 'log').mockImplementation(keep);
  vi.spyOn(console, 'warn').mockImplementation(keep);
  vi.spyOn(console, 'error').mockImplementation(keep);
});
afterEach(() => vi.restoreAllMocks());
const solaceLines = () => logs.filter((l) => l.startsWith('[Solace]'));

describe('stopStartsMotion', () => {
  it('a Solace or Solace Pro with a position output', () => {
    expect(stopStartsMotion({ name: 'Lovense Solace Pro', canLinear: true })).toBe(true);
    expect(stopStartsMotion({ name: 'Lovense Solace', canLinear: true })).toBe(true);
  });

  it('not a Solace with no position output, and no other stroker', () => {
    expect(stopStartsMotion({ name: 'Lovense Solace Pro', canLinear: false })).toBe(false);
    expect(stopStartsMotion({ name: 'The Handy', canLinear: true })).toBe(false);
    expect(stopStartsMotion({ name: 'Kiiroo Keon', canLinear: true })).toBe(false);
    expect(stopStartsMotion(null)).toBe(false);
  });
});

describe('stopAll with a Solace connected', () => {
  it('the Solace gets nothing; every other device gets its own stop instead of the one for all', async () => {
    const solace = solacePro();
    const edge = vibrator();
    const m = managerWith(solace, edge);
    await m.stopAll('pause');
    expect(m._client.stopAllDevices).not.toHaveBeenCalled();
    expect(solace.stop).not.toHaveBeenCalled();
    expect(solace.runOutput).not.toHaveBeenCalled();
    expect(edge.stop).toHaveBeenCalledTimes(1);
    expect(solaceLines().some((l) => l.includes('stop all (pause)') && l.includes('"Lovense Solace Pro"'))).toBe(true);
    expect(solaceLines().some((l) => l.includes('"Lovense Edge"'))).toBe(true);
  });

  it('a failed stop of another device is still reported, and does not throw', async () => {
    const edge = vibrator();
    edge.stop.mockRejectedValue(new Error('gone'));
    const m = managerWith(solacePro(), edge);
    await expect(m.stopAll('pause')).resolves.toBeUndefined();
    expect(logs.some((l) => l.includes('STOP FAILED') && l.includes('Lovense Edge'))).toBe(true);
  });

  it('without a Solace: the one stop for every device, as before, and no [Solace] line', async () => {
    const edge = vibrator();
    const m = managerWith(edge, hismith());
    await m.stopAll('pause');
    expect(m._client.stopAllDevices).toHaveBeenCalledTimes(1);
    expect(edge.stop).not.toHaveBeenCalled();
    expect(solaceLines()).toEqual([]);
  });

  it('a device named Solace with no position output is stopped as before', async () => {
    const odd = device(0, 'Lovense Solace Pro', ['Oscillate']);
    const m = managerWith(odd);
    await m.stopAll('pause');
    expect(m._client.stopAllDevices).toHaveBeenCalledTimes(1);
  });
});

describe('stopDevice', () => {
  it('the Solace is skipped and logged; another device is stopped', async () => {
    const solace = solacePro();
    const edge = vibrator();
    const m = managerWith(solace, edge);
    await m.stopDevice(0, 'the sync test ended');
    await m.stopDevice(1, 'the sync test ended');
    expect(solace.stop).not.toHaveBeenCalled();
    expect(edge.stop).toHaveBeenCalledTimes(1);
    expect(solaceLines().some((l) => l.includes('stop (the sync test ended)'))).toBe(true);
  });
});

describe('stopSustainedOutputs', () => {
  it('no Oscillate 0 to the Solace; a flywheel machine still gets its zero', async () => {
    const m = managerWith(solacePro(), hismith());
    const sent = [];
    m.sendOscillate = vi.fn(async (index, speed) => { sent.push([index, speed]); return { ok: true }; });
    await m.stopSustainedOutputs('picture stopped: waiting');
    expect(sent).toEqual([[2, 0]]);
    expect(solaceLines().some((l) => l.includes('outputs off (picture stopped: waiting)'))).toBe(true);
  });
});

describe('the Bluetooth round-trip check', () => {
  it('is skipped for the Solace (it is measured with stops)', async () => {
    const solace = solacePro();
    const m = managerWith(solace, vibrator());
    expect(await m.measureRoundTrip(0, { count: 3, gapMs: 0 })).toEqual([]);
    expect(solace.stop).not.toHaveBeenCalled();
    expect(solaceLines().some((l) => l.includes('round-trip check skipped'))).toBe(true);
    expect(await m.measureRoundTrip(1, { count: 1, gapMs: 0 })).toHaveLength(1);
  });
});

describe('disconnect', () => {
  it('warns that the disconnect stops the Solace too, and still disconnects', async () => {
    const m = managerWith(solacePro());
    const client = m._client;
    await m.disconnect();
    expect(client.disconnect).toHaveBeenCalledTimes(1);
    expect(solaceLines().some((l) => l.includes('disconnecting from Intiface'))).toBe(true);
  });
});

describe('the [Solace] log of position moves (real SDK commands)', () => {
  it('logs the first move after a stop, and each stop lists the last moves', async () => {
    const solace = solacePro();
    const m = managerWith(solace);
    await m.init();
    await m.sendLinear(0, 40, 300);
    await m.sendLinear(0, 70, 250);
    let moving = solaceLines().filter((l) => l.includes('moving:'));
    expect(moving).toHaveLength(1);
    expect(moving[0]).toContain('since it connected, to 40% over 300 ms');

    await m.stopAll('pause');
    const held = solaceLines().find((l) => l.includes('stop all (pause)') && l.includes('nothing sent'));
    expect(held).toContain('2 position move(s) since the last stop');
    expect(held).toContain('40% over 300 ms, 70% over 250 ms');

    await m.sendLinear(0, 10, 200);
    moving = solaceLines().filter((l) => l.includes('moving:'));
    expect(moving).toHaveLength(2);
    expect(moving[1]).toContain('since the last stop (stop all (pause)), to 10% over 200 ms');
    expect(solace.runOutput).toHaveBeenCalledTimes(3);
    expect(solace.stop).not.toHaveBeenCalled();
  });

  it('lists the device features Intiface gives', () => {
    const m = managerWith();
    expect(m._featureSummary(solacePro())).toBe('0:Oscillate[0-20]+HwPositionWithDuration[0-100]');
  });
});

describe('ButtplugSync pause with a Solace and a vibrator (real manager)', () => {
  it('the Solace gets no command at all; the vibrator gets its zero and its stop', async () => {
    const solace = solacePro();
    const edge = vibrator();
    const m = managerWith(solace, edge);
    await m.init();
    const sync = new ButtplugSync({
      videoPlayer: { video: { addEventListener() {}, removeEventListener() {} } },
      buttplugManager: m,
      funscriptEngine: {},
    });
    sync._haltDevices('pause');
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(solace.runOutput).not.toHaveBeenCalled();
    expect(solace.stop).not.toHaveBeenCalled();
    expect(m._client.stopAllDevices).not.toHaveBeenCalled();
    expect(edge.runOutput).toHaveBeenCalledTimes(1); // Vibrate 0
    expect(edge.stop).toHaveBeenCalledTimes(1);
    expect(solaceLines().some((l) => l.includes('outputs off (pause)'))).toBe(true);
    expect(solaceLines().some((l) => l.includes('stop all (pause)'))).toBe(true);
  });
});
