// A silent track that stands in for a video (forum #523, powerkool
// 2026-12-18: "have them play the same way as videos, black screen for the
// video, but will show the heatmap, simulator, and timeline").
//
// A script with no video plays in the full player over this: the <video>
// element plays a WAV of silence exactly as long as the script (plus a short
// tail), so the player's clock, seek bar, heatmap, timeline, simulator, Up
// Next and every device engine run just as they do for a video. Built in
// memory as a Blob: no file is written and no ffmpeg is needed.
//
// Mono 8-bit PCM at 4000 Hz: 4 KB a second, 14.4 MB an hour. Chromium plays
// PCM WAV down to 3000 Hz (media::limits::kMinSampleRate); 1000 Hz fails to
// load. Probed in Electron 45 on 2026-12-18: 3000 / 4000 / 8000 Hz all gave
// the exact duration, a seek to 1.5 s before the end and an `ended`.

/** Samples a second. */
export const SILENT_TRACK_RATE = 4000;
/** Seconds after the last action, so the last stroke is reached before the end. */
export const SILENT_TRACK_TAIL_SEC = 1;
/** The longest track made: past this a script is not something to sit through. */
export const SILENT_TRACK_MAX_SEC = 24 * 3600;

/** 8-bit PCM is unsigned: 128 is the zero line. */
const SILENCE = 128;
const CHUNK = 65536;

/**
 * The time of a script's last action, in ms: the largest `at` in its actions
 * and in any axes it carries (funscript 2.0 `axes[].actions`). 0 when there
 * is none or the text is not a script.
 * @param {string} content the funscript's text (a UTF-8 BOM is allowed)
 * @returns {number}
 */
export function scriptLengthMs(content) {
  let data;
  try { data = JSON.parse(String(content ?? '').replace(/^\uFEFF/, '')); } catch { return 0; }
  let last = 0;
  const scan = (actions) => {
    if (!Array.isArray(actions)) return;
    for (const a of actions) {
      const at = Number(a?.at);
      if (Number.isFinite(at) && at > last) last = at;
    }
  };
  scan(data?.actions);
  if (Array.isArray(data?.axes)) for (const axis of data.axes) scan(axis?.actions);
  return last;
}

/**
 * How long the track for a script of `lengthMs` runs: the script and a short
 * tail, at least one second, at most SILENT_TRACK_MAX_SEC.
 * @param {number} lengthMs
 * @returns {number} seconds
 */
export function silentTrackSeconds(lengthMs) {
  const ms = Number.isFinite(lengthMs) && lengthMs > 0 ? lengthMs : 0;
  return Math.min(SILENT_TRACK_MAX_SEC, Math.max(1, ms / 1000 + SILENT_TRACK_TAIL_SEC));
}

/**
 * The 44-byte header of a mono 8-bit PCM WAV holding `samples` samples.
 * @param {number} samples
 * @param {number} [rate]
 * @returns {Uint8Array}
 */
export function wavHeader(samples, rate = SILENT_TRACK_RATE) {
  const bytes = new Uint8Array(44);
  const view = new DataView(bytes.buffer);
  const text = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);       // fmt chunk size
  view.setUint16(20, 1, true);        // PCM
  view.setUint16(22, 1, true);        // mono
  view.setUint32(24, rate, true);     // sample rate
  view.setUint32(28, rate, true);     // bytes a second (1 byte a sample)
  view.setUint16(32, 1, true);        // block align
  view.setUint16(34, 8, true);        // bits a sample
  text(36, 'data');
  view.setUint32(40, samples, true);
  return bytes;
}

/**
 * The parts of a silent WAV `seconds` long, for `new Blob(parts)` or
 * `new File(parts, name)`: the header, then one shared 64 KB chunk of
 * silence over and over (the Blob copies them; nothing large is built here).
 * @param {number} seconds
 * @param {number} [rate]
 * @returns {Uint8Array[]}
 */
export function silentWavParts(seconds, rate = SILENT_TRACK_RATE) {
  const samples = Math.max(1, Math.ceil(seconds * rate));
  const chunk = new Uint8Array(Math.min(CHUNK, samples)).fill(SILENCE);
  const parts = [wavHeader(samples, rate)];
  for (let left = samples; left > 0; left -= chunk.length) {
    parts.push(left >= chunk.length ? chunk : chunk.subarray(0, left));
  }
  return parts;
}
