// X's and Z's patterns parked after the video on the Autoblow (xander4367,
// EroScripts #503 / #505 and his main.log, 2026-12-04).
//
// What the log showed: every X or Z press uploaded the pattern first, and
// that took 3.0 to 4.3 s every time (a video script, 2.5 s plus about 0.2 s
// per 1,000 points). The Autoblow's cloud stops playing while a new script
// uploads, so X's "the video plays on through the upload" could not hold:
// the device stood still until the pattern landed, and again while the
// video's script went back up on the release.
//
// The Autoblow plays ONE uploaded script from its own clock, and a start can
// begin it at any time in it (a seek is a stop and a start). So the video's
// upload carries the patterns too, after the video's end:
//
//   [ the video's script ][ hold ][ X's pattern ][ hold ][ Z's pattern ][ hold ]
//
// A press starts the device at its pattern, the release at the video's
// current time: no upload either way, so no gap and nothing to wait behind.
// Each hold keeps the device still at the position before it, so a device
// that runs past the video's end (the 'ended' stop is a round trip) waits
// there instead of playing a pattern.
//
// Not parked (uploaded at the press, as before: autoblow-pattern.js): a
// pattern that depends on the moment (Z following the script, a random
// shape), one changed since the upload (its key no longer matches), and any
// pattern while the video's length is unknown (the patterns must start after
// the whole video, not after its script's last point).
//
// A parked loop is short (PARK_LOOP_MS, at most PARK_MAX_ACTIONS points), so
// the video's upload grows by well under a second; a hold longer than it is
// kept going by a start back into the loop, in phase (parkedJumpTarget),
// before it runs out. An ending plays once and its last position is held.

import { tileFinisherContent, holdFinisherEnd } from './orgasm-handy-engage.js';
import { limitRawScriptContent } from './device-transform-stack.js';

/** The still gap after the video and after each pattern. */
export const PARK_HOLD_MS = 10000;
/** A parked loop's target length, and its point cap. */
export const PARK_LOOP_MS = 120000;
export const PARK_MAX_ACTIONS = 2000;
/** A loop shorter than this once tiled is not parked (its re-starts would come too often). */
export const PARK_MIN_LOOP_MS = 30000;
/** How long a parked ending's last position is held, and how often a hold re-starts there. */
export const PARK_ENDING_HOLD_MS = 60000;
export const PARK_ENDING_REJUMP_MS = 50000;
/** How long before a parked loop runs out its re-start goes. */
export const PARK_REJUMP_SLACK_MS = 5000;

function actionsOf(content) {
  if (typeof content !== 'string' || !content) return null;
  let parsed;
  try { parsed = JSON.parse(content); } catch { return null; }
  if (!parsed || !Array.isArray(parsed.actions)) return null;
  const actions = parsed.actions
    .filter((a) => a && Number.isFinite(a.at) && Number.isFinite(a.pos))
    .sort((a, b) => a.at - b.at);
  return { parsed, actions };
}

/**
 * The key a parked pattern is found by at the press: the same pattern, the
 * same way (loop or ending), the same output limit and the same range.
 * Anything else goes up at the press. No range keeps the key it had before
 * the range existed.
 * @param {string} rawContent — the pattern's funscript JSON
 * @param {{once?: boolean, cutoff?: object|null, range?: object|null}} [opts]
 */
export function parkedKey(rawContent, { once = false, cutoff = null, range = null } = {}) {
  const r = range ? `r=${JSON.stringify(range)}|` : '';
  return `${once === true ? 'once' : 'loop'}|${JSON.stringify(cutoff ?? null)}|${r}${String(rawContent ?? '')}`;
}

/**
 * One pattern made ready to park: a loop tiled short, or an ending with its
 * end held, squashed into the Autoblow's range and clamped to its limit. Null when it cannot be parked
 * (unreadable, no length, or a loop that cannot be tiled to at least
 * PARK_MIN_LOOP_MS of whole loops within the point cap).
 * @returns {{actions: Array<{at: number, pos: number}>, lengthMs: number, loopMs: number|null, onceMs: number|null}|null}
 */
