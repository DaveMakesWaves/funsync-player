/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// X's and Z's patterns parked after the video on the Autoblow (xander4367,
// EroScripts #503 / #505 and his main.log, 2026-12-04: every press waited 3
// to 4.3 s for an upload, the device standing still meanwhile). The REAL
// composer (autoblow-park.js): what goes up with the video's script, where
// each pattern sits, and where a long hold is started again.
import { describe, it, expect } from 'vitest';
import {
  composeParkedScript, parkablePattern, parkedKey, parkedJumpTarget, parkedRejumpEveryMs,
  PARK_HOLD_MS, PARK_LOOP_MS, PARK_MAX_ACTIONS, PARK_ENDING_HOLD_MS, PARK_ENDING_REJUMP_MS, PARK_MIN_LOOP_MS,
} from '../../renderer/js/autoblow-park.js';

const VIDEO = JSON.stringify({ version: '1.0', inverted: false, range: 90, actions: [
  { at: 0, pos: 10 }, { at: 1000, pos: 90 }, { at: 5000, pos: 40 },
] });
// A 600 ms loop, and an ending of 900 ms.
const LOOP = JSON.stringify({ actions: [{ at: 0, pos: 0 }, { at: 300, pos: 100 }, { at: 600, pos: 0 }] });
const ENDING = JSON.stringify({ actions: [{ at: 0, pos: 20 }, { at: 400, pos: 80 }, { at: 900, pos: 60 }] });

const parse = (c) => JSON.parse(c);
const inOrder = (actions) => actions.every((a, i) => i === 0 || a.at > actions[i - 1].at);

describe('the video\'s upload with the patterns parked after it', () => {
  it('the video\'s script is unchanged; the patterns start after the WHOLE video (not its last point), a still hold before each', () => {
    const out = composeParkedScript(VIDEO, [
      { feature: 'orgasm', content: LOOP, once: false, cutoff: null },
      { feature: 'edge', content: ENDING, once: true, cutoff: null },
    ], { videoEndMs: 60000 });
    const up = parse(out.content);
    // Its other fields as they were.
    expect([up.version, up.inverted, up.range]).toEqual(['1.0', false, 90]);
    expect(up.actions.slice(0, 3)).toEqual(parse(VIDEO).actions);
    expect(inOrder(up.actions)).toBe(true);
    // The video ends at 60 s (its script at 5 s): X's loop from 70 s.
    const x = out.slots.orgasm;
    expect(x.startMs).toBe(60000 + PARK_HOLD_MS);
    // Still at the last position from the script's end to the pattern: 40 then 40.
    expect(up.actions[3]).toEqual({ at: x.startMs - 1, pos: 40 });
    // The loop tiled to whole loops, about two minutes.
    expect(x.loopMs).toBe(600);
    expect(x.lengthMs % 600).toBe(0);
    expect(x.lengthMs).toBeGreaterThanOrEqual(PARK_LOOP_MS - 600);
    expect(x.points).toBeLessThanOrEqual(PARK_MAX_ACTIONS);
    const xPoints = up.actions.filter((a) => a.at >= x.startMs && a.at <= x.startMs + x.lengthMs);
    expect(xPoints[0]).toEqual({ at: x.startMs, pos: 0 });
    expect(xPoints.at(-1).at).toBe(x.startMs + x.lengthMs);
    // Z's ending after X's loop and its own hold; its end held for a minute.
    const z = out.slots.edge;
    expect(z.startMs).toBe(x.startMs + x.lengthMs + PARK_HOLD_MS);
    expect(z.onceMs).toBe(900);
    expect(z.lengthMs).toBe(900 + PARK_ENDING_HOLD_MS);
    // The script ends still, after Z's hold.
    expect(up.actions.at(-1)).toEqual({ at: z.startMs + z.lengthMs + PARK_HOLD_MS - 1, pos: 60 });
  });

  it('a video whose script runs past the length given: after the script', () => {
    const out = composeParkedScript(VIDEO, [{ feature: 'orgasm', content: LOOP }], { videoEndMs: 3000 });
    expect(out.slots.orgasm.startMs).toBe(5000 + PARK_HOLD_MS);
  });

  it('the Autoblow\'s output limit is baked into the parked pattern', () => {
    const out = composeParkedScript(VIDEO, [{ feature: 'orgasm', content: LOOP, cutoff: { min: 20, max: 80 } }], { videoEndMs: 60000 });
    const x = out.slots.orgasm;
    const xs = parse(out.content).actions.filter((a) => a.at >= x.startMs && a.at <= x.startMs + x.lengthMs);
    expect(Math.min(...xs.map((a) => a.pos))).toBeGreaterThanOrEqual(20);
    expect(Math.max(...xs.map((a) => a.pos))).toBeLessThanOrEqual(80);
  });

  it('nothing is parked (null: the script goes up as it is) without the video\'s length, without patterns, or with an unreadable script', () => {
    const p = [{ feature: 'orgasm', content: LOOP }];
    expect(composeParkedScript(VIDEO, p, {})).toBeNull();
    expect(composeParkedScript(VIDEO, p, { videoEndMs: NaN })).toBeNull();
    expect(composeParkedScript(VIDEO, p, { videoEndMs: 0 })).toBeNull();
    expect(composeParkedScript(VIDEO, [], { videoEndMs: 60000 })).toBeNull();
    expect(composeParkedScript('not json', p, { videoEndMs: 60000 })).toBeNull();
    expect(composeParkedScript(VIDEO, [{ feature: 'orgasm', content: '{"actions":[]}' }], { videoEndMs: 60000 })).toBeNull();
  });

  it('a pattern that cannot be parked is left out; the others are still parked', () => {
    const out = composeParkedScript(VIDEO, [
      { feature: 'orgasm', content: 'nonsense' },
      { feature: 'edge', content: LOOP },
    ], { videoEndMs: 60000 });
    expect(Object.keys(out.slots)).toEqual(['edge']);
  });
});

