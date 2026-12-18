// "Added to library" and "Last updated" (Xai, 2026-12-04; Dave 2026-12-10:
// both). The renderer half of electron/library-times.js:
//
//   videoDataSignature  a short fingerprint of FunSync's own data about a
//                       video (its tags, hidden tags, EroScripts record,
//                       pairing, variants, categories, thumbnail, VR settings,
//                       disabled). Built from the current state, so a map
//                       changed in place before it was saved still counts.
//                       Main records when it changes: that is an edit.
//   scriptPathsOf       the video's script files, whose newest modified time
//                       main answers.
//   applyLibraryTimes   puts `addedAt` (first seen; 0 = unknown) and
//                       `updatedAt` (the newest of the video file's date, its
//                       scripts' dates and its last edit) on each video.
//   timeKey             the sorts' key: the recorded date, else the file's.
//
// Pure: no DOM, no IPC.

/** The settings keys holding per-video data a signature reads (an edit to one is checked). */
export const EDIT_KEYS = Object.freeze([
  'library.userTags', 'library.hiddenTags', 'library.scriptTags', 'library.associations',
  'library.subtitleAssociations', 'library.manualVariants', 'library.customThumbnails',
  'library.vrFormat', 'library.manualVRType', 'library.disabledVideos', 'library.preferredVariants',
]);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** FNV-1a, 32-bit, as base-36: enough to tell a change, never compared across videos. */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** JSON with object keys sorted, so the same data always reads the same. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (isObj(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  return JSON.stringify(value === undefined ? null : value);
}

/**
 * @param {{path: string}} video
 * @param {object} data  the settings maps (EDIT_KEYS, by the part after "library."), plus
 *   `categoriesOf(path) => string[]`
 * @returns {string}
 */
export function videoDataSignature(video, data = {}) {
  const p = video?.path;
  if (typeof p !== 'string' || !p) return '';
  const pick = (name) => (isObj(data[name]) && Object.prototype.hasOwnProperty.call(data[name], p) ? data[name][p] : null);
  let cats = [];
  try { cats = typeof data.categoriesOf === 'function' ? [...(data.categoriesOf(p) || [])].map(String).sort() : []; } catch { cats = []; }
  const parts = [
    pick('userTags'), pick('hiddenTags'), pick('scriptTags'), pick('associations'), pick('subtitleAssociations'),
    pick('manualVariants'), pick('customThumbnails'), pick('vrFormat'), pick('manualVRType'), pick('disabledVideos'),
    pick('preferredVariants'), cats,
  ];
  return hash(stable(parts));
}

/** The video's script files (main script, variants, companion axes), each once, at most 8. */
export function scriptPathsOf(video) {
  const out = [];
  const add = (s) => { if (typeof s === 'string' && s && !out.includes(s) && out.length < 8) out.push(s); };
  add(video?.funscriptPath);
  for (const v of Array.isArray(video?.variants) ? video.variants : []) add(v?.path);
  const axes = video?._multiAxis?.axes;
  if (isObj(axes)) for (const s of Object.values(axes)) add(s);
  return out;
}

/**
 * Put `addedAt` and `updatedAt` on each video from main's answer (by path).
 * A video main did not answer for keeps what it had.
 * @param {Array<object>} videos
 * @param {Object<string, {addedAt: number, editedAt: number, scriptsAt: number}>} times
 */
export function applyLibraryTimes(videos, times) {
  if (!Array.isArray(videos) || !isObj(times)) return;
  for (const v of videos) {
    const t = v && typeof v.path === 'string' ? times[v.path] : null;
    if (!isObj(t)) continue;
    const num = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : 0);
    v.addedAt = num(t.addedAt);
    v.updatedAt = Math.max(num(v.dateAdded), num(t.scriptsAt), num(t.editedAt));
  }
}

/**
 * A video's time for the "Added to library" (`addedAt`) or "Last updated"
 * (`updatedAt`) sort: the recorded one, else the file's modified date
 * (`dateAdded`), else 0. The phone's twin is backend/web-remote/library-search.js.
 */
export function timeKey(video, field) {
  const own = Number(video?.[field]);
  if (Number.isFinite(own) && own > 0) return own;
  const file = Number(video?.dateAdded);
  return Number.isFinite(file) && file > 0 ? file : 0;
}
