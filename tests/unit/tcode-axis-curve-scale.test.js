/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// pallokala2 (forum #508, 2026-12-06): MultiFunPlayer's per-axis Scale and
// per-axis interpolation. The REAL T-Code engine (renderer/js/tcode-sync.js),
// ticked by hand against a fake device, asserting what it SENDS:
//   Scale   the motion bigger or smaller around the middle, 0-400 %, before
//           the axis limits (which still hold);
//   Curve   Pchip / Makima: points along the curve one short step ahead, the
//           next keyframe exactly once it is that close (peaks still land);
//           Step: the current keyframe held, a jump at the next one;
//           Straight (the default): straight to each keyframe, as before.
// The Devices panel's saved values reach the engine at connect.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TCodeSync, applyAxisScale, AXIS_CURVES } from '../../renderer/js/tcode-sync.js';
import { pchipInterpolate } from '../../renderer/js/interpolation.js';

let clock;
let nowSpy;
beforeEach(() => { clock = 100000; nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => clock); });
afterEach(() => { nowSpy.mockRestore(); });

const MAIN = [{ at: 0, pos: 0 }, { at: 1000, pos: 100 }, { at: 2000, pos: 0 }, { at: 3000, pos: 100 }];
const TWIST = [{ at: 0, pos: 20 }, { at: 1000, pos: 80 }, { at: 2000, pos: 20 }, { at: 3000, pos: 80 }];

function make(actions = MAIN) {
  const tcode = { connected: true, sendAxes: vi.fn(), send: vi.fn().mockResolvedValue(true), stop: vi.fn() };
  const player = { video: { addEventListener: vi.fn(), removeEventListener: vi.fn() }, currentTime: 0, paused: false };
  const sync = new TCodeSync({
    videoPlayer: player, tcodeManager: tcode,
    funscriptEngine: { isLoaded: true, getActions: () => actions, getRawContent: () => '{}' },
  });
  sync.start();
  return { sync, tcode, player };
}
// One tick at video time `ms`; what it sent for `axis` ({pos, interval}) or null.
function tickAt(t, ms, axis = 'L0') {
  t.player.currentTime = ms / 1000;
  clock += 20;
  t.tcode.sendAxes.mockClear();
  t.sync._tick();
  const call = t.tcode.sendAxes.mock.calls[0];
  if (!call || call[0][axis] === undefined) return null;
  return { pos: call[0][axis], interval: call[2]?.[axis] };
}
// Past the first send after start (that one snaps to where the script is).
function settle(t, ms = 50, axis = 'L0') { tickAt(t, ms, axis); }

describe('applyAxisScale', () => {
  it('scales around the middle and stays 0-100', () => {
    expect(applyAxisScale(100, 100)).toBe(100);
    expect(applyAxisScale(100, 50)).toBe(75);
    expect(applyAxisScale(0, 50)).toBe(25);
    expect(applyAxisScale(50, 300)).toBe(50);
    expect(applyAxisScale(75, 200)).toBe(100);
    expect(applyAxisScale(10, 200)).toBe(0);
    expect(applyAxisScale(90, 0)).toBe(50);
    expect(applyAxisScale(90, undefined)).toBe(90);
    expect(applyAxisScale(90, 9999)).toBe(100);           // held to 400 %, then 0-100
  });
});

describe('Scale on the device', () => {
  it('L0 at 50 %: a full stroke goes 25-75', () => {
    const t = make();
    t.sync.setAxisScale('L0', 50);
    settle(t);
    expect(tickAt(t, 100).pos).toBeCloseTo(75);          // aiming at the 100 keyframe
    expect(tickAt(t, 1100).pos).toBeCloseTo(25);         // aiming at the 0 keyframe
  });

  it('the limits still hold: 200 % within limits 0-40 never leaves 0-40', () => {
    const t = make();
    t.sync.setAxisScale('L0', 200);
    t.sync.setAxisRange('L0', 0, 40);
    settle(t);
    expect(tickAt(t, 100).pos).toBeCloseTo(40);
    expect(tickAt(t, 1100).pos).toBeCloseTo(0);
  });

  it('a companion axis has its own scale', () => {
    const t = make();
    t.sync.setAxisActions('R0', TWIST);
    t.sync.setAxisScale('R0', 0);                         // flat in the middle
    settle(t, 50, 'R0');
    const sent = tickAt(t, 1100, 'R0') || tickAt(t, 1200, 'R0');
    expect(sent === null || Math.abs(sent.pos - 50) < 0.01).toBe(true);
    expect(t.sync.getAxisScale('L0')).toBe(100);         // L0 untouched
  });

  it('100 or nothing is off; values are held to 0-400', () => {
    const t = make();
    t.sync.setAxisScale('L0', 100);
    expect(t.sync._axisScale.has('L0')).toBe(false);
    t.sync.setAxisScale('L0', 900);
    expect(t.sync.getAxisScale('L0')).toBe(400);
    t.sync.setAxisScale('L0', null);
    expect(t.sync.getAxisScale('L0')).toBe(100);
  });
});

