// Pure helpers for the library snapshot (electron/library-snapshot.js): the
// last full scan, painted at launch while the real scan runs.
//
// Kept apart from library.js so the key and payload rules can be tested
// without a DOM. The rules that matter:
//
//  - The key names everything that changes what a scan returns: the active
//    source paths, their display names (a video's `sourceName`) and the
//    one-video-folder setting (FT-102). Any change means "no snapshot", so a
//    removed or switched-off source's videos are never painted.
//  - Saved streams are not stored: they come from settings and are merged in
//    on every paint (`_mergeStreams`).
//  - The payload is plain JSON. Video objects are the renderer's own and can
//    pick up non-cloneable fields; a JSON round trip drops them instead of
//    failing the IPC call.

/** Bump with any change to what `snapshotKey` covers. */
export const SNAPSHOT_KEY_VERSION = 1;

/**
 * @param {object} opts
 * @param {Array<{path: string, name?: string}>} opts.sources  the ACTIVE sources
 * @param {boolean} [opts.folderScriptsAsVariants]
 * @returns {string} '' when there is nothing to key (no active source)
 */
export function snapshotKey({ sources, folderScriptsAsVariants = false }) {
  const list = (Array.isArray(sources) ? sources : [])
    .filter((s) => s && typeof s.path === 'string' && s.path)
    .map((s) => [s.path, typeof s.name === 'string' ? s.name : ''])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (list.length === 0) return '';
  return JSON.stringify({ v: SNAPSHOT_KEY_VERSION, sources: list, folderVariants: !!folderScriptsAsVariants });
}

/**
 * What the renderer sends to the store for one finished full scan: the key
 * and the body as JSON text. Serialized here, not in the main process, so a
 * large library's snapshot never parses or stringifies on the main thread
 * (electron/library-snapshot.js).
 * @returns {{key: string, json: string}|null} null when there is nothing worth storing
 */
export function buildSnapshotWrite({ key, videos, unmatchedFunscripts, unmatchedSubtitles, allFunscripts }) {
  if (!key) return null;
  const files = (Array.isArray(videos) ? videos : []).filter((v) => v && !v._stream);
  if (files.length === 0) return null;
  return {
    key,
    json: JSON.stringify({
      key,
      videos: files,
      unmatchedFunscripts: Array.isArray(unmatchedFunscripts) ? unmatchedFunscripts : [],
      unmatchedSubtitles: Array.isArray(unmatchedSubtitles) ? unmatchedSubtitles : [],
      allFunscripts: Array.isArray(allFunscripts) ? allFunscripts : [],
    }),
  };
}

/**
 * The payload to store for one finished full scan, as an object.
 * @returns {object|null} null when there is nothing worth storing
 */
export function buildSnapshotPayload(opts) {
  const w = buildSnapshotWrite(opts);
  return w ? JSON.parse(w.json) : null;
}

/**
 * A stored snapshot, checked before any of it is shown. Takes the body as the
 * store returns it (JSON text) or already parsed. Returns null for anything
 * malformed, so a bad file costs one cold launch and nothing else.
 */
export function readSnapshotPayload(data, key) {
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return null; }
  }
  if (!data || typeof data !== 'object' || !key || data.key !== key) return null;
  if (!Array.isArray(data.videos)) return null;
  const videos = data.videos.filter((v) => v && typeof v.path === 'string' && v.path && !v._stream);
  if (videos.length === 0) return null;
  const list = (x) => (Array.isArray(x) ? x.filter((e) => e && typeof e.path === 'string') : []);
  return {
    videos,
    unmatchedFunscripts: list(data.unmatchedFunscripts),
    unmatchedSubtitles: list(data.unmatchedSubtitles),
    allFunscripts: list(data.allFunscripts),
  };
}
