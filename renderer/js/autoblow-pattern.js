// Patterns on the Autoblow (Ultra and VacuGlide 2): the Orgasm Switch's
// finisher (X), Edge Hold's "Play a pattern" (Z) and a Settings Test
// (xander4367 #466, 2026-11-30: X and the Test did nothing on an Autoblow
// Ultra, and a Z pattern only stopped it).
//
// The Autoblow plays one uploaded script from its own clock, like the
// Handy's HSSP, so there is no live position to push: the pattern is
// uploaded and started instead, the way the Handy's finisher is
// (orgasm-handy-engage.js). The same shape goes up:
//   - a loop is TILED back to back to ~10 min (tileFinisherContent), the
//     same "device-side loop" with no loop state left on the device to undo
//     (the API has a loop flag, PUT sync-script/loop, but the video's script
//     would then loop too unless every release cleared it);
//   - an ending plays once and its last position is carried on
//     (holdFinisherEnd);
//   - the Autoblow's range and output limit are baked in
//     (limitRawScriptContent: rescale, then clamp), as for its video
//     uploads. The Autoblow has no invert.
//
// PARKED (xander4367's log, 2026-12-04: each upload at a press took 3 to
// 4.3 s, and the Autoblow stands still while one lands): when the video's
// upload already carries this pattern after the video's end
// (autoblow-park.js), the engage only starts the device there and the
// release starts it back at the video's time. Nothing is uploaded either way.
//
// ORDER CONTRACT. app.js runs every engage and release for the Autoblow on
// one queue (`_autoblowPatternQueue`), so two never interleave on the device:
//   engage:  uploadPattern → (still current?) → syncStart(0)
//   release: syncStop (unless the video's engine already has the device
//            back) → endPatternHold(restore) → the caller starts the engine.
// The upload goes on AutoblowSync's own upload chain (FT-116), so a video
// upload asked for before it lands first, and one asked for during the hold
// waits for the release (AutoblowSync.uploadScript).

import { tileFinisherContent, holdFinisherEnd } from './orgasm-handy-engage.js';
import { limitRawScriptContent } from './device-transform-stack.js';

/**
 * What the Autoblow is sent for a pattern: tiled (or, for an ending, its
 * end held), then squashed into the Autoblow's range and clamped to its
 * output limit.
 * @param {string} rawContent — the pattern's funscript JSON
 * @param {{once?: boolean, cutoff?: {min: number, max: number}|null, range?: {min: number, max: number}|null}} [opts]
 * @returns {string}
 */
export function autoblowPatternContent(rawContent, { once = false, cutoff = null, range = null } = {}) {
  return limitRawScriptContent(
    once === true ? holdFinisherEnd(rawContent) : tileFinisherContent(rawContent),
    { range: range ?? null, cutoff: cutoff ?? null },
  );
}

/**
 * Put a pattern on the Autoblow and start it. Returns a status for tests
 * and the log:
 *   'playing' — the pattern is uploaded and started
 *   'stale'   — released before the start was sent (nothing started)
 *   'failed'  — the upload failed or a newer upload took the device
 *   'error'   — a step threw
 *
 * @param {object} deps
 * @param {object} deps.autoblowSync — needs { uploadPattern }
 * @param {object} deps.autoblowManager — needs { syncStart }
 * @param {string} deps.content — the pattern's funscript JSON
 * @param {{min: number, max: number}|null} [deps.cutoff]
 * @param {{min: number, max: number}|null} [deps.range] — the Autoblow's range (rescale)
 * @param {boolean} [deps.once] — an ending: plays once, holds its end
 * @param {() => boolean} deps.isCurrent — false once this hold was released
 * @param {string} [deps.logTag] — 'OrgasmSwitch', 'EdgeHold' or 'PatternTest'
 * @param {object} [deps.slot] — the pattern's parked slot (AutoblowSync.parkedSlot): started, not uploaded
 * @param {object} [deps.token] — the hold's token (needed with `slot`)
 * @returns {Promise<'playing'|'stale'|'failed'|'error'>}
 */
export async function engageAutoblowPattern({
  autoblowSync, autoblowManager, content, cutoff = null, range = null, once = false, isCurrent, logTag = 'OrgasmSwitch',
  slot = null, token = null,
}) {
  try {
    if (!isCurrent()) return 'stale';
    if (slot && token) {
      const started = await autoblowSync.playParked(token, slot);
      if (!started || !isCurrent()) return 'stale';
      console.log(`[${logTag}] Autoblow playing the parked ${once ? 'ending' : 'pattern'} (no upload)`);
      return 'playing';
    }
    const ok = await autoblowSync.uploadPattern(autoblowPatternContent(content, { once, cutoff, range }));
    if (!isCurrent()) return 'stale';   // released during the upload
    if (!ok) {
      console.warn(`[${logTag}] Autoblow: the pattern upload failed`);
      return 'failed';
    }
    await autoblowManager.syncStart(0);
    console.log(`[${logTag}] Autoblow playing the ${once ? 'ending' : 'pattern'}`);
    return 'playing';
  } catch (e) {
    console.warn(`[${logTag}] Autoblow pattern engage error:`, e?.message || e);
    return 'error';
  }
}

/**
 * End a pattern hold on the Autoblow: stop the device, then (with
 * `restore`) put the video's script back up. Never rejects.
 *
 * The stop is skipped when the video's engine already has the device back
 * (a new video's script went up after the hold ended without a restore: a
 * stop now would stop that video).
 *
 * @param {object} deps
 * @param {object} deps.autoblowSync — needs { endPatternHold, _active, scriptReady }
 * @param {object} deps.autoblowManager — needs { syncStop }
 * @param {object} deps.token — the hold's token (beginPatternHold)
 * @param {boolean} [deps.restore] — the video's engine is to run again
 * @param {string} [deps.logTag]
 * @returns {Promise<boolean>} true when the video's script is back up
 */
export async function releaseAutoblowPattern({ autoblowSync, autoblowManager, token, restore = false, logTag = 'OrgasmSwitch' }) {
  try {
    const videoHasIt = autoblowSync._active && autoblowSync.scriptReady && autoblowSync.patternOwner !== token;
    if (!videoHasIt) await autoblowManager.syncStop();
    return await autoblowSync.endPatternHold(token, { restore });
  } catch (e) {
    console.warn(`[${logTag}] Autoblow pattern release error:`, e?.message || e);
    return false;
  }
}