describe('which patterns can be parked', () => {
  it('a loop too dense to make half a minute of whole loops within the point cap goes up at the press instead', () => {
    // 10 ms between points: 2,000 points are 20 s.
    const dense = JSON.stringify({ actions: Array.from({ length: 101 }, (_, i) => ({ at: i * 10, pos: i % 2 ? 90 : 10 })) });
    expect(parkablePattern(dense)).toBeNull();
    expect(PARK_MIN_LOOP_MS).toBe(30000);
  });

  it('a long loop (over the two minutes) is parked whole, once', () => {
    const long = JSON.stringify({ actions: [{ at: 0, pos: 0 }, { at: 90000, pos: 100 }, { at: 180000, pos: 0 }] });
    const p = parkablePattern(long);
    expect(p.loopMs).toBe(180000);
    expect(p.lengthMs).toBe(180000);
  });
});

describe('the key a press finds its parked pattern by', () => {
  it('the same pattern, the same way and the same limit match; anything else does not', () => {
    const k = parkedKey(LOOP, { once: false, cutoff: { min: 0, max: 100 } });
    expect(parkedKey(LOOP, { once: false, cutoff: { min: 0, max: 100 } })).toBe(k);
    expect(parkedKey(LOOP, { once: true, cutoff: { min: 0, max: 100 } })).not.toBe(k);
    expect(parkedKey(LOOP, { once: false, cutoff: { min: 10, max: 100 } })).not.toBe(k);
    expect(parkedKey(ENDING, { once: false, cutoff: { min: 0, max: 100 } })).not.toBe(k);
  });
});

describe('a hold longer than the parked pattern', () => {
  const loop = { startMs: 100000, lengthMs: 120000, loopMs: 600, onceMs: null };
  const ending = { startMs: 300000, lengthMs: 900 + PARK_ENDING_HOLD_MS, loopMs: null, onceMs: 900 };

  it('a loop is started again in phase, inside its whole loops, before it runs out', () => {
    expect(parkedJumpTarget(loop, 0)).toBe(100000);
    expect(parkedJumpTarget(loop, 1550)).toBe(100000 + 350);
    const every = parkedRejumpEveryMs(loop);
    expect(every % 600).toBe(0);
    expect(every).toBeLessThanOrEqual(120000 - 5000);
    // The target never leaves the slot, however long the hold.
    for (const e of [every, every * 7 + 123, 3600000]) {
      const at = parkedJumpTarget(loop, e);
      expect(at).toBeGreaterThanOrEqual(loop.startMs);
      expect(at).toBeLessThan(loop.startMs + loop.loopMs);
    }
  });

  it('an ending plays on its course, then stays on its held end', () => {
    expect(parkedJumpTarget(ending, 400)).toBe(300400);
    expect(parkedJumpTarget(ending, 600000)).toBe(300000 + 900 + 1000);
    expect(parkedRejumpEveryMs(ending)).toBe(PARK_ENDING_REJUMP_MS);
    expect(PARK_ENDING_REJUMP_MS).toBeLessThan(PARK_ENDING_HOLD_MS);
  });
});
