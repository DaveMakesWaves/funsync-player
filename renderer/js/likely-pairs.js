// Likely video / script pairs (pallokala2, forum #508, 2026-12-06: "likely
// script pairs with different names, offered to rename"; Dave 2026-12-10:
// pair without touching files, a separate per-pair "Rename script to match").
//
// The scan pairs a script with a video by name; a script named differently
// from its video (a scripter's own title, a re-release) stays unpaired. This
// finds the unpaired videos and the unpaired scripts that probably belong
// together:
//   - the length: the script ends near the end of the video (a script often
//     stops a little before the credits, never well after the video ends);
//   - the name: the same fuzzy score Associate ranks with (fuzzy-match.js).
// Each video and each script is used once (best pairs first). Nothing is
// written here.
//
// Pure: no DOM, no IPC.

import { fuzzyMatchScore, buildIdf } from './fuzzy-match.js';
import { compareNames } from './library-search.js';

/** The script's length: its last action's time, ms; null when it has none. */
export function scriptLengthMs(actions) {
  if (!Array.isArray(actions) || actions.length === 0) return null;
  let last = 0;
  for (const a of actions) {
    const at = Number(a?.at);
    if (Number.isFinite(at) && at > last) last = at;
  }
  return last > 0 ? last : null;
}

/**
 * Does a script of `scriptMs` fit a video of `videoSec`? It may end up to
 * max(10 s, 3 %) before the video ends (credits, an outro), and at most 3 s
 * after it (a last point placed on the end).
 */
export function lengthsMatch(videoSec, scriptMs) {
  const v = Number(videoSec) * 1000;
  const s = Number(scriptMs);
  if (!(v > 0) || !(s > 0)) return false;
  const before = v - s;
  return before >= -3000 && before <= Math.max(10000, v * 0.03);
}

/** A name score this high is a likely pair on its own (Associate's suggestion bar is about here). */
export const NAME_ONLY_SCORE = 55;
/** With the length matching, a name score from here is enough. */
export const NAME_WITH_LENGTH_SCORE = 15;

/**
 * The likely pairs, best first.
 * @param {Array<{path: string, name: string, duration?: number}>} videos  unpaired videos
 * @param {Array<{path: string, name: string, lengthMs?: number|null}>} scripts  unpaired scripts
 * @returns {Array<{video: object, script: object, nameScore: number, lengthMatch: boolean, score: number}>}
 */
export function findLikelyPairs(videos, scripts) {
  const vs = (Array.isArray(videos) ? videos : []).filter((v) => v && typeof v.path === 'string' && v.name);
  const ss = (Array.isArray(scripts) ? scripts : []).filter((s) => s && typeof s.path === 'string' && s.name);
  if (vs.length === 0 || ss.length === 0) return [];
  const idf = buildIdf([...vs.map((v) => v.name), ...ss.map((s) => s.name)]);
  const candidates = [];
  for (const v of vs) {
    for (const s of ss) {
      const nameScore = Math.round(fuzzyMatchScore(v.name, s.name, idf));
      const lengthMatch = lengthsMatch(v.duration, s.lengthMs);
      if (!(nameScore >= NAME_ONLY_SCORE || (lengthMatch && nameScore >= NAME_WITH_LENGTH_SCORE))) continue;
      candidates.push({ video: v, script: s, nameScore, lengthMatch, score: nameScore + (lengthMatch ? 40 : 0) });
    }
  }
  candidates.sort((a, b) => b.score - a.score || compareNames(a.video.name, b.video.name));
  const usedV = new Set();
  const usedS = new Set();
  const out = [];
  for (const c of candidates) {
    if (usedV.has(c.video.path) || usedS.has(c.script.path)) continue;
    usedV.add(c.video.path);
    usedS.add(c.script.path);
    out.push(c);
  }
  return out;
}

/**
 * The name a script would get to match its video: the video's own name with
 * `.funscript`, in the script's own folder. Null when it already has it.
 */
export function matchingScriptName(videoName, scriptName) {
  const base = String(videoName || '').replace(/\.[^./\\]+$/, '');
  if (!base) return null;
  const want = `${base}.funscript`;
  return want.toLowerCase() === String(scriptName || '').toLowerCase() ? null : want;
}
