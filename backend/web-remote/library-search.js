// Phone-side port of renderer/js/library-search.js
// Only fuzzySearch + sortVideos are needed for v1.1 — no speed stats, no
// collection/category filtering.
//
// Keep this module in sync with the desktop version: if you change matching
// behaviour in one, port to the other.

const DIACRITICS_RE = new RegExp('[\\u0300-\\u036f]', 'g');
const SEPARATOR_RE = /[._\-\[\]()\/\\&+]/g;
// Quote marks around an exact phrase: straight, curly, and the German low
// opening quote, so „goon“ works as well as "goon" (lr_x3, forum #460).
const QUOTE_RE = /["\u201C\u201D\u201E]/g;

// The desktop's name comparator (renderer/js/library-search.js
// compareNames), copied because the phone cannot import from renderer/.
// Natural numbers ("Clip 2" before "Clip 10"), case ignored, and forced 'en'
// collation so the phone's own locale never reorders the list. Bare
// localeCompare put "Clip 10" before "Clip 2" here while the desktop did the
// opposite (CB-24). web-remote-natural-sort.test.js runs both copies on the
// same names.
const naturalSortCollator = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
});

export function compareNames(a, b) {
  return naturalSortCollator.compare(a || '', b || '');
}

// Name A-Z's key for a VIDEO, copied from the desktop's videoNameKey /
// compareVideoNames (R3-28): the name WITHOUT its extension, then the
// extension, then the path, like Windows Explorer ("Alpha Scene" before
// "Alpha Scene (copy)"). This side's `name` from /api/remote/videos has no
// extension and the desktop's has one, so the extension comes from `path`:
// both sides sort on the same key. Before, the desktop sorted "Alpha Scene
// (copy).mp4" first and the phone "Alpha Scene" first.
// web-remote-natural-sort.test.js feeds each side the objects it really sorts.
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

export function compareVideoNames(a, b) {
  const ka = videoNameKey(a);
  const kb = videoNameKey(b);
  return compareNames(ka.stem, kb.stem)
    || compareNames(ka.ext, kb.ext)
    || compareNames(a?.path, b?.path);
}

// The desktop's fuzzySearch (renderer/js/library-search.js, its doc comment
// has the tiers). Text in quotes must appear exactly as written. The
// forgiving matches (typos, joined words: _scoreLoose) apply to the NAME
// only. Path and context hits must contain each token as written: a
// subsequence of a long path matches nearly any short query (app test V35).
// With `pathRoots` (the library's source folders) the path is scored from
// the source folder's own name down, so the folders above it never match
// anything. library-search-typo-tolerance.test.js runs both copies.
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

    if (normName === normQuery) { results.push({ video, score: -100 }); continue; }
    if (_stripMediaExt(normName) === normQuery) { results.push({ video, score: -50 }); continue; }

    const nameScore = _scoreAll(normName, q);
    if (nameScore >= 0) { results.push({ video, score: nameScore }); continue; }

    if (searchPaths && video.path) {
      const pathScore = _scoreAll(_normalize(_pathFromRoot(video.path, pathRoots)), q, false);
      if (pathScore >= 0) { results.push({ video, score: pathScore + 10 }); continue; }
    }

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

// The older formats the library lists since 2026-11-26 too (S031): kept, a
// title typed in full lost to the same words in another order.
const _MEDIA_EXT_RE = / (mp4|mkv|webm|avi|mov|wmv|asf|flv|f4v|m4v|mpg|mpeg|vob|ts|m2ts|mts|3gp|3g2|ogv|divx|m3u8|funscript)$/;
function _stripMediaExt(normName) {
  return normName.replace(_MEDIA_EXT_RE, '');
}

// Normalize for matching: lowercase, strip diacritics, flatten separators
// (., _, -, [], (), /, \, &, +) to spaces, collapse runs.
// This is why "my video title" now matches "My.Video.Title.mp4".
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

/** A video's `addedAt` / `updatedAt`, else its file date (`dateAdded`), else 0 (the desktop's twin). */
function recordedOrFileTime(video, field) {
  const own = Number(video?.[field]);
  if (Number.isFinite(own) && own > 0) return own;
  const file = Number(video?.dateAdded);
  return Number.isFinite(file) && file > 0 ? file : 0;
}

export function sortVideos(videos, sortBy, order = 'asc') {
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
    case 'dateAdded':
      // asc = oldest first, desc = newest first. `dateAdded` comes from
      // the desktop scan's `fs.stat().mtimeMs` and is forwarded by the
      // backend's /api/remote/videos endpoint. Missing values default to
      // 0 (sort to the oldest end).
      sorted.sort((a, b) => dir * ((a.dateAdded || 0) - (b.dateAdded || 0)));
      break;
    case 'filePath': {
      // The whole path, folders first, numbers in order (Xai, 2026-12-04);
      // as the desktop's (renderer/js/library-search.js). `path` comes from
      // /api/remote/videos.
      const keys = new Map(sorted.map((v) => [v, String(v?.path ?? '').replace(/\\/g, '/')]));
      sorted.sort((a, b) => dir * naturalSortCollator.compare(keys.get(a), keys.get(b)) || compareVideoNames(a, b));
      break;
    }
    case 'playCount': {
      // Most Played (2026-12-10), as the desktop's: times played (sent by
      // /api/remote/videos as `playCount`), never played is 0, equal counts
      // A-Z by name in both directions.
      const keys = new Map(sorted.map((v) => {
        const c = Number(v?.playCount);
        return [v, Number.isFinite(c) && c > 0 ? c : 0];
      }));
      sorted.sort((a, b) => dir * (keys.get(a) - keys.get(b)) || compareVideoNames(a, b));
      break;
    }
    case 'addedAt':
    case 'updatedAt': {
      // Added to library / Last updated (2026-12-10), as the desktop's: the
      // recorded time, else the file's date, else 0; equal times A-Z.
      const keys = new Map(sorted.map((v) => [v, recordedOrFileTime(v, sortBy)]));
      sorted.sort((a, b) => dir * (keys.get(a) - keys.get(b)) || compareVideoNames(a, b));
      break;
    }
    default:
      break;
  }
  return sorted;
}
