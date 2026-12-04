// search-context — Inverts the web-remote's collections / playlists /
// categories shape into a `Map<videoPath, string[]>` suitable for
// passing to library-search.js's `fuzzySearch` as `contextMap`.
//
// Without this, the mobile fuzzy search only matches video name + path
// — it can't find a video by the name of a collection / playlist /
// category the user has put it in. The desktop has the same map (built
// in library.js::_buildSearchContextMap from settings); this module is
// the mobile-side equivalent that builds it from the API responses.
//
// Pure function — no DOM, no fetch — so it's directly unit-testable.

/**
 * @typedef {Object} VideoEntry
 * @property {string} id
 * @property {string} path
 *
 * @typedef {Object} GroupingEntry
 * @property {string} name
 * @property {string[]} [videoIds]  // may be missing on legacy responses
 *
 * @param {VideoEntry[]|null|undefined} library
 * @param {GroupingEntry[]|null|undefined} collections
 * @param {GroupingEntry[]|null|undefined} playlists
 * @param {GroupingEntry[]|null|undefined} categories
 * @returns {Map<string, string[]>} videoPath → list of grouping names
 */
/**
 * Add each video's tag labels to a context map (forum #486: the desktop's
 * "Search also finds tags", library.js _buildSearchContextMap). The labels
 * are the slice's, which are the desktop index's one label per tag.
 *
 * @param {Map<string, string[]>} map from buildContextMapFromGroupings (changed in place)
 * @param {Object<string, string[]>} videoTags the slice's path -> keys
 * @param {{key: string, label: string|number}[]} tags the slice's tags
 * @returns {Map<string, string[]>} the same map
 */
export function addTagContext(map, videoTags, tags) {
  if (!(map instanceof Map) || !videoTags || typeof videoTags !== 'object') return map;
  const labelOf = new Map();
  for (const tag of Array.isArray(tags) ? tags : []) {
    if (tag && typeof tag.key === 'string') labelOf.set(tag.key, String(tag.label ?? ''));
  }
  for (const [path, keys] of Object.entries(videoTags)) {
    if (!path || !Array.isArray(keys)) continue;
    for (const key of keys) {
      const label = labelOf.has(key) ? labelOf.get(key) : (typeof key === 'string' ? key.slice(key.indexOf(':') + 1) : '');
      if (!label) continue;
      const list = map.get(path);
      if (list) list.push(label);
      else map.set(path, [label]);
    }
  }
  return map;
}

export function buildContextMapFromGroupings(library, collections, playlists, categories) {
  const idToPath = new Map();
  for (const v of (library || [])) {
    if (v?.id && v.path) idToPath.set(v.id, v.path);
  }
  const map = new Map();
  const add = (path, label) => {
    if (!path || !label) return;
    const list = map.get(path);
    if (list) list.push(label);
    else map.set(path, [label]);
  };
  for (const g of [...(collections || []), ...(playlists || []), ...(categories || [])]) {
    if (!g?.name) continue;
    for (const id of (g.videoIds || [])) {
      const p = idToPath.get(id);
      if (p) add(p, g.name);
    }
  }
  return map;
}
