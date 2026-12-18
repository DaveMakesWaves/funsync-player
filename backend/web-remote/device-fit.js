// The phone's Device speed filter (2026-12-10): the desktop's rules
// (renderer/js/device-fit.js, forum #486), over the shares /api/remote/videos
// sends (`overCap`, permille of moving time over each device's top speed).
// Twin: change both. tests/unit/web-remote-device-fit.test.js pins them equal.
//
// Pure: no DOM.

/** The devices offered, slowest first (desktop FIT_DEVICES). */
export const FIT_DEVICES = Object.freeze(['handy2', 'handy2Pro', 'handy1', 'handy2ProOverclocked']);

/** Each device's top speed at full stroke, units/s (desktop deviceCap). */
export const DEVICE_CAPS = Object.freeze({ handy2: 320, handy2Pro: 360, handy1: 364, handy2ProOverclocked: 640 });

/** The product names (desktop device-speed-caps.js labels); the overclocked one is said through t(). */
export const DEVICE_NAMES = Object.freeze({ handy2: 'Handy 2', handy2Pro: 'Handy 2 Pro', handy1: 'Handy 1' });

export const SPEED_FIT_SHOWS = Object.freeze(['fits', 'tooFast']);
export const DEFAULT_TOO_FAST_PERCENT = 5;

/** The percent as kept: a whole number 0-100, else the default. */
export function clampPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_TOO_FAST_PERCENT;
  return Math.max(0, Math.min(100, Math.round(n)));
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

/** A whole shares record: a non-negative number for every device's speed. */
export function isOverCapRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(DEVICE_CAPS).every((cap) => Number.isFinite(value[String(cap)]) && value[String(cap)] >= 0);
}

/**
 * The videos the filter lets through, as the desktop's applySpeedFit: `fits`
 * keeps a script over the device's top speed for at most `percent`% of its
 * moving time, `tooFast` the rest; a video with no script or no shares yet is
 * in neither. Order kept; a new array.
 */
export function applySpeedFit(videos, state) {
  if (!Array.isArray(videos)) return [];
  const s = normalizeSpeedFit(state);
  if (!s.device) return videos.slice();
  const limit = s.percent * 10;
  const cap = String(DEVICE_CAPS[s.device]);
  return videos.filter((v) => {
    if (!v || !v.hasFunscript || !isOverCapRecord(v.overCap)) return false;
    const share = v.overCap[cap];
    return s.show === 'tooFast' ? share > limit : share <= limit;
  });
}

/** Scripted videos whose shares are not known yet (the phone asks and polls while any are left). */
export function sharesMissing(videos) {
  return (Array.isArray(videos) ? videos : []).filter((v) => v && v.hasFunscript && !isOverCapRecord(v.overCap)).length;
}
