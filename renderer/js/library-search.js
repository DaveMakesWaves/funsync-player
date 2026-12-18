// LibrarySearch — Fuzzy search, sort, and filter for library video lists
// Pure functions, no side effects, no DOM dependencies

/**
 * @typedef {Object} VideoEntry
 * @property {string} name — filename
 * @property {string} path — full file path
 * @property {boolean} hasFunscript — whether a funscript is associated
 * @property {string} [funscriptPath] — path to associated funscript
 * @property {number} [duration] — video duration in seconds (if known)
 * @property {number} [lastPlayed] — timestamp of last playback (if tracked)
 */

const DIACRITICS_RE = new RegExp('[\\u0300-\\u036f]', 'g');
const SEPARATOR_RE = /[._\-\[\]()\/\\&+]/g;
// Quote marks around an exact phrase: straight, curly, and the German low
// opening quote, so „goon“ works as well as "goon" (lr_x3, forum #460).
const QUOTE_RE = /["\u201C\u201D\u201E]/g;

/**
 * Windows Explorer-style name comparator. Bare `localeCompare()` falls
 * back to the runtime's default locale — on a Chinese / Japanese OS
 * that's `zh-CN` / `ja-JP`, which can place CJK characters BEFORE
 * Latin in the sort (community-reported 2026-06-02). Windows Explorer
 * uses `StrCmpLogicalW` which sorts ASCII letters first, then CJK /
 * other scripts by Unicode codepoint, with natural-number ordering
 * (file2.mp4 before file10.mp4). Forcing `'en'` collation gives the
 * same practical result regardless of OS locale.
 *
 * Cached module-level since `Intl.Collator` construction isn't free
 * and library sort fires on every filter / sort change.
 *
 * `sensitivity: 'base'` makes "a" and "A" tie (matches Explorer's
 * case-insensitive default); `numeric: true` enables natural-number
 * sort; `ignorePunctuation: false` keeps the existing fuzzy / token
 * matching predictable since separators are already normalised.
 */
export const naturalSortCollator = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
});

/**
 * Compare two name strings using the Windows-Explorer-style collator.
 * Use this everywhere a name-tiebreak is needed instead of bare
 * `String#localeCompare` so behaviour stays consistent.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareNames(a, b) {
  return naturalSortCollator.compare(a || '', b || '');
}

/**
 * Name A-Z's key for a VIDEO (R3-28): the file name WITHOUT its extension,
 * then the extension as the tie-break, the way Windows Explorer lists
 * "Alpha Scene.mp4" before "Alpha Scene (copy).mp4". The desktop's `name`
 * carries the extension and the phone's (/api/remote/videos) does not, so
 * the extension is read from `path` when there is one: both sides then sort
 * on the same key, whatever their `name` holds. Mirrored in
 * backend/web-remote/library-search.js; web-remote-natural-sort.test.js
 * feeds each side the objects it really sorts.
 *
 * @param {{name?: string, path?: string}} video
 * @returns {{stem: string, ext: string}}
 */
export function videoNameKey(video) {
  const name = String(video?.name ?? '');
  const file = String(video?.path ?? '').split(/[\\/]/).pop() || name;
  const dot = file.lastIndexOf('.');
  const ext = dot > 0 ? file.slice(dot + 1) : '';
  const stem = ext && name.toLowerCase().endsWith(`.${ext.toLowerCase()}`)
    ? name.slice(0, name.length - ext.length - 1)
    : name;
  return { stem, ext };
}

/**
 * Compare two videos by name: name without extension (natural, case
 * ignored), then the extension, then the path, so the order never depends
 * on the order the list arrived in (the phone's comes sorted by the
 * backend, the desktop's in scan order). Use it wherever VIDEOS are ordered
 * by name; `compareNames` stays the comparator for bare strings.
 *
 * @param {{name?: string, path?: string}} a
 * @param {{name?: string, path?: string}} b
 * @returns {number}
 */
export function compareVideoNames(a, b) {
  const ka = videoNameKey(a);
  const kb = videoNameKey(b);
  return compareNames(ka.stem, kb.stem)
    || compareNames(ka.ext, kb.ext)
    || compareNames(a?.path, b?.path);
}

