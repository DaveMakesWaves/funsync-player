/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Forum #486 (ZeroScripts: "A filter or badge for scripts that spend more
// than X% of their time above a speed limit would show which device a script
// suits"; Dave 2026-12-04). renderer/js/device-fit.js.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import {
  FIT_DEVICES, deviceCap, OVER_CAP_SPEEDS, overCapShares, isOverCapRecord, overShare,
  emptySpeedFit, normalizeSpeedFit, speedFitActive, applySpeedFit, clampPercent, DEFAULT_TOO_FAST_PERCENT,
} from '../../renderer/js/device-fit.js';

describe('the devices and their top speeds', () => {
  it('Handy 2 320, Handy 2 Pro 360, Handy 1 364, Handy 2 Pro overclocked 640 u/s, slowest first', () => {
    expect(FIT_DEVICES.map(deviceCap)).toEqual([320, 360, 364, 640]);
    expect(OVER_CAP_SPEEDS).toEqual([320, 360, 364, 640]);
    expect(deviceCap('nope')).toBeNull();
  });
});

describe('overCapShares: the share of MOVING time over each top speed (permille)', () => {
  it('worked by hand: 400 u/s for 250 ms, 100 u/s for 1000 ms -> a fifth over 320/360/364, none over 640', () => {
    expect(overCapShares([{ at: 0, pos: 0 }, { at: 250, pos: 100 }, { at: 1250, pos: 0 }]))
      .toEqual({ 320: 200, 360: 200, 364: 200, 640: 0 });
  });

  it('holds are not moving time; exactly the top speed is not over it', () => {
    // 320 u/s for 250 ms, then a 10 s hold.
    expect(overCapShares([{ at: 0, pos: 0 }, { at: 250, pos: 80 }, { at: 10250, pos: 80 }]))
      .toEqual({ 320: 0, 360: 0, 364: 0, 640: 0 });
  });

  it('the parity fixture (the backend’s _compute_over_cap answers the same)', () => {
    const { cases } = JSON.parse(fs.readFileSync('tests/fixtures/over-cap-parity.json', 'utf8'));
    expect(cases.length).toBeGreaterThan(5);
    for (const c of cases) expect(overCapShares(c.actions), c.name).toEqual(c.expect);
  });

  it('isOverCapRecord / overShare', () => {
    const rec = { 320: 50, 360: 20, 364: 20, 640: 0 };
    expect(isOverCapRecord(rec)).toBe(true);
    expect(isOverCapRecord({ 320: 1 })).toBe(false);
    expect(isOverCapRecord(null)).toBe(false);
    expect(overShare(rec, 'handy2')).toBe(50);
    expect(overShare(rec, 'handy2ProOverclocked')).toBe(0);
    expect(overShare(null, 'handy2')).toBeNull();
    expect(overShare(rec, 'nope')).toBeNull();
  });
});

describe('the filter', () => {
  const shares = (n320, n360, n364, n640) => ({ 320: n320, 360: n360, 364: n364, 640: n640 });
  const V = [
    { path: 'slow', hasFunscript: true, overCap: shares(0, 0, 0, 0) },
    { path: 'a bit fast', hasFunscript: true, overCap: shares(30, 0, 0, 0) },        // 3% over Handy 2
    { path: 'pro only', hasFunscript: true, overCap: shares(400, 40, 30, 0) },       // 4% over Pro
    { path: 'overclock', hasFunscript: true, overCap: shares(800, 700, 690, 10) },
    { path: 'unknown yet', hasFunscript: true },
    { path: 'no script', hasFunscript: false, overCap: shares(0, 0, 0, 0) },
  ];
  const run = (state) => applySpeedFit(V, state).map((v) => v.path);

  it('off (no device): everything, as a new array', () => {
    expect(run(emptySpeedFit())).toEqual(V.map((v) => v.path));
    expect(speedFitActive(emptySpeedFit())).toBe(false);
  });

  it('fits: at most X% of moving time over its top speed; unknown and script-less are in neither', () => {
    expect(run({ device: 'handy2', show: 'fits', percent: 5 })).toEqual(['slow', 'a bit fast']);
    expect(run({ device: 'handy2', show: 'fits', percent: 0 })).toEqual(['slow']);
    expect(run({ device: 'handy2Pro', show: 'fits', percent: 5 })).toEqual(['slow', 'a bit fast', 'pro only']);
    expect(run({ device: 'handy2ProOverclocked', show: 'fits', percent: 5 })).toEqual(['slow', 'a bit fast', 'pro only', 'overclock']);
  });

  it('too fast: more than X%; "made for the Pro" is too fast for Handy 2 and fits the Pro', () => {
    expect(run({ device: 'handy2', show: 'tooFast', percent: 5 })).toEqual(['pro only', 'overclock']);
    const tooFastForH2 = new Set(run({ device: 'handy2', show: 'tooFast', percent: 5 }));
    expect(run({ device: 'handy2Pro', show: 'fits', percent: 5 }).filter((p) => tooFastForH2.has(p))).toEqual(['pro only']);
  });

  it('normalize: unknown device off, unknown show fits, the percent a whole 0-100', () => {
    expect(normalizeSpeedFit({ device: 'x', show: 'y', percent: 'z' })).toEqual({ device: null, show: 'fits', percent: DEFAULT_TOO_FAST_PERCENT });
    expect(normalizeSpeedFit({ device: 'handy1', show: 'tooFast', percent: 12.6 })).toEqual({ device: 'handy1', show: 'tooFast', percent: 13 });
    expect(clampPercent(-4)).toBe(0);
    expect(clampPercent(250)).toBe(100);
    expect(normalizeSpeedFit(null)).toEqual(emptySpeedFit());
  });
});