describe('Curve on the device', () => {
  it('Straight (the default): straight to the next keyframe over the time left, as before', () => {
    const t = make();
    settle(t);
    expect(tickAt(t, 100)).toEqual({ pos: 100, interval: 900 });
  });

  it('Pchip: a point on the curve one short step ahead, not the keyframe', () => {
    const t = make();
    t.sync.setAxisCurve('L0', 'pchip');
    settle(t);
    const sent = tickAt(t, 300);
    expect(sent.interval).toBe(50);
    expect(sent.pos).toBeCloseTo(pchipInterpolate(MAIN, 350), 5);
    expect(sent.pos).toBeLessThan(100);
  });

  it('Pchip: the last aim before a keyframe is the keyframe (peaks land)', () => {
    const t = make();
    t.sync.setAxisCurve('L0', 'pchip');
    settle(t);
    const sends = [];
    for (let ms = 700; ms < 1000; ms += 20) {
      const x = tickAt(t, ms);
      if (x) sends.push({ ms, ...x });
    }
    const last = sends[sends.length - 1];
    // Aimed at the 100 keyframe (or a point within the 0.5 send threshold of it), landing at 1000 ms.
    expect(last.pos).toBeGreaterThanOrEqual(99.5);
    expect(last.ms + last.interval).toBeGreaterThanOrEqual(970);
    // Every send inside the last step and a half is the keyframe itself.
    for (const x of sends.filter((y) => 1000 - y.ms <= 75)) expect(x).toMatchObject({ pos: 100, interval: 1000 - x.ms });
  });

  it('Makima follows its own curve', () => {
    const t = make([{ at: 0, pos: 0 }, { at: 500, pos: 40 }, { at: 1000, pos: 100 }, { at: 2000, pos: 0 }]);
    t.sync.setAxisCurve('L0', 'makima');
    settle(t);
    const sent = tickAt(t, 600);
    expect(sent.interval).toBe(50);
    expect(sent.pos).toBeGreaterThan(40);
    expect(sent.pos).toBeLessThan(100);
  });

  it('Step: the current keyframe is held, then a jump at the next one', () => {
    const t = make();
    t.sync.setAxisCurve('L0', 'step');
    settle(t);                                            // snaps to where the script is
    const held = tickAt(t, 400);
    expect(held === null || held.pos === 0).toBe(true);   // nothing new, or the held 0
    const jump = tickAt(t, 1010);
    expect(jump.pos).toBe(100);
    expect(jump.interval).toBeLessThanOrEqual(20);
  });

  it('a companion axis takes its own curve; the others stay straight', () => {
    const t = make();
    t.sync.setAxisActions('R0', TWIST);
    t.sync.setAxisCurve('R0', 'pchip');
    settle(t, 50, 'R0');
    t.player.currentTime = 0.3;
    clock += 20;
    t.tcode.sendAxes.mockClear();
    t.sync._tick();
    const [values, , intervals] = t.tcode.sendAxes.mock.calls[0];
    expect(intervals.R0).toBe(50);
    expect(values.L0).toBe(100);
    expect(intervals.L0).toBe(700);
  });

  it('an unknown curve is the default', () => {
    const t = make();
    t.sync.setAxisCurve('L0', 'wobbly');
    expect(t.sync.getAxisCurve('L0')).toBe('linear');
    expect(AXIS_CURVES).toEqual(['linear', 'pchip', 'makima', 'step']);
  });
});

describe('the script player shares them', () => {
  it('adoptAxisSettings shares Scale and Curve with the video engine, live', () => {
    const a = make();
    const b = make();
    b.sync.adoptAxisSettings(a.sync);
    a.sync.setAxisScale('L0', 50);
    a.sync.setAxisCurve('R0', 'step');
    expect(b.sync.getAxisScale('L0')).toBe(50);
    expect(b.sync.getAxisCurve('R0')).toBe('step');
  });
});