/**
 * Token-based fuzzy search across video names. The query is split on
 * whitespace; every token must match (in any order). Separators
 * (`.`, `_`, `-`, brackets, etc.) are flattened to spaces so
 * "my video title" matches "My.Video.Title.mp4".
 *
 * Match tiers (lower score = better, top of results):
 *   -100  — exact filename match incl. extension
 *   -50   — exact filename match minus media extension
 *    0..N — name score per word: start of the name 0, start of a word 0.5,
 *           inside a word 1, typed without its spaces 1.5, one typo 2,
 *           two typos 2.5 (see _scoreLoose)
 *    +10  — path-only hit (e.g. typing a studio/folder name)
 *    +20  — context-only hit (collection/category name)
 *
 * Text in quotes ("gorgeous blondes", also “ ” and „ “) must appear exactly
 * as written, in any tier.
 *
 * The forgiving matches (typos, joined words) apply to the NAME only. Path
 * and context hits must contain each token as written: a subsequence of a long path
 * matches nearly any short query ("alpha" found a, l, p, h, a somewhere in
 * every file's folder chain and returned the whole library, app test V35).
 * With `pathRoots` (the library's source folders) the path is scored from
 * the source folder's own name down, so the folders above it
 * (`C:/Users/<you>/AppData/...`) never match anything.
 *
 * Mirrored in backend/web-remote/library-search.js: keep both identical.
 *
 * @param {VideoEntry[]} videos
 * @param {string} query
 * @param {{ searchPaths?: boolean, pathRoots?: string[], contextMap?: Map<string,string[]>|Object<string,string[]> }} [options]
 * @returns {VideoEntry[]} filtered, ranked results
 */
export function fuzzySearch(videos, query, options = {}) {
  if (!videos || videos.length === 0) return [];
  if (!query || query.trim() === '') return videos;

  const q = _parseQuery(query);
  const normQuery = q.full;
  if (!normQuery || (q.tokens.length === 0 && q.phrases.length === 0)) return videos;

  const searchPaths = options.searchPaths !== false;
  const contextMap = options.contextMap || null;
  const pathRoots = _prepareRoots(options.pathRoots);

  const results = [];
  for (const video of videos) {
    const normName = _normalize(video.name || '');

    // Tier 0: exact title match (with or without media extension).
    if (normName === normQuery) { results.push({ video, score: -100 }); continue; }
    if (_stripMediaExt(normName) === normQuery) { results.push({ video, score: -50 }); continue; }

    // Tier 1: name score.
    const nameScore = _scoreAll(normName, q);
    if (nameScore >= 0) { results.push({ video, score: nameScore }); continue; }

    // Tier 2: path-only hit — user typed studio/folder name.
    // Penalty keeps name matches above path-only matches. Exact tokens
    // only, from the source folder down (see the doc comment).
    if (searchPaths && video.path) {
      const pathScore = _scoreAll(_normalize(_pathFromRoot(video.path, pathRoots)), q, false);
      if (pathScore >= 0) { results.push({ video, score: pathScore + 10 }); continue; }
    }

    // Tier 3: context strings (collection / category names). Weakest match.
    if (contextMap) {
      const ctxList = typeof contextMap.get === 'function'
        ? contextMap.get(video.path)
        : contextMap[video.path];
      if (ctxList && ctxList.length) {
        let best = Infinity;
        for (const s of ctxList) {
          const ns = _normalize(s);
          if (!ns) continue;
          const cs = _scoreAll(ns, q, false);
          if (cs >= 0 && cs < best) best = cs;
        }
        if (Number.isFinite(best)) results.push({ video, score: best + 20 });
      }
    }
  }

  results.sort((a, b) => a.score - b.score || compareVideoNames(a.video, b.video));
  return results.map(r => r.video);
}

// After normalization "foo.mp4" becomes "foo mp4". Trim the trailing media
// extension token so exact-title match works whether or not the user typed it.
// The older formats the library lists since 2026-11-26 too (S031): kept, a
// title typed in full lost to the same words in another order.
const _MEDIA_EXT_RE = / (mp4|mkv|webm|avi|mov|wmv|asf|flv|f4v|m4v|mpg|mpeg|vob|ts|m2ts|mts|3gp|3g2|ogv|divx|m3u8|funscript)$/;
function _stripMediaExt(normName) {
  return normName.replace(_MEDIA_EXT_RE, '');
}