export function parkablePattern(rawContent, { once = false, cutoff = null, range = null } = {}) {
  const limits = { range: range ?? null, cutoff: cutoff ?? null };
  const raw = actionsOf(rawContent);
  if (!raw || raw.actions.length === 0) return null;
  const lastAt = raw.actions[raw.actions.length - 1].at;
  if (once === true) {
    const held = actionsOf(limitRawScriptContent(holdFinisherEnd(rawContent, PARK_ENDING_HOLD_MS), limits));
    if (!held || held.actions.length === 0) return null;
    return { actions: held.actions, lengthMs: held.actions[held.actions.length - 1].at, loopMs: null, onceMs: lastAt };
  }
  if (raw.actions.length < 2 || !(lastAt > 0)) return null;
  const tiled = actionsOf(limitRawScriptContent(tileFinisherContent(rawContent, PARK_LOOP_MS, PARK_MAX_ACTIONS), limits));
  if (!tiled || tiled.actions.length < 2) return null;
  // Only whole loops count: the point cap may cut the last one short.
  const wholeMs = Math.floor(tiled.actions[tiled.actions.length - 1].at / lastAt) * lastAt;
  if (wholeMs < lastAt || wholeMs < PARK_MIN_LOOP_MS) return null;
  return { actions: tiled.actions.filter((a) => a.at <= wholeMs), lengthMs: wholeMs, loopMs: lastAt, onceMs: null };
}

/**
 * The video's script with the patterns parked after it.
 *
 * @param {string} videoContent — the video's script as it goes up (limits and filler baked in)
 * @param {Array<{feature: string, content: string, once?: boolean, cutoff?: object|null, range?: object|null}>} patterns
 * @param {{videoEndMs: number}} opts — the video's length: the patterns start after it
 * @returns {{content: string, slots: Object<string, {key: string, startMs: number, lengthMs: number, loopMs: number|null, onceMs: number|null, points: number}>}|null}
 *   null when nothing can be parked (the video's script is then sent as it is)
 */
export function composeParkedScript(videoContent, patterns, { videoEndMs } = {}) {
  if (!Array.isArray(patterns) || patterns.length === 0) return null;
  if (!Number.isFinite(videoEndMs) || videoEndMs <= 0) return null;
  const video = actionsOf(videoContent);
  if (!video) return null;
  const out = video.actions.map((a) => ({ ...a }));
  const lastVideo = out[out.length - 1] || null;
  let lastAt = lastVideo ? lastVideo.at : 0;
  let lastPos = lastVideo ? lastVideo.pos : 50;
  let cursor = Math.max(lastAt, Math.round(videoEndMs)) + PARK_HOLD_MS;
  const slots = {};
  const hold = () => {
    // Still at the last position until the next part: two equal points.
    if (cursor - 1 > lastAt) out.push({ at: cursor - 1, pos: lastPos });
  };
  hold();
  for (const p of patterns) {
    if (!p || typeof p.feature !== 'string' || slots[p.feature]) continue;
    const ready = parkablePattern(p.content, { once: p.once === true, cutoff: p.cutoff ?? null, range: p.range ?? null });
    if (!ready) continue;
    const startMs = cursor;
    for (const a of ready.actions) out.push({ ...a, at: startMs + a.at });
    const last = ready.actions[ready.actions.length - 1];
    lastAt = startMs + last.at;
    lastPos = last.pos;
    slots[p.feature] = {
      key: parkedKey(p.content, { once: p.once === true, cutoff: p.cutoff ?? null, range: p.range ?? null }),
      startMs,
      lengthMs: ready.lengthMs,
      loopMs: ready.loopMs,
      onceMs: ready.onceMs,
      points: ready.actions.length,
    };
    cursor = startMs + ready.lengthMs + PARK_HOLD_MS;
    hold();
  }
  if (Object.keys(slots).length === 0) return null;
  return { content: JSON.stringify({ ...video.parsed, actions: out }), slots };
}

/**
 * Where a parked pattern is `elapsedMs` after it was started: a loop in
 * phase, an ending on its course and then on its held end.
 */
export function parkedJumpTarget(slot, elapsedMs) {
  const e = Math.max(0, Number(elapsedMs) || 0);
  if (slot.loopMs) return Math.round(slot.startMs + (e % slot.loopMs));
  return Math.round(slot.startMs + Math.min(e, (slot.onceMs || 0) + 1000));
}

/** How often a hold on a parked pattern is started again before it runs out. */
export function parkedRejumpEveryMs(slot) {
  if (!slot.loopMs) return PARK_ENDING_REJUMP_MS;
  const whole = Math.floor((slot.lengthMs - PARK_REJUMP_SLACK_MS) / slot.loopMs) * slot.loopMs;
  return Math.max(slot.loopMs, whole);
}
