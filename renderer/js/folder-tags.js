// Tags from folder names (forum #486, ZeroScripts: "Automatic tags from names,
// such as [Artist] in a folder name"; Dave 2026-12-04: "Both, two switches").
//
// Two opt-in switches (Settings, both off by default; settings.library.folderTags):
//   brackets: each [bracketed] text in the folders between a video's source
//             folder and the file: "Scripts/[Slibowitz] Best of/x.mp4" gives
//             "Slibowitz".
//   folders:  each of those folders' whole names: "VR/Slibowitz/x.mp4" gives
//             "VR" and "Slibowitz".
// The source folder itself and the file name never give a tag. A video under
// no enabled source (a single added file, a saved stream) gets none.
//
// The tags are a source of their own ("Folder names", video-tags.js
// TAG_SOURCES.FOLDER), read when the index is built and never stored: turn a
// switch off, rename a folder, and the tags follow. They take the same rules
// as typed text (aliases, hides, the facet table: a folder named "VR" lands in
// the VR facet), except that a "performer:..." name prefix only counts in your
// own tags.
//
// Pure: no DOM, no IPC.

export const FOLDER_TAGS_KEY = 'library.folderTags';

/** At most this many folder tags a video, and this long each (as your own tags). */
export const MAX_FOLDER_TAGS = 50;
export const MAX_FOLDER_TAG_LENGTH = 200;

/** The two switches, false unless stored as true. */
export function folderTagOptions(value) {
  const v = value && typeof value === 'object' ? value : {};
  return { brackets: v.brackets === true, folders: v.folders === true };
}

/** Is either switch on? */
export function folderTagsOn(value) {
  const o = folderTagOptions(value);
  return o.brackets || o.folders;
}

function canon(p) {
  return String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * The enabled source folders (settings.library.sources), longest first so a
 * nested source wins over its parent.
 * @param {Array<{path?: string, enabled?: boolean}|string>} sources
 * @returns {string[]}
 */
export function sourceRootsOf(sources) {
  const out = [];
  for (const s of Array.isArray(sources) ? sources : []) {
    const p = typeof s === 'string' ? s : (s && s.enabled !== false ? s.path : null);
    if (typeof p === 'string' && p.trim()) out.push(p);
  }
  return out.sort((a, b) => canon(b).length - canon(a).length);
}

/** The folder names between the deepest source containing `videoPath` and the file. */
export function foldersBelowSource(videoPath, roots) {
  if (typeof videoPath !== 'string' || !videoPath) return [];
  const path = canon(videoPath);
  for (const root of Array.isArray(roots) ? roots : []) {
    const r = canon(root);
    if (!r || !path.startsWith(`${r}/`)) continue;
    // The original spelling, not the lower-cased one: cut by the root's own
    // length (lower-casing can change a length: "İ").
    const rootLength = String(root).replace(/\\/g, '/').replace(/\/+$/, '').length;
    const rest = String(videoPath).replace(/\\/g, '/').slice(rootLength + 1);
    const parts = rest.split('/').filter((p) => p !== '');
    parts.pop(); // the file name
    return parts;
  }
  return [];
}

function wellFormed(text) {
  // A lone surrogate is not text (video-tags.js isWellFormedText): no tag.
  return typeof text === 'string' && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}

/**
 * The tags a video's folders give, in path order, each once (ignoring case).
 * @param {string} videoPath
 * @param {string[]} roots sourceRootsOf(...)
 * @param {{brackets?: boolean, folders?: boolean}} options folderTagOptions(...)
 * @returns {string[]}
 */
export function folderTagsOf(videoPath, roots, options) {
  const o = folderTagOptions(options);
  if (!o.brackets && !o.folders) return [];
  const out = [];
  const seen = new Set();
  const add = (raw) => {
    const text = String(raw).replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_FOLDER_TAG_LENGTH || !wellFormed(text)) return;
    const fold = text.toLowerCase();
    if (seen.has(fold)) return;
    seen.add(fold);
    out.push(text);
  };
  for (const folder of foldersBelowSource(videoPath, roots)) {
    if (o.folders) add(folder);
    if (o.brackets) {
      for (const m of folder.matchAll(/\[([^[\]]+)\]/g)) add(m[1]);
    }
    if (out.length >= MAX_FOLDER_TAGS) break;
  }
  return out.slice(0, MAX_FOLDER_TAGS);
}

/**
 * path -> folder tags for every video that gets any (the index's `folder`
 * source). Empty when both switches are off.
 * @param {Array<{path: string}>} videos
 * @param {Array} sources settings.library.sources
 * @param {object} switches settings.library.folderTags
 * @returns {Object<string, string[]>}
 */
export function folderTagMap(videos, sources, switches) {
  const map = {};
  if (!folderTagsOn(switches)) return map;
  const roots = sourceRootsOf(sources);
  if (!roots.length) return map;
  const options = folderTagOptions(switches);
  for (const v of Array.isArray(videos) ? videos : []) {
    const p = v && v.path;
    if (typeof p !== 'string' || !p || Object.prototype.hasOwnProperty.call(map, p)) continue;
    const tags = folderTagsOf(p, roots, options);
    if (tags.length) map[p] = tags;
  }
  return map;
}