// Normalize for matching: lowercase, strip diacritics, flatten separators
// (and quote marks) to spaces, collapse runs.
function _normalize(s) {
  return String(s)
    .toLowerCase()
    .normalize('NFD').replace(DIACRITICS_RE, '')
    .replace(SEPARATOR_RE, ' ')
    .replace(QUOTE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Source roots, canonicalised once per search: forward slashes, no trailing
// slash, lowercase. Longest first, so a source nested inside another source
// is cut at its own folder.
function _prepareRoots(roots) {
  if (!Array.isArray(roots) || roots.length === 0) return [];
  const out = [];
  for (const r of roots) {
    if (!r) continue;
    const c = String(r).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (c) out.push(c);
  }
  return out.sort((a, b) => b.length - a.length);
}

// The part of `path` a path search may match: from the source folder's own
// name down ("library/Studio/clip.mp4" for a source at C:/.../library).
// A path under no known root is used whole.
function _pathFromRoot(path, roots) {
  if (roots.length === 0) return path;
  const p = String(path).replace(/\\/g, '/').toLowerCase();
  for (const r of roots) {
    if (p.startsWith(r + '/')) {
      const cut = r.lastIndexOf('/');
      return cut >= 0 ? p.slice(cut + 1) : p;
    }
  }
  return path;
}

// The query as the matcher uses it: `full` (the whole query normalized,
// quote marks dropped), `phrases` (each part in quotes: must appear exactly
// as written) and `tokens` (every other word). An unclosed quote runs to
// the end, so the list already narrows while the phrase is being typed.
function _parseQuery(query) {
  const parts = String(query).split(QUOTE_RE);
  const tokens = [];
  const phrases = [];
  for (let i = 0; i < parts.length; i++) {
    const n = _normalize(parts[i]);
    if (!n) continue;
    if (i % 2 === 1) phrases.push(n);
    else for (const t of n.split(' ')) if (t) tokens.push(t);
  }
  return { full: _normalize(query), tokens, phrases };
}

// Score = sum of per-word scores; every phrase and word must match
// somewhere (any order). Lower = better. `loose: false` (path and context
// tiers) = each word must appear as written; typos and joined words count
// for names only.
function _scoreAll(name, q, loose = true) {
  if (name === q.full) return 0;
  if (name.includes(q.full)) return (q.tokens.length + q.phrases.length) * 0.4;

  let total = 0;
  for (const phrase of q.phrases) {
    const s = _scoreText(name, phrase);
    if (s < 0) return -1;
    total += s;
  }
  let words = null;
  for (const tok of q.tokens) {
    let s = _scoreText(name, tok);
    if (s < 0 && loose) {
      if (!words) words = name.split(' ');
      s = _scoreLoose(words, tok);
    }
    if (s < 0) return -1;
    total += s;
  }
  return total;
}

// Text as written: 0 at the start of the name, 0.5 at the start of a word,
// 1 inside a word, -1 not there.
function _scoreText(name, text) {
  const idx = name.indexOf(text);
  if (idx < 0) return -1;
  if (idx === 0) return 0;
  return name.includes(' ' + text) ? 0.5 : 1;
}

// The forgiving matches, for a word not found as written (names only):
//   1.5  typed without its spaces ("stepmom" for "Step Mom"): from the
//        start of one word on into the next
//   2    one typo, 2.5 two (a letter missing, extra, wrong or two swapped),
//        against a whole word or the start of one with the same first
//        letter (or the first two swapped). How many grows with the word
//        typed, as site search does it: up to 4 letters none, 5-8 one,
//        9 or more two. None for a word with a digit: a code like HJ177b
//        must not find HJ177c.
// Until 2026-11-28 the fallback was the word's letters in order anywhere in
// the name, across words: "goon" found "CH - Gorgeous Blondes" (GOrgeous
// blONdes; lr_x3, forum #460).
function _scoreLoose(words, tok) {
  if (_joinsWords(words, tok)) return 1.5;
  const max = /\d/.test(tok) ? 0 : tok.length >= 9 ? 2 : tok.length >= 5 ? 1 : 0;
  if (max === 0) return -1;
  let best = max + 1;
  for (const w of words) {
    if (w.length < tok.length - max) continue;
    if (w[0] !== tok[0] && !(w[0] === tok[1] && w[1] === tok[0])) continue;
    const d = _typoDistance(tok, w, max);
    if (d < best) best = d;
    if (best === 1) break;
  }
  return best <= max ? 1.5 + best * 0.5 : -1;
}

// "stepmom" = "step" + "mom…": the token starts with one whole word and
// runs on into the next ones.
function _joinsWords(words, tok) {
  for (let i = 0; i < words.length - 1; i++) {
    let joined = words[i];
    if (!joined || joined.length >= tok.length || !tok.startsWith(joined)) continue;
    for (let j = i + 1; j < words.length; j++) {
      joined += words[j];
      if (joined.startsWith(tok)) return true;
      if (!tok.startsWith(joined)) break;
    }
  }
  return false;
}

// Typos between `tok` and the closest START of `word` (the whole word
// included): optimal string alignment, a swap of two neighbours = 1.
// Gives up at `max` + 1.
function _typoDistance(tok, word, max) {
  const n = tok.length;
  const m = Math.min(word.length, n + max);
  let prev2 = null;
  let prev = [];
  for (let j = 0; j <= m; j++) prev.push(j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= m; j++) {
      const cost = tok[i - 1] === word[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && tok[i - 1] === word[j - 2] && tok[i - 2] === word[j - 1]) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  let best = max + 1;
  for (let j = Math.max(1, n - max); j <= m; j++) if (prev[j] < best) best = prev[j];
  return best;
}

/**
 * Compute average and max speed from a funscript actions array.
 * Follows the OFS/funscript-utils standard:
 *   speed = |deltaPos| / deltaTime (units per second, pos range 0-100)
 * Average excludes zero-movement pairs (same position consecutive actions)
 * to avoid skewing from pauses/holds.
 *
 * Reference values: Handy max ~432 units/s, Launch max ~377 units/s.
 *
 * @param {Array<{at: number, pos: number}>} actions
 * @returns {{avgSpeed: number, maxSpeed: number}} speeds in units/sec
 */
export function computeSpeedStats(actions) {
  if (!actions || actions.length < 2) return { avgSpeed: 0, maxSpeed: 0 };

  let totalSpeed = 0;
  let maxSpeed = 0;
  let count = 0;

  for (let i = 1; i < actions.length; i++) {
    const dt = actions[i].at - actions[i - 1].at;
    if (dt <= 0) continue;
    const dp = Math.abs(actions[i].pos - actions[i - 1].pos);
    if (dp === 0) continue; // Skip zero-movement pairs (pauses/holds)
    const speed = (dp / dt) * 1000; // units/sec
    totalSpeed += speed;
    if (speed > maxSpeed) maxSpeed = speed;
    count++;
  }

  return {
    avgSpeed: count > 0 ? Math.round(totalSpeed / count) : 0,
    maxSpeed: Math.round(maxSpeed),
  };
}

/**
 * Sort videos by a given criterion.
 *
 * Stash's two sorts (Stash "next" lot, 2026-11-19; DESIGN-stash-s1.md (j)
 * #3, #10), offered only while Stash is on: `stashRating` (Stash's
 * rating100) and `stashLastPlayed` (Stash's last played). Their values come
 * in `options.stash`, path -> `{rating100, lastPlayedMs}` (stash-scene-
 * fields.js stashFieldsIndex: linked videos only). A video with no value
 * (unrated, never played, not linked) sorts LAST in both directions, and
 * equal values go A-Z by name in both directions, so a re-render or a
 * rescan never shuffles them. The phone (backend/web-remote) has no Stash
 * data and offers neither sort.
 *
 * @param {VideoEntry[]} videos — list to sort (not mutated)
 * @param {'name'|'filePath'|'dateAdded'|'addedAt'|'updatedAt'|'playCount'|'duration'|'avgSpeed'|'maxSpeed'|'hasFunscript'|'stashRating'|'stashLastPlayed'} sortBy — sort criterion
 * @param {'asc'|'desc'} [order='asc'] — sort direction
 * @param {{stash?: Map<string, {rating100?: number|null, lastPlayedMs?: number|null}>, playCounts?: Object<string, {count: number}>}} [options]
 * @returns {VideoEntry[]} sorted copy
 */
/** A video's `addedAt` / `updatedAt`, else its file date (`dateAdded`), else 0 (library-times.js timeKey). */
function recordedOrFileTime(video, field) {
  const own = Number(video?.[field]);
  if (Number.isFinite(own) && own > 0) return own;
  const file = Number(video?.dateAdded);
  return Number.isFinite(file) && file > 0 ? file : 0;
}

export function sortVideos(videos, sortBy, order = 'asc', options = {}) {
  if (!videos || videos.length === 0) return [];

  const sorted = [...videos];
  const dir = order === 'desc' ? -1 : 1;

  switch (sortBy) {
    case 'name':
      sorted.sort((a, b) => dir * compareVideoNames(a, b));
      break;

    case 'duration':
      sorted.sort((a, b) => dir * ((a.duration || 0) - (b.duration || 0)));
      break;

    case 'avgSpeed':
      sorted.sort((a, b) => dir * ((a.avgSpeed || 0) - (b.avgSpeed || 0)));
      break;

    case 'maxSpeed':
      sorted.sort((a, b) => dir * ((a.maxSpeed || 0) - (b.maxSpeed || 0)));
      break;

    case 'lastPlayed':
      sorted.sort((a, b) => -dir * ((a.lastPlayed || 0) - (b.lastPlayed || 0)));
      break;

    case 'dateAdded':
      // Standard timestamp semantics: asc = oldest first, desc = newest
      // first. Backed by `fs.stat` mtimeMs from the scan. Missing values
      // (stat failed) default to 0 → sort to the "oldest" end.
      sorted.sort((a, b) => dir * ((a.dateAdded || 0) - (b.dateAdded || 0)));
      break;

    case 'addedAt':
    case 'updatedAt': {
      // Added to library (first seen) / Last updated (Xai; Dave 2026-12-10;
      // renderer/js/library-times.js): the recorded time, else the file's
      // date, else 0. Equal times go A-Z by name in both directions. The
      // phone's copy (backend/web-remote/library-search.js) has the same case.
      const keys = new Map(sorted.map((v) => [v, recordedOrFileTime(v, sortBy)]));
      sorted.sort((a, b) => dir * (keys.get(a) - keys.get(b)) || compareVideoNames(a, b));
      break;
    }

    case 'filePath': {
      // The whole path, folders first, numbers in order (Xai, 2026-12-04).
      // Either slash reads the same. The phone's copy has the same case.
      const keys = new Map(sorted.map((v) => [v, String(v?.path ?? '').replace(/\\/g, '/')]));
      sorted.sort((a, b) => dir * naturalSortCollator.compare(keys.get(a), keys.get(b)) || compareVideoNames(a, b));
      break;
    }

    case 'playCount': {
      // Times played (app.js _samplePlayCount; Xai, 2026-12-04), from
      // `options.playCounts` (library.playCounts). Never played is 0; equal
      // counts go A-Z by name in both directions.
      const counts = options?.playCounts && typeof options.playCounts === 'object' ? options.playCounts : {};
      const countOf = (v) => {
        const c = Number(counts[v?.path]?.count);
        return Number.isFinite(c) && c > 0 ? c : 0;
      };
      const keys = new Map(sorted.map((v) => [v, countOf(v)]));
      sorted.sort((a, b) => dir * (keys.get(a) - keys.get(b)) || compareVideoNames(a, b));
      break;
    }

    case 'hasFunscript':
      // Funscript videos first
      sorted.sort((a, b) => {
        const aVal = a.hasFunscript ? 1 : 0;
        const bVal = b.hasFunscript ? 1 : 0;
        return -dir * (aVal - bVal) || compareVideoNames(a, b);
      });
      break;

    case 'stashRating':
    case 'stashLastPlayed': {
      const field = sortBy === 'stashRating' ? 'rating100' : 'lastPlayedMs';
      const stash = options?.stash;
      const keyOf = (v) => {
        const fields = stash instanceof Map ? stash.get(v?.path) : null;
        const value = fields ? fields[field] : null;
        return typeof value === 'number' && Number.isFinite(value) ? value : null;
      };
      const keys = new Map(sorted.map((v) => [v, keyOf(v)]));
      sorted.sort((a, b) => {
        const ka = keys.get(a);
        const kb = keys.get(b);
        if (ka === null || kb === null) {
          if (ka !== kb) return ka === null ? 1 : -1;
          return compareVideoNames(a, b);
        }
        return dir * (ka - kb) || compareVideoNames(a, b);
      });
      break;
    }

    default:
      // No sort — return copy as-is
      break;
  }

  return sorted;
}

/**
 * Filter videos by one or more criteria.
 *
 * @param {VideoEntry[]} videos — list to filter
 * @param {Object} filters — filter criteria
 * @param {boolean} [filters.hasFunscript] — only videos with funscript
 * @param {string} [filters.inPlaylist] — playlist ID — requires playlistVideos set
 * @param {string} [filters.inCategory] — category ID — requires videoCategoryMap
 * @param {Set<string>} [filters.playlistVideos] — set of video paths in the playlist
 * @param {Object<string, string[]>} [filters.videoCategoryMap] — videoPath → [categoryId]
 * @returns {VideoEntry[]} filtered results
 */
export function filterVideos(videos, filters = {}) {
  if (!videos || videos.length === 0) return [];

  return videos.filter(video => {
    if (filters.hasFunscript && !video.hasFunscript) return false;

    if (filters.inPlaylist && filters.playlistVideos) {
      if (!filters.playlistVideos.has(video.path)) return false;
    }

    if (filters.inCategory && filters.videoCategoryMap) {
      const cats = filters.videoCategoryMap[video.path];
      if (!cats || !cats.includes(filters.inCategory)) return false;
    }

    return true;
  });
}

/**
 * Collapse videos that share an identical filename down to one entry.
 *
 * For the "Hide duplicate names" toggle. On a large library the same file
 * often sits in more than one source folder, and the grid shows it once per
 * copy. This keeps ONE and drops the rest — it never hides a video
 * entirely, which would make the content unreachable rather than tidier.
 *
 * Matching is on the full filename INCLUDING extension, case-insensitively.
 * Two files differing only in case are the same name on Windows, while
 * `Clip.mp4` and `Clip.mkv` are deliberately NOT duplicates — they may be
 * different encodes the user wants to tell apart.
 *
 * Which copy survives: the first one that has a funscript, otherwise the
 * first encountered. A copy with a script associated is strictly more
 * useful than one without, and preserving input order everywhere else keeps
 * the result stable across renders.
 *
 * @param {Array<{name?: string, path?: string, hasFunscript?: boolean}>} videos
 * @returns {Array} deduplicated list, in the original relative order
 */
export function dedupeByName(videos) {
  if (!Array.isArray(videos) || videos.length < 2) {
    return Array.isArray(videos) ? videos : [];
  }

  const keyOf = (v) => {
    const name = v?.name || String(v?.path || '').split(/[\\/]/).pop() || '';
    return name.toLowerCase();
  };

  // First pass: choose the winner per name, remembering where it should sit.
  const winners = new Map(); // key → { video, index }
  videos.forEach((video, index) => {
    const key = keyOf(video);
    if (!key) return;
    const current = winners.get(key);
    if (!current) {
      winners.set(key, { video, index });
      return;
    }
    // Upgrade only from "no script" to "has script"; never reorder past a
    // winner that already has one.
    if (!current.video?.hasFunscript && video?.hasFunscript) {
      winners.set(key, { video, index: current.index });
    }
  });

  // Videos with no usable name can't be compared — pass them through
  // untouched rather than collapsing them into one anonymous entry.
  const unnamed = videos.filter((v) => !keyOf(v));
  const kept = [...winners.values(), ...unnamed.map((video) => ({ video, index: videos.indexOf(video) }))];
  kept.sort((a, b) => a.index - b.index);
  return kept.map((entry) => entry.video);
}
