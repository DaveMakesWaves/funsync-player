// "Too fast for my device" (forum #486, ZeroScripts: "A filter or badge for
// scripts that spend more than X% of their time above a speed limit would
// show which device a script suits (Handy / Handy 2 / Handy 2 Pro)"; Dave
// 2026-12-04).
//
// Each script's share of MOVING time spent faster than each device's top
// speed at full stroke (device-speed-caps.js), in permille. The backend's
// speed probe computes it with the speed stats (routes/media.py
// _compute_over_cap, the twin of overCapShares: change both; the fixture
// tests/fixtures/over-cap-parity.json pins them) and the library caches it
// beside them (library.speedStatsCache[script].overCap).
//
// The library's Filters picker then keeps the scripts a device can play
// (over its top speed for at most X% of the moving time) or the ones too fast
// for it. Session-only, like the other filters there.
//
// Pure: no DOM.

import { DEVICE_SPEEDS, capAtWindow } from './device-speed-caps.js';

/** The devices the filter offers, slowest first. */
export const FIT_DEVICES = Object.freeze(['handy2', 'handy2Pro', 'handy1', 'handy2ProOverclocked']);

/** A device's top speed at full stroke, units/s (null for an unknown id). */
export function deviceCap(id) {
  const d = DEVICE_SPEEDS[id];
  return d ? capAtWindow(d.mmPerSecond, d.strokeMm) : null;
}

/** The speeds the shares are kept for (every offered device's cap), ascending: 320, 360, 364, 640. */
export const OVER_CAP_SPEEDS = Object.freeze([...new Set(FIT_DEVICES.map(deviceCap))].sort((a, b) => a - b));

/**
 * The share of moving time each script spends faster than each speed in
 * OVER_CAP_SPEEDS, in permille (0-1000). A pair of actions moves when its
 * time goes forward and its position changes (the speed stats' rule); a hold
 * is not moving time. No moving time: every share 0.
 * @param {{at: number, pos: number}[]} actions
 * @returns {Object<string, number>} e.g. {"320": 12, "360": 4, "364": 3, "640": 0}
 */
export function overCapShares(actions) {
  const over = OVER_CAP_SPEEDS.map(() => 0);
  let moving = 0;
  const list = Array.isArray(actions) ? actions : [];
  for (let i = 1; i < list.length; i += 1) {
    const dt = Number(list[i]?.at) - Number(list[i - 1]?.at);
    if (!(dt > 0)) continue;
    const dp = Math.abs(Number(list[i]?.pos) - Number(list[i - 1]?.pos));
    if (!(dp > 0)) continue;
    const speed = (dp / dt) * 1000;
    moving += dt;
    for (let k = 0; k < OVER_CAP_SPEEDS.length; k += 1) {
      if (speed > OVER_CAP_SPEEDS[k]) over[k] += dt;
    }
  }
  const out = {};
  OVER_CAP_SPEEDS.forEach((cap, k) => {
    out[String(cap)] = moving > 0 ? Math.round((over[k] / moving) * 1000) : 0;
  });
  return out;
}

/** Is this a whole overCap record (a share for every speed)? */
export function isOverCapRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return OVER_CAP_SPEEDS.every((cap) => Number.isFinite(value[String(cap)]) && value[String(cap)] >= 0);
}

/** A device's share (permille) from a script's record, or null when unknown. */
export function overShare(overCap, deviceId) {
  const cap = deviceCap(deviceId);
  if (cap == null || !isOverCapRecord(overCap)) return null;
  return overCap[String(cap)];
}

export const SPEED_FIT_SHOWS = Object.freeze(['fits', 'tooFast']);
export const DEFAULT_TOO_FAST_PERCENT = 5;

/** The percent as kept: a whole number 0-100, else the default. */
export function clampPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_TOO_FAST_PERCENT;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** A filter that filters nothing. Session-only: never stored. */
export function emptySpeedFit() {
  return { device: null, show: 'fits', percent: DEFAULT_TOO_FAST_PERCENT };
}

/** The filter as kept: a known device or null, a known show, a whole percent. */
export function normalizeSpeedFit(state) {
  const s = state && typeof state === 'object' ? state : {};
  return {
    device: FIT_DEVICES.includes(s.device) ? s.device : null,
    show: SPEED_FIT_SHOWS.includes(s.show) ? s.show : 'fits',
    percent: clampPercent(s.percent ?? DEFAULT_TOO_FAST_PERCENT),
  };
}

/** Is it narrowing anything (a device picked)? */
export function speedFitActive(state) {
  return !!state && FIT_DEVICES.includes(state.device);
}

/**
 * Keep the videos the filter lets through. `fits`: a script over the
 * device's top speed for at most `percent`% of its moving time; `tooFast`:
 * more than that. A video with no script, or whose shares are not known yet,
 * is in neither (it cannot be said). Order is kept; a new array.
 * @param {Array<{hasFunscript?: boolean, overCap?: object}>} videos
 * @param {{device: string, show: string, percent: number}} state
 */
export function applySpeedFit(videos, state) {
  if (!Array.isArray(videos)) return [];
  const s = normalizeSpeedFit(state);
  if (!s.device) return videos.slice();
  const limit = s.percent * 10; // permille
  return videos.filter((v) => {
    if (!v || !v.hasFunscript) return false;
    const share = overShare(v.overCap, s.device);
    if (share == null) return false;
    return s.show === 'tooFast' ? share > limit : share <= limit;
  });
}
