// FunSync Web Remote — vanilla ES module SPA.
// Two views: library list + player. Navigation via hashchange so the phone's
// back button / swipe-back works naturally. Reads the library from
// /api/remote/videos and streams / scripts / thumbnails from the existing
// /api/media/* endpoints.

import { computeBins, renderBins, computeSpeedStats } from './heatmap.js';
import { RemoteSyncClient } from './remote-sync.js';
import { fuzzySearch, sortVideos, compareNames } from './library-search.js';
import { buildContextMapFromGroupings, addTagContext } from './search-context.js';
import { isVRVideo, setOverrideStore as setVRTypeOverrideStore } from './vr-detect.js';
import { svgIcon } from './icons.js';
import { buildFolderIndex, descendantsOf, breadcrumbOf, canonicalPath, commonAncestorOfFiles, folderJumpLabelParts } from './folder-index.js';
import { t, initWebRemoteI18n, translatePage, getCurrentLocale, remoteSearchTags, refreshRemoteDesktopPrefs } from './i18n.js';
import { subtitleTrackLabel, pickEmbeddedTrack, mayHaveEmbeddedSubtitles } from './subtitle-tracks.js';
import { shuffle as shuffleList, balancedShuffle } from './shuffle.js';
import { chipModel, FILTER_DEFAULTS } from './filter-chips.js';
import { FIT_DEVICES, DEVICE_NAMES, normalizeSpeedFit, speedFitActive, applySpeedFit, clampPercent, sharesMissing } from './device-fit.js';
// The desktop's tag filter, copied (P1 tags): the same algorithm on both,
// pinned by tests/fixtures/tag-filter-parity.json.
import { filterByTags, FACET_IDS, foldForMatch } from './tag-filter.js';
import { PhoneFlatView, flatViewFormat } from './vr-flat.js';
import { PinchZoom } from './pinch-zoom.js';
import { isAudioName, attachAudioTile, buildAudioVizButton } from './audio-tile.js';

/* ============================================================
   Phone-local play queue (F1, SCOPE-web-remote-2.md): Play All /
   Shuffle from a grouping detail builds an ordered id list; the
   player auto-advances via its `ended` handler (each advance is a
   normal `#play/<id>` navigation, so the desktop's per-video sync
   session turnover works unchanged). Navigating to a video that
   is NOT the queue's current/next item cancels the queue — manual
   navigation wins (Nielsen #3 user control).
   ============================================================ */
let phoneQueue = null; // { ids: string[], index: number, label: string }

function startPhoneQueue(videos, { shuffled = false, balance = false, label = '' } = {}) {
  // A video disabled on the desktop (zaikechi #381) is never queued by Play all / Shuffle.
  const list = (videos || []).filter(v => v && v.id && !v.disabled);
  if (list.length === 0) return;
  let ordered = list;
  if (shuffled) {
    // Balance-by-script parity with the desktop: same-script videos take
    // one slot; key = the script URL (unique per script path).
    ordered = balance
      ? balancedShuffle(list, (v) => (v.hasFunscript && v.scriptUrl) ? v.scriptUrl : null)
      : shuffleList(list);
  }
  phoneQueue = { ids: ordered.map(v => v.id), index: 0, label };
  location.hash = `play/${ordered[0].id}`;
}

// === Mobile viewport-height sync ===
//
// iOS Safari has a long-standing layout bug: `100vh` doesn't account for
// the dynamic browser chrome (URL bar / bottom toolbar), and even
// `100dvh` (the modern fix) doesn't always recompute promptly after
// orientation change. Going landscape -> portrait frequently leaves the
// root container stuck at the pre-rotate dvh value, causing the page +
// player to no longer fit the screen until the user scrolls or
// re-renders. The canonical fix (and what every major mobile-web SPA
// does) is to maintain a `--app-vh` CSS custom property in JS, updated
// on every viewport-changing event, and use `calc(var(--app-vh) * 100)`
// instead of `100vh` / `100dvh` for the root container.
//
// Reported 2026-04-29 against the web-remote.
function _syncViewportHeight() {
  // Prefer visualViewport.height when available — it reports the actual
  // visible content area in every mobile browser, EXCLUDING any browser
  // chrome (URL bar, toolbar). window.innerHeight is supposed to do the
  // same thing but several mobile browsers get it wrong:
  //   - DuckDuckGo Android (issue #1012, open since 2020) reports
  //     window.innerHeight as the full screen height including the URL
  //     bar's reserved space — so #app ends up oversized and the bottom
  //     nav lands below the visible bottom edge ("grey square" bug).
  //   - iOS Safari and others have similar quirks during chrome
  //     animations and after rotation.
  // visualViewport is widely supported (Chromium 61+, WebKit 13+) and
  // gets the answer right where window.innerHeight doesn't.
  const h = window.visualViewport?.height ?? window.innerHeight;
  document.documentElement.style.setProperty('--app-vh', `${h * 0.01}px`);
}
_syncViewportHeight();
window.addEventListener('resize', _syncViewportHeight);
window.addEventListener('orientationchange', () => {
  // iOS Safari reports stale dimensions if you read them synchronously
  // inside the orientationchange handler — wait one frame for the
  // browser to settle on post-rotate dimensions before sampling.
  requestAnimationFrame(_syncViewportHeight);
});
if (window.visualViewport) {
  // visualViewport.resize fires for chrome show/hide AND keyboard
  // events, where `window.resize` doesn't always. Tighter sync than
  // window.resize during mobile chrome animations.
  window.visualViewport.addEventListener('resize', _syncViewportHeight);
}

// `mainScrollEl` is the scroll container; `mainEl` is the inner content
// wrapper that gets innerHTML-replaced on every render. The toolbar is a
// sticky child of mainScrollEl (sibling of mainEl), so writes to mainEl
// can't accidentally wipe it.
const mainScrollEl = document.getElementById('main');
const mainEl = document.getElementById('mainContent');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('backBtn');
const countEl = document.getElementById('count');
const breadcrumbEl = document.getElementById('breadcrumb');
const toolbarEl = document.getElementById('toolbar');
const searchInput = document.getElementById('searchInput');
const searchClear = document.getElementById('searchClear');
const searchIconSlot = document.getElementById('searchIconSlot');
const filterChipsEl = document.getElementById('filterChips');
const sortBtn = document.getElementById('sortBtn');
const sortIconSlot = document.getElementById('sortIconSlot');
const viewToggle = document.getElementById('viewToggle');
const viewIconSlot = document.getElementById('viewIconSlot');
const folderToggle = document.getElementById('folderToggle');
const folderIconSlot = document.getElementById('folderIconSlot');
const filtersBtn = document.getElementById('filtersBtn');
const filtersIconSlot = document.getElementById('filtersIconSlot');
const filtersBadge = document.getElementById('filtersBadge');
const contentActionsEl = document.getElementById('contentActions');
const refreshBtn = document.getElementById('refreshBtn');
const navTabsEl = document.getElementById('navTabs');
const filterSheetEl = document.getElementById('filterSheet');
const sortSheetEl = document.getElementById('sortSheet');

// Populate header + search chrome + content-actions + nav-tabs with inline
// SVGs (Lucide set, currentColor). Single-append at startup — syncControlsUI
// later swaps the view-toggle icon and updates filters-badge counts.
backBtn.appendChild(svgIcon('arrowLeft', 22));
refreshBtn.appendChild(svgIcon('refresh', 18));
searchClear.appendChild(svgIcon('x', 16));
searchIconSlot.appendChild(svgIcon('search', 18));
sortIconSlot.appendChild(svgIcon('arrowDownAZ', 18));
folderIconSlot.appendChild(svgIcon('folder', 18));
filtersIconSlot.appendChild(svgIcon('slidersHorizontal', 18));
// View-toggle icon set in syncControlsUI() since it flips with state.
// Bottom-nav icons — one per mode, paired with always-visible label.
document.getElementById('navLibraryIcon').appendChild(svgIcon('library', 22));
document.getElementById('navCollectionsIcon').appendChild(svgIcon('layoutGrid', 22));
document.getElementById('navPlaylistsIcon').appendChild(svgIcon('listMusic', 22));
document.getElementById('navCategoriesIcon').appendChild(svgIcon('tag', 22));

let library = null;       // cached list of video objects

// Wire the manual VR override store so `isVRVideo({path})` checks
// `manualVRType` on the live library entry before falling through to the
// filename heuristic. Defined once at module load — the closure reads
// `library` on every call so it tracks subsequent fetches without
// re-registration. Returns null when the library hasn't loaded yet so
// raw-string callsites keep their existing behaviour.
setVRTypeOverrideStore((path) => {
  if (!library || !path) return null;
  const hit = library.find(v => v.path === path);
  return hit?.manualVRType || null;
});
let sources = null;       // cached list from /api/remote/sources
// The library / sources load on its way, shared by every caller that asks
// before it lands (CB-23). Unshared, a search typed during the first load
// started a second /videos + /sources pair. Dropped with the caches on
// Refresh, so a Refresh still fetches afresh.
let _libraryLoad = null;
let _sourcesLoad = null;
let folderIndex = null;   // Map<canonicalPath, FolderNode> — built from library+sources
let collections = null;   // cached list from /api/remote/collections
let playlists = null;     // cached list from /api/remote/playlists
let categories = null;    // cached list from /api/remote/categories
// Map<videoPath, string[]> of grouping names assigned to each video.
// Built lazily on first search so the user can find videos by typing a
// collection / playlist / category name (e.g. "Gym" → all videos in
// the "Gym" collection), matching the desktop's fuzzySearch behaviour.
// Null when not yet built; rebuilt on refresh.
let searchContextMap = null;
// The build on its way (shared by every caller), and a count of the times
// the context was thrown away: a build that started before the last one is
// stale and is built again rather than kept (FLAKY-TESTS #11, 2026-12-18).
let _searchContextLoad = null;
let _searchContextGen = 0;

/** Throw the search context away: rebuilt on the next search. */
function invalidateSearchContext() {
  searchContextMap = null;
  _searchContextGen += 1;
}
let currentView = 'list'; // 'list' | 'player' | 'groupings' | 'grouping-detail'
let currentMode = 'library'; // 'library' | 'collections' | 'playlists' | 'categories'
let activeSyncClient = null;  // torn down on view change / unload

// Persisted filter/sort state
const storedState = loadFilterState();
// Sort: five FIELDS with direction held separately, mirroring the desktop
// picker. `uiState.sort` stays `field:dir` so the list-building code below
// (which splits on ':') is untouched.
const SORT_FIELDS = [
  { field: 'name',      defaultDir: 'asc' },
  { field: 'filePath',  defaultDir: 'asc' },
  // Added to library / Last updated / Most Played (2026-12-10), as on the desktop.
  { field: 'addedAt',   defaultDir: 'desc' },
  { field: 'updatedAt', defaultDir: 'desc' },
  { field: 'dateAdded', defaultDir: 'desc' },
  { field: 'playCount', defaultDir: 'desc' },
  { field: 'duration',  defaultDir: 'asc' },
  { field: 'avgSpeed',  defaultDir: 'desc' },
  { field: 'maxSpeed',  defaultDir: 'desc' },
];

// `field:dir` -> the existing directional string. Reused so a row still
// reads "Name A-Z" rather than a vaguer "Name, ascending".
const SORT_LABELS = {
  'name:asc': 'webRemote.sortSheet.nameAsc',
  'name:desc': 'webRemote.sortSheet.nameDesc',
  'filePath:asc': 'webRemote.sortSheet.filePathAsc',
  'filePath:desc': 'webRemote.sortSheet.filePathDesc',
  'addedAt:desc': 'webRemote.sortSheet.addedAtDesc',
  'addedAt:asc': 'webRemote.sortSheet.addedAtAsc',
  'updatedAt:desc': 'webRemote.sortSheet.updatedAtDesc',
  'updatedAt:asc': 'webRemote.sortSheet.updatedAtAsc',
  'dateAdded:desc': 'webRemote.sortSheet.dateAddedDesc',
  'dateAdded:asc': 'webRemote.sortSheet.dateAddedAsc',
  'playCount:desc': 'webRemote.sortSheet.playCountDesc',
  'playCount:asc': 'webRemote.sortSheet.playCountAsc',
  'duration:asc': 'webRemote.sortSheet.durationAsc',
  'duration:desc': 'webRemote.sortSheet.durationDesc',
  'avgSpeed:asc': 'webRemote.sortSheet.avgSpeedAsc',
  'avgSpeed:desc': 'webRemote.sortSheet.avgSpeedDesc',
  'maxSpeed:asc': 'webRemote.sortSheet.maxSpeedAsc',
  'maxSpeed:desc': 'webRemote.sortSheet.maxSpeedDesc',
};

const DEFAULT_SORT_DIRS = Object.fromEntries(SORT_FIELDS.map((o) => [o.field, o.defaultDir]));

let uiState = {
  search: '',
  tab: storedState.tab || 'all',          // matched | unmatched | all
  sort: storedState.sort || 'name:asc',
  // Remembered per field: set Name to Z-A, go to Duration and back, and
  // Name is still Z-A.
  sortDirs: { ...DEFAULT_SORT_DIRS, ...(storedState.sortDirs || {}) },
  vr: storedState.vr || 'all',             // all | vr | flat
  // Videos or audio files (2026-12-15), as the desktop's Filters: session-only like there.
  type: 'all',                             // all | video | audio
  view: storedState.view || 'grid',        // grid | list
  // The Tags filter (P1 tags, 2026-11-18): the keys picked in the filter
  // sheet. Every ticked tag, the length buckets OR (the desktop's
  // filterByTags; Dave 2026-11-22). NOT remembered across launches (Dave, 2026-11-17), so
  // never read from or written to storage (saveFilterState leaves it out).
  tags: [],
  // All / Any (forum #486; Dave 2026-12-04), as on the desktop: 'all' (every
  // picked tag, the length buckets either; filterByTags 'facets') or 'any'.
  // Session-only like the tags themselves.
  tagMode: 'all',
  // EroScripts post, Tagged and Device speed (2026-12-10), as the desktop's
  // Filters: session-only like there (saveFilterState leaves them out).
  post: 'any',          // any | linked | unlinked
  tagged: 'any',        // any | tagged | untagged
  speedDevice: 'any',   // any | a FIT_DEVICES id
  speedShow: 'fits',    // fits | tooFast
  speedPercent: 5,      // allowed over the top speed, % of moving time
};

// The desktop's tag slice (/api/remote/tags): `{videoTags: {path: [key]},
// tags: [{key, facet, label, count}], version}`. The desktop merged every
// source and removed the tags you hid; the phone only filters. Loaded when
// the filter sheet first opens, and checked again at each later open: the
// phone sends the version it holds and the backend answers "unchanged" (a few
// bytes) or the new slice, so a tag the desktop added, hid or harvested since
// shows without a Refresh, and nothing polls (r3-fixup R3R-4, 2026-11-18). A
// Refresh keeps it until the new one lands, so a picked tag never empties the
// list in between.
let remoteTags = null;
let remoteTagsVersion = null;
let _remoteTagsLoad = null;
let tagFindQuery = '';
/** Past this many tags the Tags section gets a find box. */
const TAG_FIND_MIN = 12;

/** Current sort as `[field, dir]`, tolerant of an old or malformed value. */
function sortParts() {
  const [field, dir] = String(uiState.sort || 'name:asc').split(':');
  return [field || 'name', dir === 'desc' ? 'desc' : 'asc'];
}

/**
 * Fill the sort rows: wording and arrow both follow that field's current
 * direction, so every row describes itself. Called on render and after any
 * change, including a locale switch.
 */
function syncSortSheet() {
  const [curField] = sortParts();
  for (const input of document.querySelectorAll('.sheet__option--sort input[name="sort"]')) {
    const field = input.value;
    const dir = uiState.sortDirs[field] || DEFAULT_SORT_DIRS[field] || 'asc';
    const row = input.closest('.sheet__option');
    const labelEl = row?.querySelector('.sheet__option-label');
    const selected = field === curField;

    input.checked = selected;
    if (labelEl) labelEl.textContent = t(SORT_LABELS[`${field}:${dir}`]);
    row?.classList.toggle('sheet__option--selected', selected);
    // Both orders as buttons, each named by its own order, the row's current
    // one pressed (the desktop's sort menu does the same; the v0.12.0 design
    // review: one arrow meaning "the other way" read either way round).
    for (const b of row?.querySelectorAll('.sheet__option-dir') || []) {
      const key = SORT_LABELS[`${field}:${b.dataset.dir}`];
      if (key) b.setAttribute('aria-label', t(key));
      b.setAttribute('aria-pressed', String(b.dataset.dir === dir));
    }
    // Only the selected row flips on tap, so only it advertises that.
    if (row) {
      const flipped = SORT_LABELS[`${field}:${dir === 'asc' ? 'desc' : 'asc'}`];
      row.setAttribute('aria-label', selected && flipped
        ? t('webRemote.sortSheet.switchTo', { order: t(flipped) })
        : t(SORT_LABELS[`${field}:${dir}`]));
    }
  }
}

backBtn.addEventListener('click', () => {
  // Hash navigation — triggers hashchange → renders list.
  location.hash = '';
});

// Preserve scroll position across navigations so returning from the
// player (or any list-like view) lands the user where they clicked the
// last video, not back at the top. Keyed by the leaving hash so each
// view (library, folder/X, collection/Y, …) has its own slot.
const _savedScrollByHash = new Map();

async function navigateAndRestoreScroll(event) {
  // Save scroll for the view we're leaving — render() is about to
  // replace mainEl.innerHTML, which resets scrollTop. Skip on initial
  // load (no oldURL).
  if (event?.oldURL) {
    try {
      const oldHash = new URL(event.oldURL).hash.slice(1);
      _savedScrollByHash.set(oldHash, mainScrollEl.scrollTop);
    } catch { /* malformed URL — ignore */ }
  }
  await render();
  // Player view is full-bleed media — scroll position has no meaning,
  // and skipping it keeps a stale slot from blocking future restores.
  const newHash = location.hash.slice(1);
  if (newHash.startsWith('play/')) return;
  const saved = _savedScrollByHash.get(newHash);
  if (saved && saved > 0) {
    // rAF so the new content has painted before we set scrollTop;
    // otherwise it clamps to the empty/short content height before
    // the new DOM lays out.
    requestAnimationFrame(() => { mainScrollEl.scrollTop = saved; });
  }
}

window.addEventListener('hashchange', navigateAndRestoreScroll);
// Async-load bootstrap: ask the backend which locale the desktop is on,
// activate that bundle, translate the static index.html, THEN kick off
// the first router pass. Until i18n init returns, t() returns raw key
// strings — fail-loud — but the initial markup carries English defaults
// so users see English in the worst case, never raw keys.
window.addEventListener('load', async () => {
  try {
    await initWebRemoteI18n();
    translatePage(document);
    // Sort row labels are built from `t()` rather than `data-i18n`, because
    // their wording changes with direction — `translatePage` can't reach
    // them, so fill them once i18n is live.
    syncSortSheet();
  } catch (err) {
    console.warn('[i18n] init failed; falling back to English defaults', err);
  }
  navigateAndRestoreScroll();
});

/**
 * Fetch the library once, then cache. Subsequent navigations reuse it.
 *
 * If the library arrives with durations still missing (backend is
 * probing them in the background), schedule a silent re-fetch so the
 * user sees durations fill in without needing to hit refresh.
 *
 * Callers that ask while the load is on its way share it (CB-23).
 */
function loadLibrary() {
  if (library) return Promise.resolve(library);
  if (!_libraryLoad) {
    const load = _fetchLibrary().finally(() => {
      if (_libraryLoad === load) _libraryLoad = null;
    });
    _libraryLoad = load;
  }
  return _libraryLoad;
}

async function _fetchLibrary() {
  // Skeletons are painted by the calling render function (it knows the
  // shape — card grid vs row list vs grouping list). Fall through to a
  // bare loading text only on direct callers that don't paint
  // skeletons (e.g. renderPlayer's lookup before video loads).
  if (!mainEl.firstElementChild?.classList?.contains('skeleton')
      && !mainEl.querySelector('.skeleton')) {
    mainEl.innerHTML = `<div class="loading">${escapeHtml(t('webRemote.empty.loadingLibrary'))}</div>`;
  }
  // Source roots scope path matches in search (parity with desktop). Fetched
  // alongside the library and awaited with it: fetched afterwards, a search
  // typed before they answered matched whole paths, so a word from the folders
  // ABOVE the sources (`appdata`, the user name) listed every video (FT-022).
  // If /sources fails, search still works, matching whole paths as before.
  // `library` is set only once both are in: set earlier, a search typed in
  // between got the cached list straight back, still without roots.
  const sourcesReady = sources ? null : loadSources().catch(() => null);
  let videos;
  try {
    const resp = await fetch('/api/remote/videos');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    videos = data.videos || [];
  } catch (err) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.loadFailedTitle'))}</div>
        <div>${escapeHtml(err.message)}</div>
      </div>`;
    throw err;
  }
  if (sourcesReady) await sourcesReady;
  library = videos;
  _scheduleDurationRefreshIfNeeded();
  // Kick off the search context build in the background — it needs the
  // three grouping endpoints fetched + inverted, which would otherwise
  // happen on first search keystroke and miss that initial render. If
  // the user already has a search active when context lands, re-render
  // so the freshly-available context affects the score.
  // Only the list on screen (rerenderCurrent), never render(): render() is a
  // view change and stops the open sync client, so a context landing after
  // the player had opened (search still set) cut the device off and rebuilt
  // the player under the user (R3-29). On the player view this is a no-op.
  ensureSearchContext().then(() => {
    if (uiState.search) rerenderCurrent();
  }).catch(() => { /* fall through — search degrades to no-context */ });
  // /sources failed above: retry once in the background, re-rendering an
  // active search when the roots land (the list only, as above).
  if (!sources) {
    loadSources().then(() => {
      if (uiState.search) rerenderCurrent();
    }).catch(() => { /* search matches whole paths until it answers */ });
  }
  return library;
}

// Silent re-fetches while the backend is still probing durations. Stops
// as soon as everything has a duration, the user navigates off, or we hit
// the attempt cap (don't poll forever for unprobe-able files — e.g.
// disconnected source).
let _durationRefreshTimer = null;
let _durationRefreshAttempts = 0;
const DURATION_REFRESH_MAX_ATTEMPTS = 5;
const DURATION_REFRESH_INTERVAL_MS = 4000;

function _scheduleDurationRefreshIfNeeded() {
  if (!library || library.length === 0) return;
  // "Missing" covers either no duration OR no speed stats (the backend
  // probes both in parallel after /register, so the phone just polls once
  // for both kinds of data).
  const missingCount = library.filter(v =>
    !v.duration || (v.hasFunscript && v.avgSpeed == null)
  ).length;
  if (missingCount === 0) {
    _durationRefreshAttempts = 0;
    return;
  }
  if (_durationRefreshAttempts >= DURATION_REFRESH_MAX_ATTEMPTS) return;
  if (_durationRefreshTimer) return;  // already scheduled

  _durationRefreshTimer = setTimeout(async () => {
    _durationRefreshTimer = null;
    _durationRefreshAttempts++;
    try {
      const resp = await fetch('/api/remote/videos');
      if (!resp.ok) return;
      const data = await resp.json();
      const fresh = data.videos || [];
      // Merge newly-learned duration + speed stats into the existing
      // library array so already-rendered views pick them up on the next
      // rerenderCurrent().
      const byId = new Map(fresh.map(v => [v.id, v]));
      let updated = 0;
      for (const v of library) {
        const hit = byId.get(v.id);
        if (!hit) continue;
        if (hit.duration && !v.duration) { v.duration = hit.duration; updated++; }
        if (hit.avgSpeed != null && v.avgSpeed == null) { v.avgSpeed = hit.avgSpeed; updated++; }
        if (hit.maxSpeed != null && v.maxSpeed == null) { v.maxSpeed = hit.maxSpeed; updated++; }
      }
      // Also refresh grouping caches so their totalDuration gets refreshed —
      // cheap, same backend call pattern the refresh button uses. Folder
      // tree doesn't need to rebuild because videos are merged in-place on
      // the same references the tree holds.
      if (updated > 0) {
        collections = null;
        playlists = null;
        categories = null;
        invalidateSearchContext();
        rerenderCurrent();
      }
    } catch { /* transient — the next attempt will retry */ }
    _scheduleDurationRefreshIfNeeded();
  }, DURATION_REFRESH_INTERVAL_MS);
}

/**
 * Fetch + cache the library source folders. Used to seed the folder tree
 * with its source roots (so the walker knows where to stop climbing).
 */
async function loadSources({ force = false } = {}) {
  if (sources && !force) return sources;
  // Shared while on its way (CB-23); a forced re-fetch (after a rescan)
  // starts its own, since the one on its way may predate the rescan.
  if (_sourcesLoad && !force) return _sourcesLoad;
  const load = (async () => {
    const resp = await fetch('/api/remote/sources');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    sources = data.sources || [];
    return sources;
  })().finally(() => {
    if (_sourcesLoad === load) _sourcesLoad = null;
  });
  _sourcesLoad = load;
  return load;
}

/**
 * Build the folder tree once per session, keyed on library + sources. Any
 * refresh clears both caches so rebuilding happens lazily on next access.
 */
async function ensureFolderIndex() {
  if (folderIndex) return folderIndex;
  const [vids, srcs] = await Promise.all([loadLibrary(), loadSources()]);
  folderIndex = buildFolderIndex(vids, srcs);
  return folderIndex;
}

/**
 * Build a Map<videoPath, string[]> of grouping names assigned to each
 * video — the same shape `library.js::_buildSearchContextMap` produces
 * on desktop. Without this, searching "gym" on mobile won't find videos
 * the user has put into a collection called "Gym" the way it does on
 * desktop. Lazy + cached: kicked off after `loadLibrary` so the context
 * is typically ready by the time the user types, but applyFilters does
 * a graceful fallback (omit contextMap) if the user beats the fetch.
 */
async function ensureSearchContext() {
  if (searchContextMap) return searchContextMap;
  if (_searchContextLoad) return _searchContextLoad;
  const load = (async () => {
    // Built again while it was thrown away (or the desktop's "Search also
    // finds tags" changed) during the build: back at the front, a build
    // started under the old setting was kept, and the search found nothing
    // by tag until the page was reloaded.
    for (let tries = 0; tries < 5; tries++) {
      const gen = _searchContextGen;
      const withTags = remoteSearchTags();
      const [cols, pls, cats] = await Promise.all([
        loadGrouping('collections'),
        loadGrouping('playlists'),
        loadGrouping('categories'),
      ]);
      const vids = library || await loadLibrary();
      const map = buildContextMapFromGroupings(vids, cols, pls, cats);
      // "Search also finds tags" on the desktop (forum #486): the slice's
      // labels join the map, as the desktop's index labels join its own.
      if (withTags) {
        try {
          const slice = await loadRemoteTags();
          addTagContext(map, slice?.videoTags, slice?.tags);
        } catch { /* no tags this time: names, folders and groupings still match */ }
      }
      if (gen !== _searchContextGen || withTags !== remoteSearchTags()) continue;
      searchContextMap = map;
      return map;
    }
    return null;
  })().finally(() => {
    if (_searchContextLoad === load) _searchContextLoad = null;
  });
  _searchContextLoad = load;
  return load;
}

/**
 * Generic loader for the view-only grouping endpoints. Caches per-kind so
 * switching modes doesn't re-fetch. Refresh button clears the cache.
 */
async function loadGrouping(kind) {
  const cache = { collections, playlists, categories }[kind];
  if (cache) return cache;
  const resp = await fetch(`/api/remote/${kind}`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  const out = data[kind] || [];
  if (kind === 'collections') collections = out;
  else if (kind === 'playlists') playlists = out;
  else if (kind === 'categories') categories = out;
  return out;
}

async function render() {
  // Every view change tears down the sync client for the previous view —
  // leaving it open would keep driving devices after the user navigates away.
  if (activeSyncClient) {
    activeSyncClient.stop();
    activeSyncClient = null;
  }

  const hash = location.hash.slice(1); // strip '#'
  // Back for every view; a playlist's page hides it again (renderGroupingDetail).
  sortBtn.hidden = false;

  if (hash.startsWith('play/')) {
    currentView = 'player';
    backBtn.hidden = false;
    await renderPlayer(hash.slice('play/'.length));
    return;
  }

  // Grouping detail: #collection/:id, #playlist/:id, #category/:id
  const detailMatch = hash.match(/^(collection|playlist|category)\/(.+)$/);
  if (detailMatch) {
    const kind = detailMatch[1] + 's';  // collection → collections
    currentMode = kind;
    currentView = 'grouping-detail';
    backBtn.hidden = false;
    await renderGroupingDetail(kind, detailMatch[2]);
    return;
  }

  // Grouping list: #collections, #playlists, #categories
  if (hash === 'collections' || hash === 'playlists' || hash === 'categories') {
    currentMode = hash;
    currentView = 'groupings';
    backBtn.hidden = true;
    setBrandTitle();
    await renderGroupingsList(hash);
    return;
  }

  // Folder browse: #folder (root — list of source folders) or
  // #folder/<canonicalPath> (contents of that folder — subfolders + videos).
  if (hash === 'folder') {
    currentMode = 'library';
    currentView = 'folders';
    backBtn.hidden = true;
    setBrandTitle();
    await renderFolderRoot();
    return;
  }
  if (hash.startsWith('folder/')) {
    currentMode = 'library';
    currentView = 'folder-detail';
    backBtn.hidden = false;
    const canonical = decodeURIComponent(hash.slice('folder/'.length));
    await renderFolderAt(canonical);
    return;
  }

  // Default: library mode
  currentMode = 'library';
  currentView = 'list';
  backBtn.hidden = true;
  setBrandTitle();
  await renderList();
}

// The library's header is the FunSync logo, not the word (Dave, 2026-12-03:
// "replace the funsync wording on the webremote with the logo"): the round
// logo, in Holiday with the desktop's gold ring and Santa hat (holiday.css).
// Its name for a screen reader is the brand, intentionally not translated.
// The --logo class lets the hat show above the title's clipped box.
function setBrandTitle() {
  const logo = document.createElement('span');
  logo.className = 'header__logo';
  logo.setAttribute('role', 'img');
  logo.setAttribute('aria-label', 'FunSync');
  titleEl.replaceChildren(logo);
  titleEl.classList.add('header__title--logo');
}

/** A view's name in the header (a folder, a playlist, a video): text, no logo. */
function setTitleText(text) {
  titleEl.classList.remove('header__title--logo');
  titleEl.replaceChildren();
  titleEl.textContent = text;
}

// Clean up the WebSocket on page unload so the desktop sees a clean
// disconnect (otherwise the socket hangs until TCP timeout).
window.addEventListener('beforeunload', () => {
  if (activeSyncClient) {
    activeSyncClient.stop();
    activeSyncClient = null;
  }
});

// The newest renderList call. Two can overlap (back at the front, the
// library reload's and the search setting's): the older one, which read the
// list before the setting changed, must not paint over the newer one after
// its skeleton wait (FLAKY-TESTS #11, 2026-12-18).
let _listRenderSeq = 0;

async function renderList() {
  const seq = ++_listRenderSeq;
  toolbarEl.classList.remove('toolbar--hidden');
  contentActionsEl.classList.remove('content-actions--hidden');
  syncControlsUI();
  renderBreadcrumb([{ label: 'Library' }]);
  // Paint shape-matching skeletons before the await so the layout
  // doesn't reflow when data arrives (§3.4.1a). Only while the library is
  // really on its way (CB-23): with it in memory there is nothing to wait
  // for, and skeletons painted anyway replaced the list on screen for the
  // 200 ms dwell, a flash on every search keystroke and on the re-render
  // when the search context landed.
  if (!library) {
    renderSkeletons(uiState.view === 'grid' ? 'card' : 'row',
                    uiState.view === 'grid' ? 6 : 8);
  }

  let videos;
  try {
    videos = await loadLibrary();
  } catch { return; }
  if (seq !== _listRenderSeq) return;

  // Dwell once before ANY post-fetch render — empty / no-match / data
  // all share the same calmness contract (§3.4.1a point 6).
  await awaitSkeletonMinDwell();
  if (seq !== _listRenderSeq) return;
  // Filtered after the wait, with the search and its setting as they are now.
  const filtered = applyFilters(videos);
  countEl.textContent = filtered.length ? `${filtered.length}` : '';

  if (videos.length === 0) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.noVideosTitle'))}</div>
        <div>${escapeHtml(t('webRemote.empty.noVideosBody'))}</div>
      </div>`;
    return;
  }
  if (filtered.length === 0) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.noMatchesTitle'))}</div>
        <div>${escapeHtml(t('webRemote.empty.noMatchesBody'))}</div>
      </div>`;
    return;
  }

  if (uiState.view === 'grid') {
    mainEl.innerHTML = '';
    mainEl.appendChild(renderGrid(filtered));
  } else {
    mainEl.innerHTML = '';
    mainEl.appendChild(renderRows(filtered));
  }
}

function applyFilters(videos) {
  let out = applyMatchedVrFilters(videos);
  if (uiState.search) {
    // Pass the lazily-built contextMap so collection / playlist /
    // category names contribute to the score (parity with desktop
    // library.js::_applyFilters). When `searchContextMap` is still
    // null (first keystroke before the background fetch returns),
    // fuzzySearch silently degrades to name + path matching — same
    // result the user got pre-fix, just without context boost.
    out = fuzzySearch(out, uiState.search, {
      // The same three options the desktop passes (library.js _applyFilters).
      searchPaths: true,
      // Path hits count from each source folder down, never the folders
      // above it (app test V35). loadLibrary waits for /api/remote/sources,
      // so the roots are here before the first search; only if that fetch
      // failed are whole paths matched (exact tokens only).
      pathRoots: (sources || []).map(s => s?.path),
      contextMap: searchContextMap || undefined,
    });
    // fuzzySearch returns results already ranked by relevance (exact
    // title match → prefix → word boundary → substring → fuzzy). Skip
    // sortVideos in this branch — re-sorting by name/duration/etc.
    // would throw that ranking away and let alphabetically-earlier
    // partial matches sink the exact-title match. Mirrors the desktop
    // gate at renderer/components/library.js:4252.
  } else {
    const [field, dir] = (uiState.sort || 'name:asc').split(':');
    out = sortVideos(out, field, dir || 'asc');
  }
  return out;
}

/**
 * Just the Matched/Unmatched + VR subset of filters — no search, no sort.
 * Reused when counting descendants for folder-empty-hide so the count
 * doesn't collapse just because the user's search query doesn't match any
 * video NAMES inside (those aren't relevant at the folder-row level).
 */
function applyMatchedVrFilters(videos) {
  let out = videos;
  if (uiState.tab === 'matched') out = out.filter(v => v.hasFunscript);
  else if (uiState.tab === 'unmatched') out = out.filter(v => !v.hasFunscript);
  if (uiState.vr === 'vr') out = out.filter(v => isVRVideo(v.name));
  else if (uiState.vr === 'flat') out = out.filter(v => !isVRVideo(v.name));
  if (uiState.type === 'audio') out = out.filter(v => isAudioName(v.path || v.name));
  else if (uiState.type === 'video') out = out.filter(v => !isAudioName(v.path || v.name));
  // Tags: the desktop's own filter over the desktop's merged keys. A video
  // the slice has no tags for matches no picked tag.
  if (uiState.tags.length) {
    const mode = uiState.tagMode === 'any' ? 'any' : 'facets';
    out = filterByTags(out, { include: uiState.tags, mode }, remoteTags?.videoTags || {});
  }
  // EroScripts post: the desktop decided each video's (`hasPost`, its own filter's rule).
  if (uiState.post === 'linked') out = out.filter((v) => v.hasPost === true);
  else if (uiState.post === 'unlinked') out = out.filter((v) => v.hasPost !== true);
  // Tagged: any tag in the desktop's slice (the same tags its Tags filter has).
  if (uiState.tagged === 'tagged' || uiState.tagged === 'untagged') {
    const vt = remoteTags?.videoTags || {};
    const want = uiState.tagged === 'tagged';
    out = out.filter((v) => ((Array.isArray(vt[v.path]) ? vt[v.path].length : 0) > 0) === want);
  }
  // Device speed: the desktop's rules (device-fit.js).
  const speed = speedFitState();
  if (speedFitActive(speed)) out = applySpeedFit(out, speed);
  return out;
}

/** The Device speed filter as kept (device-fit.js normalizeSpeedFit). */
function speedFitState() {
  return normalizeSpeedFit({
    device: uiState.speedDevice === 'any' ? null : uiState.speedDevice,
    show: uiState.speedShow,
    percent: uiState.speedPercent,
  });
}

/** A device's name in the sheet and on its chip. */
function speedDeviceLabel(id) {
  if (id === 'handy2ProOverclocked') return t('webRemote.filterSheet.speedOverclocked', { device: DEVICE_NAMES.handy2Pro });
  return DEVICE_NAMES[id] || String(id);
}

/** The sheet's Device speed rows: names, what is chosen, and the rows that show only once a device is. */
function syncSpeedFitUI() {
  for (const span of document.querySelectorAll('[data-speed-device]')) {
    span.textContent = speedDeviceLabel(span.dataset.speedDevice);
  }
  const on = speedFitActive(speedFitState());
  for (const el of document.querySelectorAll('[data-speed-fit-more]')) el.hidden = !on;
  const pct = document.getElementById('speedFitPercent');
  if (pct && document.activeElement !== pct) pct.value = String(uiState.speedPercent);
}

// The device-speed shares are worked out on request (the desktop's filter asks
// the same way); while any scripted video still has none, the list is fetched
// again now and then and the new shares merged in.
let _sharesTimer = null;
let _sharesAttempts = 0;
const SHARES_MAX_ATTEMPTS = 20;
const SHARES_INTERVAL_MS = 3000;

function onSpeedDeviceChanged() {
  syncSpeedFitUI();
  if (!speedFitActive(speedFitState())) return;
  fetch('/api/remote/speed-shares', { method: 'POST' }).catch(() => { /* asked again on the next pick */ });
  _sharesAttempts = 0;
  scheduleSharesRefresh();
}

function scheduleSharesRefresh() {
  if (_sharesTimer || !library || sharesMissing(library) === 0) return;
  if (_sharesAttempts >= SHARES_MAX_ATTEMPTS || !speedFitActive(speedFitState())) return;
  _sharesTimer = setTimeout(async () => {
    _sharesTimer = null;
    _sharesAttempts++;
    try {
      const resp = await fetch('/api/remote/videos');
      if (!resp.ok) return;
      const fresh = (await resp.json()).videos || [];
      const byId = new Map(fresh.map((v) => [v.id, v]));
      let updated = 0;
      for (const v of library || []) {
        const hit = byId.get(v.id);
        if (hit && hit.overCap && !v.overCap) { v.overCap = hit.overCap; updated++; }
      }
      if (updated > 0) rerenderCurrent();
    } catch { /* the next try */ }
    scheduleSharesRefresh();
  }, SHARES_INTERVAL_MS);
}

/** Any of the sheet's filters narrowing the list (match, VR, tags)? */
function filtersNarrow() {
  return uiState.tab !== 'all' || uiState.vr !== 'all' || uiState.type !== 'all' || uiState.tags.length > 0
    || uiState.post !== 'any' || uiState.tagged !== 'any' || speedFitActive(speedFitState());
}

// --- Grouping list view (collections / playlists / categories) ----------

async function renderGroupingsList(kind) {
  toolbarEl.classList.remove('toolbar--hidden');
  // Filters (matched/sort/vr) don't apply to grouping cards themselves,
  // only to the videos inside. Hide the action bar in the list view —
  // search stays visible (parity with desktop) so users can search the
  // grouping names directly.
  contentActionsEl.classList.add('content-actions--hidden');
  // syncControlsUI updates placeholder via currentMode, so the per-mode
  // text ("Search collections" etc.) lands automatically.
  syncControlsUI();
  renderBreadcrumb([{ label: getModeTitle(kind) }]);
  // Grouping rows take a different skeleton shape (badge + name + meta)
  renderSkeletons('grouping', 5);

  let items;
  try {
    items = await loadGrouping(kind);
  } catch (err) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.loadGroupingFailedTitle', { kind }))}</div>
        <div>${escapeHtml(err.message)}</div>
      </div>`;
    return;
  }

  // Filter grouping cards by search query. Reuses fuzzySearch (same
  // tokenisation / separator-flattening as the video search) so typing
  // "two girls" matches a collection named "Two-Girl Scenes" the same
  // way it would match a video filename. Wraps each grouping as a
  // {name, path} so fuzzySearch's name+path tiers don't error on
  // missing path; we strip the wrapper after.
  let filtered = items;
  if (uiState.search) {
    const wrapped = items.map(g => ({ name: g.name || '', path: g.name || '', _orig: g }));
    filtered = fuzzySearch(wrapped, uiState.search).map(w => w._orig);
  }

  countEl.textContent = filtered.length ? `${filtered.length}` : '';

  if (items.length === 0) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.noGroupingTitle', { kind }))}</div>
        <div>${escapeHtml(t('webRemote.empty.noGroupingBody', { kind }))}</div>
      </div>`;
    return;
  }
  if (filtered.length === 0) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.noMatchesTitle'))}</div>
        <div>${escapeHtml(t('webRemote.empty.noMatchesBodyShort'))}</div>
      </div>`;
    return;
  }

  await awaitSkeletonMinDwell();
  mainEl.innerHTML = '';
  const list = document.createElement('div');
  list.className = 'grouping-list';
  for (const item of filtered) list.appendChild(createGroupingRow(kind, item));
  mainEl.appendChild(list);
}

function createGroupingRow(kind, item) {
  const singular = kind.slice(0, -1); // collections → collection
  const row = document.createElement('div');
  row.className = 'grouping-row';
  row.addEventListener('click', () => { location.hash = `${singular}/${item.id}`; });

  // Colour dot for categories, icon tile for others
  const badge = document.createElement('span');
  badge.className = 'grouping-row__badge';
  if (kind === 'categories') {
    badge.classList.add('grouping-row__badge--dot');
    badge.style.backgroundColor = item.color || '#888';
  } else {
    badge.appendChild(svgIcon(kind === 'playlists' ? 'play' : 'layoutGrid', 18));
  }
  row.appendChild(badge);

  const info = document.createElement('div');
  info.className = 'grouping-row__info';
  const name = document.createElement('div');
  name.className = 'grouping-row__name';
  name.textContent = item.name;
  info.appendChild(name);
  const sub = document.createElement('div');
  sub.className = 'grouping-row__sub';
  const countLabel = item.videoCount === 1 ? '1 video' : `${item.videoCount || 0} videos`;
  const runtime = formatTotalDuration(item.totalDuration || 0);
  sub.textContent = runtime ? `${countLabel} • ${runtime}` : countLabel;
  info.appendChild(sub);
  row.appendChild(info);

  const chev = document.createElement('span');
  chev.className = 'grouping-row__chev';
  chev.textContent = '›';
  row.appendChild(chev);

  return row;
}

// --- Folder browse (real subfolder tree) --------------------------------
//
// Ports the desktop's folder-index walker. The root view lists source
// roots; drilling in shows that folder's immediate subfolders + any
// videos that live directly at that level. Subfolders are further
// drillable.
//
// Hash scheme:
//   #folder                        → root (list of source roots)
//   #folder/<encodedCanonicalPath> → folder at that canonical path
//
// The canonical path already uses forward slashes + lowercased drive
// letter, so encodeURIComponent gives us a URL-safe round-trip.

async function renderFolderRoot() {
  toolbarEl.classList.remove('toolbar--hidden');
  // Show the action bar so Matched/VR filters can hide empty sources.
  // Sort is conceptually allowed but defaults to name (no other key
  // applies to source folders) — the bar is shown unchanged for
  // simplicity. User taps the chip to remove a filter if needed.
  contentActionsEl.classList.remove('content-actions--hidden');
  searchInput.placeholder = t('webRemote.search.sources');
  syncControlsUI();
  renderBreadcrumb([{ label: t('webRemote.breadcrumb.folders') }]);
  // Source list = grouping-row shape (badge + label + sub).
  renderSkeletons('grouping', 3);

  let index;
  try {
    index = await ensureFolderIndex();
  } catch (err) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.loadFoldersFailedTitle'))}</div>
        <div>${escapeHtml(err.message)}</div>
      </div>`;
    return;
  }

  // Source roots only — every node where isSourceRoot is true.
  const roots = [...index.values()].filter(n => n.isSourceRoot);

  // Pre-compute filtered descendant counts once per source so the filter
  // can hide empty sources. We deliberately skip the search filter here —
  // search at this level matches source NAMES, not descendants.
  let items = roots.map(n => {
    const all = descendantsOf(index, n.path);
    const matching = applyMatchedVrFilters(all);
    return {
      path: n.path,
      label: n.label,
      videoCount: matching.length,   // filtered count drives the "X videos" sub
      totalCount: all.length,        // kept for the "no matches" check
      totalDuration: matching.reduce((sum, v) => sum + (v.duration || 0), 0),
    };
  });

  // Hide empties when filters are active (Matched/Unmatched, VR or tags);
  // leave always-empty source roots visible when no filter is on so the user
  // still sees their configured sources.
  const filtersActive = filtersNarrow();
  if (filtersActive) items = items.filter(s => s.videoCount > 0);

  if (uiState.search) {
    const q = uiState.search.toLowerCase();
    items = items.filter(s => s.label.toLowerCase().includes(q));
  }
  // Natural sort, as the desktop's folder view (library.js compareNames;
  // CB-24): "Set 2" before "Set 10".
  items.sort((a, b) => compareNames(a.label, b.label));

  countEl.textContent = items.length ? `${items.length}` : '';

  if (items.length === 0) {
    const title = filtersActive ? t('webRemote.empty.noMatchesTitle') : t('webRemote.empty.noSourcesTitle');
    const hint = filtersActive
      ? t('webRemote.empty.noSourcesFilteredBody')
      : t('webRemote.empty.noSourcesBody');
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(title)}</div>
        <div>${escapeHtml(hint)}</div>
      </div>`;
    return;
  }

  await awaitSkeletonMinDwell();
  mainEl.innerHTML = '';
  const list = document.createElement('div');
  list.className = 'grouping-list';
  for (const item of items) list.appendChild(createFolderRow(item));
  mainEl.appendChild(list);
}

/**
 * Render a single folder's contents: subfolders first (as folder rows),
 * then videos at this level (as the usual grid/list). This mirrors the
 * desktop's drilled-folder view.
 */
async function renderFolderAt(canonicalFolderPath) {
  toolbarEl.classList.remove('toolbar--hidden');
  contentActionsEl.classList.remove('content-actions--hidden');
  // Placeholder is set after we resolve the folder name (below) so the
  // breadcrumb-aware label drives both the title and the search hint.
  syncControlsUI();

  let index;
  try {
    index = await ensureFolderIndex();
  } catch { return; }

  const node = index.get(canonicalFolderPath);
  if (!node) {
    setTitleText(t('webRemote.breadcrumb.notFound'));
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.folderNotFoundTitle'))}</div>
        <div>${escapeHtml(t('webRemote.empty.folderNotFoundBody'))}</div>
      </div>`;
    return;
  }

  // Header title = this folder's label; back button already visible.
  setTitleText(node.label);

  // Inline folder breadcrumb above the grid. Renamed local from
  // `breadcrumbEl` to `folderCrumbEl` post-redesign so it no longer
  // shadows the new top-level `breadcrumbEl` global. Top breadcrumb
  // also gets populated from the same crumbs so the user has a
  // matching path indicator in the header (Nielsen #1 visibility).
  const crumbs = breadcrumbOf(index, canonicalFolderPath);
  const folderCrumbEl = document.createElement('nav');
  folderCrumbEl.className = 'folder-breadcrumb';
  const rootCrumb = document.createElement('button');
  rootCrumb.type = 'button';
  rootCrumb.className = 'folder-breadcrumb__item';
  rootCrumb.textContent = t('webRemote.breadcrumb.allSources');
  rootCrumb.addEventListener('click', () => { location.hash = 'folder'; });
  folderCrumbEl.appendChild(rootCrumb);
  for (let i = 0; i < crumbs.length; i++) {
    const sep = document.createElement('span');
    sep.className = 'folder-breadcrumb__sep';
    sep.textContent = '›';
    folderCrumbEl.appendChild(sep);
    const crumb = crumbs[i];
    const isCurrent = i === crumbs.length - 1;
    if (isCurrent) {
      const label = document.createElement('span');
      label.className = 'folder-breadcrumb__item folder-breadcrumb__item--current';
      label.textContent = crumb.label;
      folderCrumbEl.appendChild(label);
    } else {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'folder-breadcrumb__item';
      btn.textContent = crumb.label;
      btn.addEventListener('click', () => {
        location.hash = `folder/${encodeURIComponent(crumb.path)}`;
      });
      folderCrumbEl.appendChild(btn);
    }
  }
  // Mirror the same trail into the top breadcrumb.
  renderBreadcrumb([
    { label: t('webRemote.breadcrumb.folders'), hash: 'folder' },
    ...crumbs.map((c, i) => ({
      label: c.label,
      hash: i < crumbs.length - 1
        ? `folder/${encodeURIComponent(c.path)}`
        : null,
    })),
  ]);

  // Children — subfolders first, then videos at this folder level. When
  // Matched/VR filters are active, each subfolder is counted against them
  // and hidden if zero matching descendants remain. Keeps drilled views
  // consistent with the "hide empty sources" root behaviour.
  const filtersActive = filtersNarrow();
  const subfolders = [...node.childFolders]
    .map(p => index.get(p))
    .filter(Boolean)
    .map(n => {
      const descendants = descendantsOf(index, n.path);
      const matching = applyMatchedVrFilters(descendants);
      return {
        path: n.path,
        label: n.label,
        videoCount: matching.length,
        totalDuration: matching.reduce((sum, v) => sum + (v.duration || 0), 0),
      };
    })
    .filter(n => !filtersActive || n.videoCount > 0)
    .sort((a, b) => compareNames(a.label, b.label));

  // Filter videos at this level — only the ones directly in `node.videos`,
  // NOT descendants. Mirrors desktop behaviour: drilling is explicit.
  const filtered = applyFilters(node.videos);
  const totalCount = subfolders.length + filtered.length;
  countEl.textContent = totalCount ? `${totalCount}` : '';

  mainEl.innerHTML = '';
  mainEl.appendChild(folderCrumbEl);

  if (subfolders.length === 0 && filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = `
      <div class="empty__title">${escapeHtml(t('webRemote.empty.emptyFolderTitle'))}</div>
      <div>${escapeHtml(t('webRemote.empty.emptyFolderBody'))}</div>`;
    mainEl.appendChild(empty);
    return;
  }

  if (subfolders.length > 0) {
    const subList = document.createElement('div');
    subList.className = 'grouping-list';
    for (const item of subfolders) subList.appendChild(createFolderRow(item));
    mainEl.appendChild(subList);
  }

  if (filtered.length > 0) {
    if (uiState.view === 'grid') mainEl.appendChild(renderGrid(filtered));
    else mainEl.appendChild(renderRows(filtered));
  }
}

function createFolderRow(item) {
  const row = document.createElement('div');
  row.className = 'grouping-row';
  row.addEventListener('click', () => {
    location.hash = `folder/${encodeURIComponent(item.path)}`;
  });

  const badge = document.createElement('span');
  badge.className = 'grouping-row__badge';
  badge.appendChild(svgIcon('folder', 18));
  row.appendChild(badge);

  const info = document.createElement('div');
  info.className = 'grouping-row__info';
  const name = document.createElement('div');
  name.className = 'grouping-row__name';
  name.textContent = item.label;
  info.appendChild(name);
  const sub = document.createElement('div');
  sub.className = 'grouping-row__sub';
  const countLabel = item.videoCount === 1 ? '1 video' : `${item.videoCount} videos`;
  const runtime = formatTotalDuration(item.totalDuration);
  sub.textContent = runtime ? `${countLabel} • ${runtime}` : countLabel;
  info.appendChild(sub);
  row.appendChild(info);

  const chev = document.createElement('span');
  chev.className = 'grouping-row__chev';
  chev.textContent = '›';
  row.appendChild(chev);

  return row;
}

// --- Grouping detail view (videos inside a selected grouping) ------------

async function renderGroupingDetail(kind, id) {
  toolbarEl.classList.remove('toolbar--hidden');
  contentActionsEl.classList.remove('content-actions--hidden');
  // A playlist is shown in its own order, so it has nothing to sort (below).
  sortBtn.hidden = kind === 'playlists';
  // Placeholder hint is "Search" inside a grouping (the user is filtering
  // to a single grouping's video set, so a generic placeholder fits).
  searchInput.placeholder = t('webRemote.search.short');
  syncControlsUI();
  renderSkeletons(uiState.view === 'grid' ? 'card' : 'row',
                  uiState.view === 'grid' ? 6 : 8);

  // Load the grouping list, main library, and the folder index in
  // parallel. The index is needed so the "In folder: X" jump link can
  // resolve the collection's common ancestor to an actual tree node.
  let grouping, allVideos;
  try {
    [grouping, allVideos] = await Promise.all([
      loadGrouping(kind),
      loadLibrary(),
      ensureFolderIndex().catch(() => null),  // best-effort — no jump if this fails
    ]);
  } catch { return; }

  const item = grouping.find(g => g.id === id);
  if (!item) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.groupingNotFoundTitle'))}</div>
        <div>${escapeHtml(t('webRemote.empty.groupingNotFoundBody', { kind }))}</div>
      </div>`;
    // Put the title in the header anyway
    setTitleText(t('webRemote.breadcrumb.notFound'));
    return;
  }

  // Show the grouping's name in the header — no brand-accent for these
  setTitleText(item.name || t('webRemote.breadcrumb.unnamed'));
  // Breadcrumb: parent grouping list → current grouping name. Tapping
  // the parent returns to the index view (Nielsen #3 user control,
  // Shneiderman #4 closure of the drill-down dialog).
  renderBreadcrumb([
    { label: getModeTitle(kind), hash: kind },
    { label: item.name || t('webRemote.breadcrumb.unnamed') },
  ]);

  // Filter the library down to this grouping's video IDs. A playlist's
  // videos come in the PLAYLIST's order, as on the desktop, where the order
  // is the playlist (Move, drag, Sort and Undo all change it). This page
  // used to sort them by the phone's sort (Name A-Z by default), so the list
  // and Play all ran in name order whatever the desktop said; the API's
  // `videoIds` were in the right order (block E2 verify-1, also in v0.9.2).
  // So in a playlist the Sort button goes, Matched / VR still filter (in
  // order), and a search still ranks by relevance. Collections and
  // categories are sets: they keep the phone's sort.
  const isPlaylist = kind === 'playlists';
  let videos;
  if (isPlaylist) {
    const byId = new Map(allVideos.map(v => [v.id, v]));
    const seen = new Set();
    videos = (item.videoIds || [])
      .filter(vid => byId.has(vid) && !seen.has(vid) && seen.add(vid))
      .map(vid => byId.get(vid));
  } else {
    const videoSet = new Set(item.videoIds || []);
    videos = allVideos.filter(v => videoSet.has(v.id));
  }
  const filtered = isPlaylist && !uiState.search ? applyMatchedVrFilters(videos) : applyFilters(videos);
  countEl.textContent = filtered.length ? `${filtered.length}` : '';

  if (videos.length === 0) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.groupingEmptyTitle'))}</div>
        <div>${escapeHtml(t('webRemote.empty.groupingEmptyBody', { kind }))}</div>
      </div>`;
    return;
  }
  if (filtered.length === 0) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.noMatchesTitle'))}</div>
        <div>${escapeHtml(t('webRemote.empty.noMatchesBody'))}</div>
      </div>`;
    return;
  }

  await awaitSkeletonMinDwell();
  mainEl.innerHTML = '';

  // Desktop parity: when a collection (or playlist/category) was pinned
  // from a folder, its videos share a common ancestor. Show a small
  // "Open folder" affordance so the user can jump into folder-browse at
  // that location — mobile's equivalent of the desktop's auto-navigate.
  const anchor = _buildFolderJumpLink(videos);
  if (anchor) mainEl.appendChild(anchor);

  // Play All / Shuffle bar (F1). Plays the FILTERED set (what's on
  // screen), honoring the playlist's balance-by-script flag when this
  // grouping is a playlist (desktop parity — zaikechi's weighting fix).
  if (filtered.length > 0) {
    const bar = document.createElement('div');
    bar.className = 'playall-bar';
    const balance = kind === 'playlists' && !!item.balanceByScript;

    const playAllBtn = document.createElement('button');
    playAllBtn.type = 'button';
    playAllBtn.className = 'playall-bar__btn playall-bar__btn--primary';
    playAllBtn.append(svgIcon('play', 16));
    playAllBtn.append(document.createTextNode(t('webRemote.actions.playAll')));
    playAllBtn.addEventListener('click', () => {
      startPhoneQueue(filtered, { shuffled: false, label: item.name || '' });
    });

    const shuffleBtn = document.createElement('button');
    shuffleBtn.type = 'button';
    shuffleBtn.className = 'playall-bar__btn';
    shuffleBtn.textContent = t('webRemote.actions.shufflePlay');
    shuffleBtn.addEventListener('click', () => {
      startPhoneQueue(filtered, { shuffled: true, balance, label: item.name || '' });
    });

    bar.append(playAllBtn, shuffleBtn);
    mainEl.appendChild(bar);
  }

  if (uiState.view === 'grid') mainEl.appendChild(renderGrid(filtered));
  else mainEl.appendChild(renderRows(filtered));
}

/**
 * Build a clickable "In folder: X" bar for views that have a well-defined
 * common ancestor (pinned-from-folder collections, categories that
 * happen to cluster in one folder, etc). Returns null when there's no
 * usable ancestor — e.g. videos spanning multiple drives, or an ancestor
 * that isn't actually a node in the folder tree.
 */
function _buildFolderJumpLink(videos) {
  if (!videos || videos.length < 2) return null;
  if (!folderIndex) return null;

  const paths = videos.map(v => v.path).filter(Boolean);
  if (paths.length < 2) return null;

  const ancestor = commonAncestorOfFiles(paths);
  if (!ancestor) return null;

  // Only jump into ancestors that are actually nodes in the tree. If the
  // common ancestor is "c:/" or some path above every source root, we'd
  // land nowhere useful — skip the affordance.
  const node = folderIndex.get(ancestor);
  if (!node) return null;

  // Trail built from the tree itself so labels (source-root name vs
  // folder basename) match the breadcrumb the user sees after tapping.
  const trail = breadcrumbOf(folderIndex, ancestor).map(c => c.label).join(' › ');
  if (!trail) return null;

  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'folder-jump';
  link.addEventListener('click', () => {
    location.hash = `folder/${encodeURIComponent(ancestor)}`;
  });

  const icon = document.createElement('span');
  icon.className = 'folder-jump__icon';
  icon.appendChild(svgIcon('folder', 16));
  link.appendChild(icon);

  const label = document.createElement('span');
  label.className = 'folder-jump__label';
  // The path in bold, put in by the code: the message held <strong>, which
  // the phone's ICU formatter reads as a rich-text tag, so it failed and the
  // page showed "In folder: {path}" unfilled (FT-104, fixed 2026-11-22).
  // A marker stands in for the path; the text around it stays as each
  // language orders it. No innerHTML: the folder names are the user's.
  label.replaceChildren(...folderJumpLabelParts(t, trail));
  link.appendChild(label);

  const chev = document.createElement('span');
  chev.className = 'folder-jump__chev';
  chev.textContent = '›';
  link.appendChild(chev);

  return link;
}

function renderGrid(videos) {
  const grid = document.createElement('div');
  grid.className = 'grid';
  for (const v of videos) grid.appendChild(createCard(v));
  return grid;
}

function renderRows(videos) {
  const list = document.createElement('div');
  list.className = 'list';
  for (const v of videos) list.appendChild(createRow(v));
  return list;
}

function createCard(v) {
  const card = document.createElement('div');
  card.className = v.disabled ? 'card card--disabled' : 'card';
  card.addEventListener('click', () => { location.hash = `play/${v.id}`; });

  const thumb = document.createElement('img');
  thumb.className = 'card__thumb';
  thumb.alt = '';
  thumb.loading = 'lazy';
  wireThumb(thumb, v.thumbUrl, () => {
    const ph = document.createElement('div');
    ph.className = 'card__thumb card__thumb--placeholder';
    ph.appendChild(svgIcon('play', 28));
    thumb.replaceWith(ph);
  });
  const thumbWrap = document.createElement('div');
  thumbWrap.style.position = 'relative';
  thumbWrap.appendChild(thumb);
  if (v.duration) {
    const dur = document.createElement('span');
    dur.className = 'card__thumb-dur';
    dur.textContent = formatDuration(v.duration);
    thumbWrap.appendChild(dur);
  }
  card.appendChild(thumbWrap);

  const body = document.createElement('div');
  body.className = 'card__body';
  const title = document.createElement('div');
  title.className = 'card__title';
  title.textContent = v.name;
  body.appendChild(title);

  const meta = document.createElement('div');
  meta.className = 'card__meta';
  if (v.sourceName) {
    const src = document.createElement('span');
    src.textContent = v.sourceName;
    meta.appendChild(src);
  }
  if (v.hasFunscript) {
    const b = document.createElement('span');
    b.className = 'card__badge';
    b.textContent = t('webRemote.badge.script');
    meta.appendChild(b);
  }
  if (isVRVideo(v.name)) {
    const b = document.createElement('span');
    b.className = 'card__badge card__badge--vr';
    b.textContent = t('webRemote.badge.vr');
    meta.appendChild(b);
  }
  // Speed badge (grid/card view only — matches desktop library)
  const speedBadge = createSpeedBadge(v, { withText: true });
  if (speedBadge) meta.appendChild(speedBadge);

  body.appendChild(meta);
  card.appendChild(body);
  return card;
}

/**
 * Build a speed badge (gauge icon + optional avg-speed text) colour-coded
 * by the same thresholds the desktop library uses:
 *   avgSpeed >=450 → insane, >=350 → extreme, >=250 → fast,
 *                 >=150 → medium,   <150 → slow.
 * Returns null when the video has no script or the stats haven't been
 * probed yet. `withText=true` appends the avg value as a short number
 * so grid cards show "[◎] 280" at a glance.
 */
function createSpeedBadge(v, { withText = false } = {}) {
  const avg = v.avgSpeed;
  const max = v.maxSpeed;
  // Null = not yet probed; 0 = probed but script empty/unreadable.
  if (avg == null || max == null) return null;
  if (avg === 0 && max === 0) return null;

  let tone;
  if (avg >= 450)      tone = 'insane';
  else if (avg >= 350) tone = 'extreme';
  else if (avg >= 250) tone = 'fast';
  else if (avg >= 150) tone = 'medium';
  else                 tone = 'slow';

  const b = document.createElement('span');
  b.className = `card__badge card__badge--speed-${tone}`;
  b.title = t('webRemote.player.speedTooltip', { avg, max });
  b.appendChild(svgIcon('gauge', 11));
  if (withText) {
    const txt = document.createElement('span');
    txt.className = 'card__badge-text';
    txt.textContent = String(avg);
    b.appendChild(txt);
  }
  return b;
}

function createRow(v) {
  const row = document.createElement('div');
  row.className = v.disabled ? 'list__row list__row--disabled' : 'list__row';
  row.addEventListener('click', () => { location.hash = `play/${v.id}`; });

  const thumb = document.createElement('img');
  thumb.className = 'list__thumb';
  thumb.loading = 'lazy';
  thumb.alt = '';
  wireThumb(thumb, v.thumbUrl, () => {
    const ph = document.createElement('div');
    ph.className = 'list__thumb list__thumb--placeholder';
    ph.appendChild(svgIcon('play', 22));
    thumb.replaceWith(ph);
  });
  row.appendChild(thumb);

  const info = document.createElement('div');
  info.className = 'list__info';
  const title = document.createElement('div');
  title.className = 'list__title';
  title.textContent = v.name;
  info.appendChild(title);
  const sub = document.createElement('div');
  sub.className = 'list__sub';
  const parts = [];
  if (v.sourceName) parts.push(v.sourceName);
  if (v.duration) parts.push(formatDuration(v.duration));
  const text = document.createElement('span');
  text.textContent = parts.join(' • ');
  sub.appendChild(text);
  if (v.hasFunscript) {
    const b = document.createElement('span');
    b.className = 'list__badge';
    b.textContent = t('webRemote.badge.script');
    sub.appendChild(b);
  }
  if (isVRVideo(v.name)) {
    const b = document.createElement('span');
    b.className = 'list__badge';
    b.textContent = t('webRemote.badge.vr');
    sub.appendChild(b);
  }
  info.appendChild(sub);
  row.appendChild(info);
  return row;
}

// --- Controls wiring -------------------------------------------------------

// Short debounce so swipe-typing / autocorrect don't rebuild the grid on
// every intermediate keystroke. 120 ms is below the typical keystroke gap
// while still feeling responsive.
let _searchDebounce = null;
const SEARCH_DEBOUNCE_MS = 120;

searchInput.addEventListener('input', () => {
  searchClear.hidden = !searchInput.value;
  clearTimeout(_searchDebounce);
  _searchDebounce = setTimeout(() => {
    uiState.search = searchInput.value;
    renderListIfActive();
  }, SEARCH_DEBOUNCE_MS);
});
// Pressing the keyboard's Search key should commit immediately — don't
// make the user wait out the debounce.
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    clearTimeout(_searchDebounce);
    uiState.search = searchInput.value;
    renderListIfActive();
    searchInput.blur(); // dismiss the on-screen keyboard
  }
});
searchClear.addEventListener('click', () => {
  clearTimeout(_searchDebounce);
  searchInput.value = '';
  uiState.search = '';
  searchClear.hidden = true;
  renderListIfActive();
  searchInput.focus();
});
// Sort + Filters open the bottom sheet. The sheet's radio inputs commit
// state on change → syncControlsUI() re-renders the chip strip + active
// list. Sheets stay open after a selection so the user can refine
// multiple filters in one trip (Shneiderman #4 closure: open → choose
// → close, with the closing being explicit not implicit).
sortBtn.addEventListener('click', () => openSheet(sortSheetEl));
filtersBtn.addEventListener('click', () => {
  openSheet(filterSheetEl);
  // The Tags section fills in once the desktop's tags are here; a later open
  // asks whether they changed since (one small request per open).
  const before = remoteTags;
  loadRemoteTags({ check: true }).then((now) => {
    renderTagFilterSection();
    if (now !== before && before) {
      syncControlsUI();
      if (uiState.tags.length) rerenderCurrent();
    }
  }).catch(() => { /* no tags section, or the old one kept */ });
});

// ============================================================
// Scroll-tracked toolbar — moves 1:1 with the user's finger. Scroll
// down N pixels → toolbar slides up N pixels (clamped to its own
// height, so it can fully disappear but never overshoot). Scroll up
// is symmetric. Because the toolbar is a sticky child of the scroll
// container, sliding it up reveals the content it was overlaying —
// no empty strip and no layout reflow. Twitter / Reddit / Medium use
// this same pattern.
//
// Why 1:1 instead of threshold-snap: a threshold + transition feels
// like a state change happening "at" the user, whereas 1:1 tracking
// feels like the toolbar is physically attached to the scroll —
// closer to the OS-native pull-to-refresh / overscroll feel.
//
// Pause behavior (when tracking does nothing this frame):
//   - viewport ≥ 1024 px: desktop has plenty of vertical space; the
//     auto-hide is a phone-screen pattern. Reset on entry.
//   - search input focused: shifting the toolbar under the user's
//     thumb mid-typing is hostile.
//   - any sheet is open: the page isn't the user's focus.
//   - `.toolbar--hidden` set: player view — already invisible.
// ============================================================
const _toolbarMobileQuery = window.matchMedia('(max-width: 1023px)');
let _toolbarLastScrollY = 0;
let _toolbarOffset = 0;     // 0 = visible, negative = shifted up
let _toolbarScrollRaf = 0;

function _evaluateToolbarCollapse() {
  const y = mainScrollEl.scrollTop;
  const delta = y - _toolbarLastScrollY;
  _toolbarLastScrollY = y;

  if (!_toolbarMobileQuery.matches) {
    if (_toolbarOffset !== 0) _resetToolbar();
    return;
  }
  if (toolbarEl.classList.contains('toolbar--hidden')) return;
  if (document.activeElement === searchInput) return;
  if (document.querySelector('.sheet:not([hidden])')) return;

  // Scroll DOWN (delta > 0) → offset becomes more negative (toolbar slides up).
  // Scroll UP   (delta < 0) → offset moves back toward 0.
  // Clamped to [-toolbarHeight, 0]: can fully disappear, can't overshoot
  // either bound. offsetHeight is read each frame because filter chips
  // appearing / disappearing changes the toolbar's size.
  // Math.round keeps the transform on whole-pixel boundaries — momentum
  // scroll on iOS reports fractional scrollTop values, and a fractional
  // transform leaves a sub-pixel rendering seam at the bounding edge.
  const raw = Math.max(-toolbarEl.offsetHeight, Math.min(0, _toolbarOffset - delta));
  const next = Math.round(raw);
  if (next !== _toolbarOffset) {
    _toolbarOffset = next;
    // translate3d (vs translateY) forces the toolbar onto its own
    // compositor layer on every browser — no surprises with paint
    // promotion and no flicker at the seams.
    toolbarEl.style.transform = next === 0 ? '' : `translate3d(0, ${next}px, 0)`;
  }
}

function _resetToolbar() {
  _toolbarOffset = 0;
  toolbarEl.style.transform = '';
  _toolbarLastScrollY = mainScrollEl.scrollTop;
}

mainScrollEl.addEventListener('scroll', () => {
  if (_toolbarScrollRaf) return;
  _toolbarScrollRaf = requestAnimationFrame(() => {
    _toolbarScrollRaf = 0;
    _evaluateToolbarCollapse();
  });
}, { passive: true });

// Crossing the desktop breakpoint mid-session (window resize, rotation):
// reset so the toolbar isn't stuck at a stale offset on a layout that
// doesn't support the auto-hide. addEventListener is widely supported
// but optional-chained for environments that only expose `addListener`.
_toolbarMobileQuery.addEventListener?.('change', () => {
  if (!_toolbarMobileQuery.matches && _toolbarOffset !== 0) _resetToolbar();
});

// When the toolbar transitions out of `toolbar--hidden` (returning from
// player view, or a mode-switch that re-enables it), reset any stale
// offset from before the hide. The 5 call sites that toggle `--hidden`
// stay untouched — observing class mutations centrally is more robust
// than threading a "show toolbar" helper through each of them.
let _wasToolbarHidden = toolbarEl.classList.contains('toolbar--hidden');
new MutationObserver(() => {
  const isHidden = toolbarEl.classList.contains('toolbar--hidden');
  if (_wasToolbarHidden && !isHidden && _toolbarOffset !== 0) {
    _resetToolbar();
  }
  _wasToolbarHidden = isHidden;
}).observe(toolbarEl, { attributes: true, attributeFilter: ['class'] });

// Sheet close paths: backdrop click, close button, Escape key. Each is
// wired centrally so adding a new sheet doesn't need three new handlers.
for (const el of document.querySelectorAll('[data-close-sheet]')) {
  el.addEventListener('click', (e) => {
    const sheet = e.currentTarget.closest('.sheet');
    if (sheet) closeSheet(sheet);
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const open = document.querySelector('.sheet:not([hidden])');
    if (open) { e.preventDefault(); closeSheet(open); return; }
  }
  // `/` focuses search at tablet/desktop widths only — on mobile the
  // search bar is already visible at the top of the toolbar so the
  // shortcut is redundant. Skip when an input is already focused so
  // typing a literal `/` in the search box doesn't loop.
  if (e.key === '/' && window.innerWidth >= 600 &&
      document.activeElement !== searchInput &&
      !(document.activeElement instanceof HTMLInputElement) &&
      !(document.activeElement instanceof HTMLTextAreaElement)) {
    e.preventDefault();
    searchInput.focus();
  }
});

// Device speed's percent (2026-12-10): a whole number 0-100, as the desktop's.
{
  const pct = document.getElementById('speedFitPercent');
  if (pct) {
    pct.addEventListener('change', () => {
      uiState.speedPercent = clampPercent(pct.value);
      pct.value = String(uiState.speedPercent);
      syncControlsUI();
      renderListIfActive();
    });
  }
}

// Filter sheet radios — wire them generically by `data-filter` so we
// don't have to hand-roll per-control listeners. New filter groups can
// be added in HTML alone.
for (const group of document.querySelectorAll('.sheet__options')) {
  const key = group.dataset.filter;     // 'tab' | 'vr' | 'sort'
  if (!key) continue;
  group.addEventListener('change', (e) => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement) || input.type !== 'radio') return;
    if (key === 'sort') {
      // The radio value is a FIELD; direction comes from the per-field
      // memory. Writing the raw value here would drop the direction and
      // leave `uiState.sort` a bare field, which the list-builder's
      // `split(':')` would read as an undefined direction.
      const field = input.value;
      uiState.sort = `${field}:${uiState.sortDirs[field] || DEFAULT_SORT_DIRS[field] || 'asc'}`;
    } else {
      uiState[key] = input.value;
    }
    if (key === 'speedDevice') onSpeedDeviceChanged();
    if (key === 'tagged' && uiState.tagged !== 'any' && !remoteTags) {
      loadRemoteTags().then(() => rerenderCurrent()).catch(() => { /* no tags: none match */ });
    }
    saveFilterState();
    syncControlsUI();
    renderListIfActive();
    // Sort sheet closes on picking a different field — single-choice flow,
    // closure follows the choice. Flipping direction (below) keeps it open.
    // Filter sheet stays open so filter changes can be stacked.
    if (key === 'sort') closeSheet(sortSheetEl);
  });

  // Re-tapping the ALREADY-selected sort row flips its direction. `change`
  // never fires for an already-checked radio, so this doesn't overlap with
  // the handler above. Bound to the RADIO, not the row: a label forwards a
  // synthetic click to its control which bubbles back up, so a row-mounted
  // handler would run twice and the flip would undo itself.
  if (key === 'sort') {
    // The arrows: that field in that order, in one tap (Eroto, forum #477,
    // 2026-12-03: "just open the menu and tap the down arrow"). Another
    // field's arrow is a pick (the sheet closes, as picking its row does);
    // the chosen row's arrows change its order and the sheet stays open, as
    // tapping that row again does; its own order does nothing. Inside the
    // label, a button's click never reaches the radio.
    group.addEventListener('click', (e) => {
      const arrow = e.target instanceof Element ? e.target.closest('.sheet__option-dir') : null;
      if (!arrow) return;
      e.preventDefault();
      e.stopPropagation();
      const field = arrow.closest('.sheet__option')?.querySelector('input[name="sort"]')?.value;
      if (!field || !SORT_FIELDS.some((o) => o.field === field)) return;
      const [curField, curDir] = sortParts();
      const dir = arrow.dataset.dir === 'desc' ? 'desc' : 'asc';
      if (field === curField && dir === curDir) return;
      uiState.sortDirs[field] = dir;
      uiState.sort = `${field}:${dir}`;
      saveFilterState();
      syncControlsUI();
      renderListIfActive();
      if (field !== curField) closeSheet(sortSheetEl);
    });
    group.addEventListener('click', (e) => {
      const input = e.target;
      if (!(input instanceof HTMLInputElement) || input.type !== 'radio') return;
      const [curField] = sortParts();
      if (input.value !== curField) return; // selection — `change` handles it
      const dir = uiState.sortDirs[curField] === 'asc' ? 'desc' : 'asc';
      uiState.sortDirs[curField] = dir;
      uiState.sort = `${curField}:${dir}`;
      saveFilterState();
      syncSortSheet();
      renderListIfActive();
      // Sheet stays open so the wording change is visible and reversible.
    });
  }
}

viewToggle.addEventListener('click', () => {
  uiState.view = uiState.view === 'grid' ? 'list' : 'grid';
  saveFilterState();
  syncControlsUI();
  renderListIfActive();
});

// Folder-browse toggle — independent of grid/list (works with either in
// detail view). Tapping toggles between the folder source list and the
// regular library list; the hash change re-runs `render()`. Search
// preserved across the toggle (post-redesign 3.3.1) so the user
// doesn't lose their query.
folderToggle.addEventListener('click', () => {
  const inFolder = currentView === 'folders' || currentView === 'folder-detail';
  location.hash = inFolder ? '' : 'folder';
});

// Mode tabs — clicking switches top-level view (library / collections /
// playlists / categories). Hash navigation so the phone's back button
// works. Search query is PRESERVED across modes (post-redesign 3.3.1):
// the placeholder updates to reflect the current scope ("Search
// collections", etc.) but the query stays so a user typing "gym" can
// switch from Library to Collections and immediately see matching
// collections rather than a blank slate.
for (const btn of navTabsEl.querySelectorAll('.nav-tabs__tab')) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode;
    location.hash = mode === 'library' ? '' : mode;
  });
}

// Manual refresh + auto-refresh when the user returns to the tab (covers
// "I added videos on desktop while the phone was in my pocket" case).
// After asking the desktop to rescan its source folders, the fresh video list
// doesn't land instantly — the desktop polls the rescan-request counter every
// ~3s, then scans. A single immediate re-fetch (done by the click handler
// below) would miss files just dropped into a folder, so poll a few more times
// until the list actually changes (or the window elapses). `prevIds` is the set
// the phone knew *before* refresh, so we can tell when the rescan added or
// removed something. Total window ~7.5s covers the desktop poll + a typical
// scan; a very large library that scans slower just needs a second tap.
const RESCAN_POLL_DELAYS_MS = [1500, 1500, 2000, 2500];
async function _pollForRescanResult(prevIds) {
  for (const delay of RESCAN_POLL_DELAYS_MS) {
    await new Promise(r => setTimeout(r, delay));
    let fresh;
    try {
      const resp = await fetch('/api/remote/videos');
      if (!resp.ok) continue;
      const data = await resp.json();
      fresh = data.videos || [];
    } catch { continue; }
    const freshIds = new Set(fresh.map(v => v.id));
    const changed = freshIds.size !== prevIds.size
      || [...freshIds].some(id => !prevIds.has(id));
    if (changed) {
      // Re-fetch the source roots before adopting the list: loadLibrary()
      // returns early once `library` is set, so it would never fetch them,
      // and a search with no roots matched whole paths again (FT-022). A
      // failed fetch keeps the roots the phone already had.
      try { await loadSources({ force: true }); } catch { /* keep the old roots */ }
      // Adopt the fresh list and drop the derived caches so groupings /
      // folder tree / search context rebuild against it, then re-render.
      library = fresh;
      folderIndex = null;
      collections = null;
      playlists = null;
      categories = null;
      invalidateSearchContext();
      _scheduleDurationRefreshIfNeeded();
      rerenderCurrent();
      return;
    }
  }
}

refreshBtn.addEventListener('click', () => {
  // Baseline: the IDs the phone currently knows, so the post-rescan poll can
  // tell when the desktop's rescan has actually landed new/removed videos.
  const prevIds = new Set((library || []).map(v => v.id));

  // Clear all caches so the next render re-fetches fresh.
  library = null;
  sources = null;
  _libraryLoad = null;   // a load still on its way is not shared after this
  _sourcesLoad = null;
  folderIndex = null;
  collections = null;
  playlists = null;
  categories = null;
  // searchContextMap was derived from the three groupings + library —
  // forget it too so it gets rebuilt against the fresh data on next
  // search. Without this, a user who refreshes after editing a
  // collection on desktop would still see stale collection-name
  // matches in mobile search.
  invalidateSearchContext();
  // Reset duration-refresh budget so the user gets a fresh 5-attempt
  // polling window (useful when the backend just finished scanning and
  // the user hits refresh to see durations).
  _durationRefreshAttempts = 0;
  if (_durationRefreshTimer) { clearTimeout(_durationRefreshTimer); _durationRefreshTimer = null; }

  // Ask the desktop to rescan its source folders + re-register. The phone only
  // ever sees the desktop's last-pushed snapshot, so a file just dropped into a
  // source folder is invisible until the desktop rescans. Fire-and-forget; the
  // immediate rerender below shows the current snapshot and _pollForRescanResult
  // adopts the fresh list once the desktop's rescan lands.
  try { fetch('/api/remote/request-rescan', { method: 'POST' }).catch(() => {}); } catch { /* offline — snapshot refresh still runs */ }

  reloadRemoteTags();
  refreshBtn.classList.add('header__action--spinning');
  rerenderCurrent()
    .then(() => _pollForRescanResult(prevIds))
    .finally(() => {
      refreshBtn.classList.remove('header__action--spinning');
    });
});

// Back to the front: the desktop's theme, style and "Search also finds tags"
// as they are now (read only at load before: manual test 2026-12-04). A
// changed search setting rebuilds the search context and redraws a search.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  refreshRemoteDesktopPrefs().then((searchChanged) => {
    if (!searchChanged) return;
    invalidateSearchContext();
    // Redrawn once the context with the new setting is built: redrawn at
    // once it searched with no context at all, and nothing redrew it after.
    if (searchInput && searchInput.value.trim()) {
      ensureSearchContext().then(() => rerenderCurrent()).catch(() => rerenderCurrent());
    }
  });
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (currentView === 'list' || currentView === 'groupings' ||
      currentView === 'grouping-detail' || currentView === 'folders' ||
      currentView === 'folder-detail') {
    library = null;
    sources = null;
    _libraryLoad = null;
    _sourcesLoad = null;
    folderIndex = null;
    collections = null;
    playlists = null;
    categories = null;
    invalidateSearchContext();
    reloadRemoteTags();
    rerenderCurrent();
  }
});

// ============================================================
// Sheets — bottom-sheet on mobile, side-drawer at >= 600px.
// Single open-at-a-time policy: opening one closes any other.
// Focus management: trap focus inside the open sheet so VoiceOver /
// TalkBack don't escape into the masked content (a11y).
// ============================================================
let _lastFocusBeforeSheet = null;
function openSheet(sheetEl) {
  // Close any other open sheet first — only one at a time keeps the
  // mental model simple (Norman conceptual model).
  for (const open of document.querySelectorAll('.sheet:not([hidden])')) {
    if (open !== sheetEl) closeSheet(open);
  }
  if (!sheetEl.hidden) return;
  _lastFocusBeforeSheet = document.activeElement;
  sheetEl.hidden = false;
  // Move focus to the close button so screen readers announce the
  // dialog and keyboard users can immediately Esc-out.
  sheetEl.querySelector('[data-close-sheet]')?.focus();
}
function closeSheet(sheetEl) {
  if (sheetEl.hidden) return;
  sheetEl.hidden = true;
  // Return focus to the trigger button (Shneiderman #7 user control —
  // predictable; the user came from there).
  if (_lastFocusBeforeSheet && document.contains(_lastFocusBeforeSheet)) {
    _lastFocusBeforeSheet.focus();
  }
  _lastFocusBeforeSheet = null;
}

// ============================================================
// Filter chips — visualise active filters; clicking the X removes
// that one filter (Shneiderman #6 reversibility, Nielsen #6 recognition).
// Re-rendered every syncControlsUI tick. Cheap (max 2 chips).
// ============================================================
// Labels and aria-labels through t(), from filter-chips.js (FT-063): they
// were English literals here, in every language.
function renderFilterChips() {
  const chips = chipModel(uiState, t, { tagLabel: tagChipLabel, deviceLabel: speedDeviceLabel });
  filterChipsEl.replaceChildren();
  filterChipsEl.hidden = chips.length === 0;
  for (const c of chips) {
    const chip = document.createElement('button');
    chip.className = 'filter-chip';
    chip.type = 'button';
    chip.setAttribute('aria-label', c.ariaLabel);
    const text = document.createElement('span');
    text.textContent = c.label;
    chip.appendChild(text);
    const close = document.createElement('span');
    close.className = 'filter-chip__close';
    close.appendChild(svgIcon('x', 12));
    chip.appendChild(close);
    chip.addEventListener('click', () => {
      if (c.key === 'tag') {
        uiState.tags = uiState.tags.filter((k) => k !== c.value);
        renderTagFilterSection();
      } else {
        uiState[c.key] = FILTER_DEFAULTS[c.key];
        saveFilterState();
      }
      if (c.key === 'speedDevice') syncSpeedFitUI();
      syncControlsUI();
      renderListIfActive();
    });
    filterChipsEl.appendChild(chip);
  }
}

function updateFiltersBadge() {
  let active = 0;
  for (const key of ['tab', 'vr', 'type', 'post', 'tagged', 'speedDevice']) {
    if (uiState[key] && uiState[key] !== FILTER_DEFAULTS[key]) active++;
  }
  // Each picked tag is a chip, and counts (as on the desktop).
  active += uiState.tags.length;
  if (active > 0) {
    filtersBadge.textContent = String(active);
    filtersBadge.hidden = false;
  } else {
    filtersBadge.hidden = true;
  }
}

// ============================================================
// Tags (P1 tags, 2026-11-18): the filter sheet's Tags section. The same
// facet groups as the desktop's Filters picker; facet names and the length
// unit come from the shared locale bundles (tags.facet.*, tags.lengthMinutes),
// tag values are shown as the desktop shows them. Untrusted text (tag names)
// only ever goes in through textContent.
// ============================================================
const tagGroupEl = document.getElementById('tagFilterGroup');
const tagFindRowEl = document.getElementById('tagFilterFindRow');
const tagFindEl = document.getElementById('tagFilterFind');
const tagFacetsEl = document.getElementById('tagFilterFacets');

/** `tags.facet.*` key names (a dash is not used in locale keys). */
function tagFacetName(facet) {
  return t(`tags.facet.${facet === 'script-type' ? 'scriptType' : facet}`);
}

/** A tag as shown: a length gets its unit ("10-25 min"), anything else as given. */
function shownTagLabel(tag) {
  const label = String(tag?.label ?? '');
  return tag?.facet === 'length' ? t('tags.lengthMinutes', { range: label }) : label;
}

/** A picked key's tag: from the slice, else read off the key itself. */
function tagForKey(key) {
  const known = (remoteTags?.tags || []).find((tag) => tag.key === key);
  if (known) return known;
  const colon = key.indexOf(':');
  const facet = colon > 0 ? key.slice(0, colon) : '';
  return FACET_IDS.includes(facet)
    ? { key, facet, label: key.slice(colon + 1) }
    : { key, facet: 'content', label: key };
}

/** The chip for a picked tag: "Device: the handy", translated. */
function tagChipLabel(key) {
  const tag = tagForKey(key);
  return t('webRemote.filterChips.tag', { facet: tagFacetName(tag.facet), label: shownTagLabel(tag) });
}

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Fetch the desktop's tag slice; callers share a load on its way. Held
 * already: kept as is, unless `force` (fetch it again) or `check` (ask
 * whether it changed: the version it came with goes along, and an
 * "unchanged" answer keeps it).
 */
function loadRemoteTags({ force = false, check = false } = {}) {
  if (remoteTags && !force && !check) return Promise.resolve(remoteTags);
  if (!_remoteTagsLoad) {
    const known = remoteTags && !force && remoteTagsVersion ? remoteTagsVersion : null;
    const load = (async () => {
      const resp = await fetch(known ? `/api/remote/tags?version=${encodeURIComponent(known)}` : '/api/remote/tags');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (known && data?.unchanged === true && data.version === known && remoteTags) return remoteTags;
      remoteTagsVersion = typeof data?.version === 'string' && data.version ? data.version : null;
      // A new slice: a search context built with the old labels goes (forum #486).
      invalidateSearchContext();
      remoteTags = {
        videoTags: isPlainObject(data?.videoTags) ? data.videoTags : {},
        tags: (Array.isArray(data?.tags) ? data.tags : []).filter((tag) => isPlainObject(tag)
          && typeof tag.key === 'string' && tag.key
          && FACET_IDS.includes(tag.facet) && (typeof tag.label === 'string' || typeof tag.label === 'number')),
      };
      return remoteTags;
    })().finally(() => {
      if (_remoteTagsLoad === load) _remoteTagsLoad = null;
    });
    _remoteTagsLoad = load;
  }
  return _remoteTagsLoad;
}

/**
 * Refresh / back to the tab: fetch the slice again IN PLACE (the old one
 * stays until the new one lands), when it was ever loaded or a tag is
 * picked. A failed fetch keeps the old one.
 */
function reloadRemoteTags() {
  if (!remoteTags && !uiState.tags.length) return;
  loadRemoteTags({ force: true }).then(() => {
    renderTagFilterSection();
    syncControlsUI();
    if (uiState.tags.length) rerenderCurrent();
  }).catch(() => { /* keep what we had */ });
}

const _tagCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Draw the Tags section from the slice, the picked tags and the find box. */
function renderTagFilterSection() {
  if (!tagGroupEl || !tagFacetsEl) return;
  const tags = remoteTags?.tags || [];
  tagGroupEl.hidden = tags.length === 0;
  tagFacetsEl.replaceChildren();
  if (!tags.length) return;
  if (tagFindRowEl) tagFindRowEl.hidden = tags.length <= TAG_FIND_MIN;
  const query = tags.length > TAG_FIND_MIN ? foldForMatch(tagFindQuery) : '';
  const picked = new Set(uiState.tags);
  let shown = 0;
  for (const facet of FACET_IDS) {
    const inFacet = tags
      .filter((tag) => tag.facet === facet
        && (!query || picked.has(tag.key) || foldForMatch(shownTagLabel(tag)).includes(query)))
      .sort((a, b) => _tagCollator.compare(String(a.label), String(b.label)));
    if (!inFacet.length) continue;
    const group = document.createElement('div');
    group.className = 'sheet__tag-facet';
    group.setAttribute('role', 'group');
    const title = document.createElement('h4');
    title.className = 'sheet__tag-facet-title';
    title.id = `tagFacet-${facet}`;
    title.textContent = tagFacetName(facet);
    group.setAttribute('aria-labelledby', title.id);
    const options = document.createElement('div');
    options.className = 'sheet__options';
    for (const tag of inFacet) {
      const row = document.createElement('label');
      row.className = 'sheet__option sheet__option--tag';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = tag.key;
      input.checked = picked.has(tag.key);
      const count = Number.isFinite(tag.count) ? tag.count : 0;
      input.setAttribute('aria-label', t('webRemote.filterSheet.tagAria', { label: shownTagLabel(tag), count }));
      const text = document.createElement('span');
      text.textContent = shownTagLabel(tag);
      const counter = document.createElement('span');
      counter.className = 'sheet__option-count';
      counter.setAttribute('aria-hidden', 'true');
      counter.textContent = String(count);
      row.append(input, text, counter);
      options.appendChild(row);
      shown += 1;
    }
    group.append(title, options);
    tagFacetsEl.appendChild(group);
  }
  if (!shown) {
    const empty = document.createElement('p');
    empty.className = 'sheet__tag-empty';
    empty.textContent = t('webRemote.filterSheet.tagsNoMatch', { query: tagFindQuery.trim() });
    tagFacetsEl.appendChild(empty);
  }
}

// A tag ticked or unticked: the list follows, the sheet stays open (as the
// match and VR filters do). Not saved: the tag filter is not remembered.
tagFacetsEl?.addEventListener('change', (e) => {
  const input = e.target;
  if (!(input instanceof HTMLInputElement) || input.type !== 'checkbox') return;
  const key = input.value;
  uiState.tags = input.checked
    ? [...uiState.tags.filter((k) => k !== key), key]
    : uiState.tags.filter((k) => k !== key);
  syncControlsUI();
  renderListIfActive();
});
tagFindEl?.addEventListener('input', () => {
  tagFindQuery = tagFindEl.value;
  renderTagFilterSection();
});

// ============================================================
// Search placeholder — mode-aware (Norman signifier 3.3.2).
// ============================================================
// Resolved at call time so a locale switch / future picker reflects
// immediately. Falls back to the generic 'Search' label if the current
// mode isn't one of the four known modes.
function updateSearchPlaceholder() {
  const key = `webRemote.search.${currentMode}`;
  const value = t(key);
  searchInput.placeholder = (value && value !== key) ? value : t('webRemote.search.short');
}

// ============================================================
// Breadcrumb — persistent "where am I" beneath the title (Nielsen #1).
// Rendered on every render() pass so it tracks hash navigation.
// Empty / single-segment paths hide the breadcrumb so a top-level
// view doesn't carry visual noise.
// ============================================================
// Resolved at call time — same pattern as updateSearchPlaceholder so
// breadcrumb labels track the active locale.
function getModeTitle(kind) {
  const key = `webRemote.nav.${kind}`;
  const value = t(key);
  return (value && value !== key) ? value : kind;
}
function renderBreadcrumb(segments) {
  // segments: array of { label, hash } — hash null for current
  if (!segments || segments.length <= 1) {
    breadcrumbEl.hidden = true;
    breadcrumbEl.replaceChildren();
    return;
  }
  breadcrumbEl.hidden = false;
  breadcrumbEl.replaceChildren();
  segments.forEach((s, i) => {
    if (i > 0) {
      const sep = document.createElement('span');
      sep.className = 'breadcrumb__sep';
      sep.appendChild(svgIcon('chevronRight', 12));
      breadcrumbEl.appendChild(sep);
    }
    const isLast = i === segments.length - 1;
    if (isLast || s.hash == null) {
      const span = document.createElement('span');
      span.className = 'breadcrumb__item breadcrumb__item--current';
      span.textContent = s.label;
      breadcrumbEl.appendChild(span);
    } else {
      const btn = document.createElement('button');
      btn.className = 'breadcrumb__item';
      btn.type = 'button';
      btn.textContent = s.label;
      btn.addEventListener('click', () => { location.hash = s.hash; });
      breadcrumbEl.appendChild(btn);
    }
  });
}

// ============================================================
// Skeleton render — clones a template into the main content area
// while a fetch is pending. The template's shape matches the real
// content shape so when data arrives, the layout doesn't reflow
// (§3.4.1a). 200 ms minimum dwell makes brief loads feel calmer
// than instant flash-then-content.
// ============================================================
let _skeletonShownAt = 0;
function renderSkeletons(kind, count) {
  const tmplId = {
    card: 'tmpl-skeleton-card',
    row: 'tmpl-skeleton-row',
    grouping: 'tmpl-skeleton-grouping',
  }[kind];
  if (!tmplId) return;
  const tmpl = document.getElementById(tmplId);
  if (!tmpl) return;

  const wrap = document.createElement('div');
  wrap.className = kind === 'card' ? 'grid' : (kind === 'grouping' ? 'grouping-list' : 'list');
  for (let i = 0; i < count; i++) {
    wrap.appendChild(tmpl.content.cloneNode(true));
  }
  mainEl.replaceChildren(wrap);
  _skeletonShownAt = performance.now();
}

/**
 * Wait out the 200ms minimum dwell time before swapping skeletons for
 * real content. Awaited by render functions just before they call
 * `mainEl.innerHTML = ...` so the user sees a calm transition rather
 * than a flicker on fast paths.
 */
async function awaitSkeletonMinDwell() {
  if (!_skeletonShownAt) return;
  const elapsed = performance.now() - _skeletonShownAt;
  const MIN_DWELL_MS = 200;
  if (elapsed < MIN_DWELL_MS) {
    await new Promise(r => setTimeout(r, MIN_DWELL_MS - elapsed));
  }
  _skeletonShownAt = 0;
}

function syncControlsUI() {
  // Bottom-nav active state — driven by aria-selected (which CSS
  // also keys off, so visuals + accessibility stay in lockstep).
  for (const btn of navTabsEl.querySelectorAll('.nav-tabs__tab')) {
    btn.setAttribute('aria-selected', btn.dataset.mode === currentMode ? 'true' : 'false');
  }
  // Sheet radio group reflects current uiState
  for (const input of document.querySelectorAll('.sheet input[type="radio"]')) {
    const group = input.closest('.sheet__options');
    const key = group?.dataset.filter;
    if (!key) continue;
    // Sort rows hold a bare field; the rest hold their whole value.
    input.checked = key === 'sort'
      ? sortParts()[0] === input.value
      : uiState[key] === input.value;
  }
  syncSortSheet();
  syncSpeedFitUI();
  // Search input
  if (searchInput.value !== uiState.search) searchInput.value = uiState.search;
  searchClear.hidden = !uiState.search;
  updateSearchPlaceholder();

  // View toggle icon — shows the icon for the view you'll switch TO.
  viewIconSlot.replaceChildren(svgIcon(uiState.view === 'grid' ? 'layoutList' : 'layoutGrid', 18));
  viewToggle.setAttribute('aria-pressed', uiState.view === 'grid' ? 'true' : 'false');

  // Folder toggle active when we're inside the folder-browse flow.
  const inFolder = currentView === 'folders' || currentView === 'folder-detail';
  folderToggle.setAttribute('aria-pressed', inFolder ? 'true' : 'false');

  // Filter chips + count badge
  renderFilterChips();
  updateFiltersBadge();
}

// Re-run whichever view is currently active. Used for filter changes,
// search debounce, refresh, and tab visibility events.
function rerenderCurrent() {
  if (currentView === 'list') return renderList();
  if (currentView === 'groupings') return renderGroupingsList(currentMode);
  if (currentView === 'grouping-detail') {
    const m = location.hash.slice(1).match(/^(collection|playlist|category)\/(.+)$/);
    if (m) return renderGroupingDetail(m[1] + 's', m[2]);
  }
  if (currentView === 'folders') return renderFolderRoot();
  if (currentView === 'folder-detail') {
    const hash = location.hash.slice(1);
    if (hash.startsWith('folder/')) {
      return renderFolderAt(decodeURIComponent(hash.slice('folder/'.length)));
    }
  }
  return Promise.resolve();
}
// Back-compat alias — old code path used this name.
const renderListIfActive = rerenderCurrent;

function saveFilterState() {
  try {
    localStorage.setItem('funsync.remote.ui', JSON.stringify({
      tab: uiState.tab,
      sort: uiState.sort,
      sortDirs: uiState.sortDirs,
      vr: uiState.vr,
      view: uiState.view,
    }));
  } catch { /* ignore quota */ }
}

function loadFilterState() {
  try {
    return JSON.parse(localStorage.getItem('funsync.remote.ui') || '{}');
  } catch {
    return {};
  }
}

// --- Native player fallback -------------------------------------------
//
// The V4 overlay replaced `<video controls>` on 2026-08-04. Dave's report,
// 2026-08-21: "when it was a basic web player this worked fine, ever since
// we did the UI update it's been hot garbage" — seeks landing badly and
// audio drifting out of step on files that play correctly elsewhere.
//
// Removing fastSeek addressed one mechanism, and it was not enough. Rather
// than have him wait on a player he cannot use, this hands the video back
// to the browser: stock chrome, the browser's own seek implementation,
// nothing of ours between the finger and the element.
//
// Per DEVICE, not per user — it is a property of the phone's browser, and
// the one phone that needs it should not change anything for anyone else.
// Device sync is unaffected either way: the engines follow `timeupdate`,
// `seeked` and `play`/`pause` from the element itself, which the native
// controls fire exactly as ours do.
//
// What it costs: chapter markers, the A-B loop, the gap-skip chip and the
// double-tap skip gestures all live in the overlay. The escape hatch is
// worth more than the extras when the extras are what is broken.
// Which gesture started the current seek, for the telemetry line.
//
// MODULE scope on purpose: it is WRITTEN by seekTo() inside
// buildPlayerControls and READ by the 'seeking' listener inside
// renderPlayer — two sibling functions, no shared closure. Declared inside
// renderPlayer it was simply undeclared where seekTo assigns it, and this
// file is an ES module, so that assignment threw a ReferenceError instead of
// creating a global. seekTo() died before setting currentTime, which broke
// EVERY seek in the player: the scrub thumb followed your finger and then
// snapped back on the next timeupdate, and the ±10s taps did nothing
// (Dave: "cant seek at all now it just jumps back to its original position",
// 2026-08-21). Found by driving the real player in Chrome.
let seekKind = null;

const NATIVE_CONTROLS_KEY = 'funsync.remote.nativeControls';

function useNativeControls() {
  try {
    return localStorage.getItem(NATIVE_CONTROLS_KEY) === '1';
  } catch {
    return false;
  }
}

function setNativeControls(on) {
  try {
    if (on) localStorage.setItem(NATIVE_CONTROLS_KEY, '1');
    else localStorage.removeItem(NATIVE_CONTROLS_KEY);
  } catch { /* private browsing — the toggle just will not persist */ }
}

// Position to restore after the player is rebuilt by the toggle, so
// switching modes does not throw the user back to the start.
let pendingResumeSec = null;

async function renderPlayer(id) {
  // Player view is full-bleed media — hide the entire toolbar AND the
  // breadcrumb so the video gets the full screen. Bottom nav stays
  // visible (user can still mode-switch out, by design).
  toolbarEl.classList.add('toolbar--hidden');
  breadcrumbEl.hidden = true;
  const videos = await loadLibrary();
  const video = videos.find(v => v.id === id);
  if (!video) {
    mainEl.innerHTML = `
      <div class="empty">
        <div class="empty__title">${escapeHtml(t('webRemote.empty.videoNotFoundTitle'))}</div>
        <div>${escapeHtml(t('webRemote.empty.videoNotFoundBody'))}</div>
      </div>`;
    return;
  }

  setTitleText(video.name);
  countEl.textContent = '';

  const wrap = document.createElement('div');
  wrap.className = 'player';

  // Wrap the video so the loading overlay can absolute-position over
   // the video frame specifically (not the whole player column).
  const videoWrap = document.createElement('div');
  videoWrap.className = 'player__video-wrap';
  const videoEl = document.createElement('video');
  videoEl.className = 'player__video';
  videoEl.src = video.streamUrl;
  // Custom controls (V4) — stock browser chrome replaced by our overlay,
  // built after the wrapper is assembled below. Unless the user has asked
  // for the browser's own player back (see useNativeControls).
  const nativeControls = useNativeControls();
  videoEl.controls = nativeControls;
  videoEl.playsInline = true;
  videoEl.preload = 'metadata';
  if (video.subtitleUrl) {
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.src = video.subtitleUrl;
    track.default = true;
    track.srclang = 'en';
    videoEl.appendChild(track);
  } else if (mayHaveEmbeddedSubtitles(video.path)) {
    // No subtitle file beside it: the subtitles inside it (#268), asked
    // for now and added when they come (the CC button appears with them).
    addEmbeddedSubtitleTracks(videoEl, video);
  }
  videoWrap.appendChild(videoEl);

  // Loading overlay shown over the video during desktop-side script
  // re-uploads (variant switch with Handy connected). `.hidden` toggles
  // visibility; CSS positions it absolute inside the video wrapper.
  const loadingOverlay = document.createElement('div');
  loadingOverlay.className = 'player__loading-overlay';
  loadingOverlay.hidden = true;
  const spinner = document.createElement('div');
  spinner.className = 'player__loading-spinner';
  const loadingText = document.createElement('div');
  loadingText.className = 'player__loading-text';
  loadingText.textContent = t('webRemote.player.switching');
  loadingOverlay.appendChild(spinner);
  loadingOverlay.appendChild(loadingText);
  videoWrap.appendChild(loadingOverlay);

  // Buffering spinner: a network seek on phone Wi-Fi with a big file takes
  // real seconds, and the player showed NOTHING for them — the stall read
  // as the app being broken rather than the network working. Spinner only
  // (no text, no dim): universal signal, zero locale strings, and the
  // controls stay usable so a mid-stall retarget on the seek bar works.
  // The 150ms arm delay keeps local/buffered seeks from flashing it.
  const bufferSpinner = document.createElement('div');
  bufferSpinner.className = 'player__buffer-spinner';
  bufferSpinner.setAttribute('aria-hidden', 'true');
  const bufferSpinnerInner = document.createElement('div');
  bufferSpinnerInner.className = 'player__loading-spinner';
  bufferSpinner.appendChild(bufferSpinnerInner);
  bufferSpinner.hidden = true;
  videoWrap.appendChild(bufferSpinner);
  let bufferSpinTimer = null;
  const armBufferSpinner = () => {
    if (bufferSpinTimer || !bufferSpinner.hidden) return;
    bufferSpinTimer = setTimeout(() => {
      bufferSpinTimer = null;
      bufferSpinner.hidden = false;
    }, 150);
  };
  const clearBufferSpinner = () => {
    if (bufferSpinTimer) { clearTimeout(bufferSpinTimer); bufferSpinTimer = null; }
    bufferSpinner.hidden = true;
  };
  videoEl.addEventListener('seeking', armBufferSpinner);
  videoEl.addEventListener('waiting', armBufferSpinner);
  videoEl.addEventListener('stalled', armBufferSpinner);
  videoEl.addEventListener('playing', clearBufferSpinner);
  videoEl.addEventListener('canplay', clearBufferSpinner);
  videoEl.addEventListener('pause', clearBufferSpinner);
  videoEl.addEventListener('error', clearBufferSpinner);

  // --- Seek telemetry ---------------------------------------------------
  // "The web remote still takes a while to seek" is unanswerable from the
  // desktop: the desktop cannot see the phone's video element, and the
  // backend log only shows that a range request happened, not what the
  // player was waiting for. The 2026-08-18 stall fix needed wire captures
  // for the same reason (Dave, 2026-08-21).
  //
  // So each seek reports three numbers: how long until `seeked`, how long
  // until it was actually playing again, and — the one that splits the
  // diagnosis in half — whether the target was already BUFFERED. A buffered
  // seek that is slow is a player or decode problem; an unbuffered one is
  // bytes, which means the network or the range serving.
  let lastKnownTime = 0;
  let seekMark = null;
  const isBuffered = (t) => {
    try {
      const b = videoEl.buffered;
      for (let i = 0; i < b.length; i++) {
        if (t >= b.start(i) && t <= b.end(i)) return true;
      }
    } catch { /* buffered can throw before metadata */ }
    return false;
  };
  const reportSeek = (mark) => {
    try {
      const body = JSON.stringify({
        kind: mark.kind,
        from: mark.from,
        to: mark.to,
        buffered: mark.buffered,
        seekedMs: Math.round(mark.seekedMs ?? -1),
        playingMs: Math.round(performance.now() - mark.at),
      });
      // Fire-and-forget: a diagnostic must never add latency to the thing
      // it is measuring.
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/remote/seek-timing', new Blob([body], { type: 'application/json' }));
      } else {
        fetch('/api/remote/seek-timing', {
          method: 'POST', body, keepalive: true,
          headers: { 'Content-Type': 'application/json' },
        }).catch(() => {});
      }
    } catch { /* never let telemetry break playback */ }
  };
  videoEl.addEventListener('timeupdate', () => {
    if (!seekMark) lastKnownTime = videoEl.currentTime;
  });
  videoEl.addEventListener('seeking', () => {
    const to = videoEl.currentTime;
    seekMark = {
      at: performance.now(),
      from: lastKnownTime,
      to,
      buffered: isBuffered(to),
      kind: seekKind || 'unknown',
      seekedMs: null,
    };
    seekKind = null;
  });
  videoEl.addEventListener('seeked', () => {
    if (!seekMark) return;
    seekMark.seekedMs = performance.now() - seekMark.at;
    lastKnownTime = videoEl.currentTime;
    // If it is already playable there is nothing more to wait for; otherwise
    // `playing`/`canplay` below closes the record.
    if (videoEl.readyState >= 3) {
      reportSeek(seekMark);
      seekMark = null;
    }
  });
  const closeSeekRecord = () => {
    if (!seekMark || seekMark.seekedMs === null) return;
    reportSeek(seekMark);
    seekMark = null;
  };
  videoEl.addEventListener('playing', closeSeekRecord);
  videoEl.addEventListener('canplay', closeSeekRecord);

  // Switching control modes rebuilds the player; put the user back where
  // they were rather than at 0:00.
  if (pendingResumeSec != null) {
    const resumeAt = pendingResumeSec;
    pendingResumeSec = null;
    videoEl.addEventListener('loadedmetadata', () => {
      try { videoEl.currentTime = resumeAt; } catch { /* ignore */ }
    }, { once: true });
  }

  wrap.appendChild(videoWrap);

  // Custom control overlay (V4) — center play, seek bar with chapter
  // markers, A-B loop, gap skip, mute, fullscreen. Skipped entirely in
  // native mode: the point of the fallback is that nothing of ours sits
  // between the finger and the video element.
  // An audio file: the desktop's visualiser over the black box, and the screen kept on while it plays (2026-12-15,
  // audio-tile.js). With the browser's own controls, only the screen is kept on (an overlay would hide them).
  const audioCtl = isAudioName(video.path || video.name)
    ? attachAudioTile(videoWrap, videoEl, { overlay: !nativeControls })
    : null;
  if (!nativeControls) buildPlayerControls(videoWrap, videoEl, video, { audioCtl });

  // Mode toggle. Lives in the player view because that is where someone is
  // standing when they decide the player is not working for them.
  const controlsToggle = document.createElement('button');
  controlsToggle.type = 'button';
  controlsToggle.className = 'player__controls-toggle';
  controlsToggle.textContent = nativeControls
    ? t('webRemote.player.useCustomControls')
    : t('webRemote.player.useNativeControls');
  controlsToggle.addEventListener('click', () => {
    pendingResumeSec = videoEl.currentTime || 0;
    setNativeControls(!nativeControls);
    renderPlayer(video.id);
  });
  wrap.appendChild(controlsToggle);

  // Device-sync status pill above the video. Populated by server messages.
  const pill = document.createElement('div');
  pill.className = 'player__sync-pill';
  pill.textContent = t('webRemote.player.connecting');
  pill.dataset.state = 'connecting';
  wrap.appendChild(pill);

  // A video this browser cannot play (WMV, MPEG-2, an Xvid AVI...): say so
  // and how, instead of a play button that does nothing. The backend serves
  // the desktop's converted copy when there is one, which plays (2026-11-26).
  // Its own line: the pill above is rewritten by the device status.
  const cantPlay = document.createElement('div');
  cantPlay.className = 'player__note player__note--error';
  cantPlay.setAttribute('role', 'alert');
  cantPlay.hidden = true;
  wrap.appendChild(cantPlay);
  videoEl.addEventListener('error', () => {
    const code = videoEl.error?.code;
    if (code !== 3 && code !== 4) return; // a network drop has its own handling
    cantPlay.textContent = t('webRemote.player.cantPlay');
    cantPlay.hidden = false;
  });

  // ---- Orgasm Switch remote button (F2) ----
  // A hold-pill in the thumb zone that drives the DESKTOP's orgasm switch
  // over the sync WS (precedent: switch-variant). Hidden until the desktop
  // reports an orgasm script is configured; reflects desktop-side state via
  // `orgasm-state` so keyboard X and this button never diverge. In hold
  // mode a dropped touch / hidden page / dead socket MUST release — the
  // desktop also releases on phone disconnect (safety, both ends).
  const orgasmBtn = document.createElement('button');
  orgasmBtn.type = 'button';
  orgasmBtn.className = 'player__orgasm-btn';
  orgasmBtn.hidden = true;
  orgasmBtn.textContent = t('webRemote.player.orgasmHold');
  // The Edge button (next major) sits next to it, in one row.
  const holdRow = document.createElement('div');
  holdRow.className = 'player__hold-row';
  holdRow.appendChild(orgasmBtn);
  wrap.appendChild(holdRow);
  let orgasmMode = 'hold';
  let orgasmActive = false;
  let orgasmHeld = false;
  // The desktop's Handy is still switching to the finisher (orgasm-state
  // `starting`): "Starting…", not "Release to return" (2026-11-24).
  let orgasmStarting = false;
  const orgasmSend = (active) => {
    if (activeSyncClient?.sendOrgasmHold) activeSyncClient.sendOrgasmHold(active);
  };
  const orgasmVisual = () => {
    orgasmBtn.classList.toggle('player__orgasm-btn--active', orgasmActive);
    orgasmBtn.textContent = orgasmActive && orgasmStarting
      ? t('webRemote.player.orgasmStarting')
      : orgasmActive
      ? (orgasmMode === 'toggle' ? t('webRemote.player.orgasmStop') : t('webRemote.player.orgasmRiding'))
      : (orgasmMode === 'toggle' ? t('webRemote.player.orgasmTap') : t('webRemote.player.orgasmHold'));
  };
  const orgasmRelease = () => {
    if (orgasmMode !== 'hold' || !orgasmHeld) return;
    orgasmHeld = false;
    orgasmSend(false);
  };
  orgasmBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (orgasmMode === 'toggle') return; // toggle acts on click
    // Keep the touch: a thumb sliding off the button no longer lets go
    // (pointerleave fired on the slide, and three presses landed in 1.3 s
    // on Dave's phone, 2026-11-24). Lifting the finger still does.
    try { orgasmBtn.setPointerCapture?.(e.pointerId); } catch { /* not capturable */ }
    orgasmHeld = true;
    orgasmSend(true);
    try { navigator.vibrate?.(30); } catch { /* unsupported */ }
  });
  orgasmBtn.addEventListener('pointerup', orgasmRelease);
  orgasmBtn.addEventListener('pointercancel', orgasmRelease);
  orgasmBtn.addEventListener('pointerleave', orgasmRelease);
  orgasmBtn.addEventListener('lostpointercapture', orgasmRelease);
  orgasmBtn.addEventListener('click', () => {
    if (orgasmMode !== 'toggle') return;
    orgasmSend(true); // desktop's toggle handler flips start/stop itself
    try { navigator.vibrate?.(30); } catch { /* unsupported */ }
  });
  // Page hidden / navigating away = release (hold mode safety).
  const onHidden = () => { if (document.visibilityState === 'hidden') orgasmRelease(); };
  document.addEventListener('visibilitychange', onHidden);
  window.addEventListener('pagehide', orgasmRelease);

  // ---- Edge Hold remote button (next major, Dave 2026-11-17) ----
  // The Orgasm button's twin for the desktop's Z: the same press-and-hold
  // contract (pointer down = start; up, cancel, leave, a hidden page = let
  // go; toggle mode acts on a tap), shown when the Orgasm button is, and
  // kept truthful by the desktop's `edge-state`. The desktop lets go of a
  // held Edge when the phone disconnects, as it does for the Orgasm hold.
  const edgeBtn = document.createElement('button');
  edgeBtn.type = 'button';
  edgeBtn.className = 'player__edge-btn';
  edgeBtn.hidden = true;
  edgeBtn.textContent = t('webRemote.player.edgeHold');
  holdRow.appendChild(edgeBtn);
  // ---- Stop (DESIGN.md §1.6 S1, §2.15) ----
  // The desktop's Stop all: every source paused, every device stopped,
  // whatever drives them. In the thumb zone with X and Z (Hoober), shown
  // while the desktop reports a device. This page's video pauses at once.
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'player__stop-btn';
  stopBtn.hidden = true;
  stopBtn.textContent = t('webRemote.player.stopAll');
  stopBtn.setAttribute('aria-label', t('webRemote.player.stopAllAria'));
  stopBtn.addEventListener('click', () => {
    try { videoEl.pause(); } catch { /* best-effort */ }
    activeSyncClient?.sendStopAll?.();
    try { navigator.vibrate?.(60); } catch { /* unsupported */ }
  });
  holdRow.appendChild(stopBtn);
  let edgeMode = 'hold';
  let edgeActive = false;
  let edgeHeld = false;
  const edgeSend = (active) => {
    if (activeSyncClient?.sendEdgeHold) activeSyncClient.sendEdgeHold(active);
  };
  const edgeVisual = () => {
    edgeBtn.classList.toggle('player__edge-btn--active', edgeActive);
    edgeBtn.textContent = edgeActive
      ? (edgeMode === 'toggle' ? t('webRemote.player.edgeResume') : t('webRemote.player.edgeRelease'))
      : (edgeMode === 'toggle' ? t('webRemote.player.edgeTap') : t('webRemote.player.edgeHold'));
  };
  const edgeRelease = () => {
    if (edgeMode !== 'hold' || !edgeHeld) return;
    edgeHeld = false;
    edgeSend(false);
  };
  edgeBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (edgeMode === 'toggle') return; // toggle acts on click
    // Keep the touch, as the Orgasm button does (2026-11-24).
    try { edgeBtn.setPointerCapture?.(e.pointerId); } catch { /* not capturable */ }
    edgeHeld = true;
    edgeSend(true);
    try { navigator.vibrate?.(30); } catch { /* unsupported */ }
  });
  edgeBtn.addEventListener('pointerup', edgeRelease);
  edgeBtn.addEventListener('pointercancel', edgeRelease);
  edgeBtn.addEventListener('pointerleave', edgeRelease);
  edgeBtn.addEventListener('lostpointercapture', edgeRelease);
  edgeBtn.addEventListener('click', () => {
    if (edgeMode !== 'toggle') return;
    edgeSend(true); // the desktop's toggle handler flips start / stop itself
    try { navigator.vibrate?.(30); } catch { /* unsupported */ }
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') edgeRelease(); });
  window.addEventListener('pagehide', edgeRelease);

  // ---- Queue auto-advance + Up Next (F1) ----
  // Sync the queue's index to this render: navigating to a video outside
  // the queue cancels it (manual navigation wins).
  if (phoneQueue) {
    const qIdx = phoneQueue.ids.indexOf(video.id);
    if (qIdx >= 0) phoneQueue.index = qIdx;
    else phoneQueue = null;
  }
  if (phoneQueue && phoneQueue.index < phoneQueue.ids.length - 1) {
    const nextId = phoneQueue.ids[phoneQueue.index + 1];
    const nextVideo = videos.find(v => v.id === nextId);
    const upNext = document.createElement('div');
    upNext.className = 'up-next-phone';
    upNext.hidden = true;
    const upTitle = document.createElement('div');
    upTitle.className = 'up-next-phone__title';
    const upName = document.createElement('div');
    upName.className = 'up-next-phone__name';
    upName.textContent = nextVideo ? nextVideo.name : '';
    const upActions = document.createElement('div');
    upActions.className = 'up-next-phone__actions';
    const playNowBtn = document.createElement('button');
    playNowBtn.className = 'up-next-phone__btn up-next-phone__btn--primary';
    playNowBtn.textContent = t('webRemote.player.upNextPlayNow');
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'up-next-phone__btn';
    cancelBtn.textContent = t('webRemote.player.upNextCancel');
    upActions.append(playNowBtn, cancelBtn);
    upNext.append(upTitle, upName, upActions);
    videoWrap.appendChild(upNext);

    let countdownTimer = null;
    const advance = () => {
      clearInterval(countdownTimer);
      location.hash = `play/${nextId}`;
    };
    playNowBtn.addEventListener('click', advance);
    cancelBtn.addEventListener('click', () => {
      clearInterval(countdownTimer);
      upNext.hidden = true;
      phoneQueue = null; // cancelled — stop the queue entirely
    });
    videoEl.addEventListener('ended', () => {
      if (!phoneQueue) return;
      let remaining = 8;
      upTitle.textContent = t('webRemote.player.upNextIn', { seconds: remaining });
      upNext.hidden = false;
      clearInterval(countdownTimer);
      countdownTimer = setInterval(() => {
        remaining--;
        if (remaining <= 0) { advance(); return; }
        upTitle.textContent = t('webRemote.player.upNextIn', { seconds: remaining });
      }, 1000);
    });
  }

  // Track whether we paused the video for a desktop-side re-upload, so
  // we know whether to auto-resume when `script-ready` arrives. Without
  // this, a script-ready that arrives when the user manually paused
  // would unpause behind their back.
  let pausedForReupload = false;

  // Open the device-sync WebSocket when the phone has a funscript to sync to.
  // No-op for videos without scripts — the pill explains why. A video whose
  // only scripts are hand-added variations has scripts too (FN-04).
  if (hasScripts(video)) {
    activeSyncClient = new RemoteSyncClient({
      video: videoEl,
      videoId: video.id,
      onServerMessage: (msg) => {
        // `variant-changed` arrives whenever the desktop's active
        // variant changes — either because the phone tapped a row
        // (request → switch → confirm) or because the desktop user
        // toggled a variant locally (broadcast). Dispatch to the
        // wrap's apply function before delegating to the sync pill.
        if (msg && msg.type === 'variant-changed' && wrap._applyActiveVariant) {
          wrap._applyActiveVariant(msg.label);
          return;
        }
        // Orgasm Switch state from the desktop (F2): configured flag
        // shows/hides the button; active + mode keep it truthful when
        // the desktop's keyboard X is used instead of the phone.
        if (msg && msg.type === 'orgasm-state') {
          orgasmActive = !!msg.active;
          orgasmStarting = msg.starting === true;
          if (msg.mode === 'hold' || msg.mode === 'toggle') orgasmMode = msg.mode;
          if (typeof msg.configured === 'boolean') orgasmBtn.hidden = !msg.configured;
          // The Edge button shows with the Orgasm button (next major).
          edgeBtn.hidden = orgasmBtn.hidden;
          orgasmVisual();
          return;
        }
        // Edge Hold state from the desktop (next major): active + mode keep
        // the Edge button truthful when the desktop's Z is used instead.
        // Stop all from the desktop (DESIGN.md §2.15): this page's video
        // pauses, so nothing here drives the devices again.
        if (msg && msg.type === 'stop-all') {
          try { videoEl.pause(); } catch { /* best-effort */ }
          return;
        }
        // The Stop button shows while the desktop reports a device.
        if (msg && msg.type === 'device-status') {
          const list = Array.isArray(msg.devices) ? msg.devices : null;
          stopBtn.hidden = !(list ? list.length > 0
            : ['handy', 'buttplug', 'tcode', 'autoblow'].some((k) => msg[k] === 'connected'));
        }
        if (msg && msg.type === 'edge-state') {
          edgeActive = !!msg.active;
          if (msg.mode === 'hold' || msg.mode === 'toggle') edgeMode = msg.mode;
          edgeVisual();
          return;
        }
        // `script-loading` / `script-ready` bracket the desktop's
        // Handy re-upload during a variant switch. Mirror the desktop
        // overlay: pause the video + show our own overlay so the phone
        // doesn't keep playing audio/video while the Handy is silent.
        if (msg && msg.type === 'script-loading') {
          if (!videoEl.paused) {
            pausedForReupload = true;
            videoEl.pause();
          }
          loadingOverlay.hidden = false;
          renderSyncPill(pill, msg);
          return;
        }
        // `script-missing` ends the bracket too: the desktop could not read
        // the script (C-06's failed read sends script-loading, then this).
        // Only `script-ready` used to hide the overlay, so "Switching
        // script…" stayed over a paused video under the "couldn't find a
        // matching script" pill (block C verifier 2; also in v0.9.2). The
        // video plays on without device sync, as for an unscripted one.
        if (msg && (msg.type === 'script-ready' || msg.type === 'script-missing')) {
          loadingOverlay.hidden = true;
          if (pausedForReupload) {
            pausedForReupload = false;
            videoEl.play().catch(() => {});
          }
          renderSyncPill(pill, msg);
          return;
        }
        renderSyncPill(pill, msg);
      },
      onKicked: (reason) => {
        pill.dataset.state = 'kicked';
        pill.textContent = reason || 'Another device took over';
      },
    });
    activeSyncClient.start();
  } else {
    pill.dataset.state = 'noscript';
    pill.textContent = t('webRemote.player.noScript');
  }

  // Speed stats row under the heatmap (avg + max in units/s, colour-coded by
  // the card badge's thresholds). It describes the script the heatmap SHOWS:
  // it starts on the library's numbers for the video's script, and each
  // heatmap load (the main script, a variant picked here or on the desktop,
  // E-09's pinned one) sets it from that script's own actions (E2-02). It
  // used to be drawn once from the main script, so a pinned "soft" variant
  // sat under "Avg 300". Built here, appended below the title.
  const speedRow = document.createElement('div');
  speedRow.className = 'player__speed';
  speedRow.hidden = true;
  const setSpeedStats = (stats) => {
    const avgSpeed = Number(stats?.avgSpeed) || 0;
    const maxSpeed = Number(stats?.maxSpeed) || 0;
    speedRow.innerHTML = '';
    speedRow.hidden = !(hasScripts(video) && stats && stats.avgSpeed != null && (avgSpeed > 0 || maxSpeed > 0));
    if (speedRow.hidden) return;
    const speedBadge = createSpeedBadge({ avgSpeed, maxSpeed }, { withText: false });
    if (speedBadge) {
      speedBadge.classList.add('player__speed-badge');
      speedRow.appendChild(speedBadge);
    }
    const avg = document.createElement('span');
    avg.className = 'player__speed-stat';
    // Coerced to Number above so a poisoned registry entry (string with
    // HTML) can't become an XSS sink here. Real speeds are always numeric.
    avg.innerHTML = `${escapeHtml(t('webRemote.player.avg'))} <strong>${avgSpeed}</strong> <span class="player__speed-unit">${escapeHtml(t('webRemote.player.speedUnit'))}</span>`;
    speedRow.appendChild(avg);
    const max = document.createElement('span');
    max.className = 'player__speed-stat';
    max.innerHTML = `${escapeHtml(t('webRemote.player.max'))} <strong>${maxSpeed}</strong> <span class="player__speed-unit">${escapeHtml(t('webRemote.player.speedUnit'))}</span>`;
    speedRow.appendChild(max);
  };
  setSpeedStats({ avgSpeed: video.avgSpeed, maxSpeed: video.maxSpeed });

  let heatmapCanvas = null;
  let variantChipLabel = null;
  let variantChip = null;
  if (startScriptUrl(video)) {
    const hm = document.createElement('div');
    hm.className = 'player__heatmap-wrapper';

    // Header: label on the left, optional variant chip on the right.
    // The chip only renders when there are multiple variants — single-
    // variant videos look exactly as they did before (Nielsen #8).
    // Putting the chip beside the heatmap follows Norman's mapping
    // principle: the control sits next to the visual it changes.
    const header = document.createElement('div');
    header.className = 'player__heatmap-header';
    const label = document.createElement('div');
    label.className = 'player__heatmap-label';
    label.textContent = t('webRemote.player.intensity');
    header.appendChild(label);

    const variants = Array.isArray(video.variants) ? video.variants : [];
    if (variants.length > 1) {
      variantChip = document.createElement('button');
      variantChip.className = 'player__variant-chip';
      variantChip.type = 'button';
      variantChip.setAttribute('aria-expanded', 'false');
      variantChip.setAttribute('aria-haspopup', 'listbox');
      variantChipLabel = document.createElement('span');
      variantChipLabel.className = 'player__variant-chip-label';
      // The name the desktop shows (`text`, FN-03): an unlabelled script by
      // its file, never the scan's English "Default".
      variantChipLabel.textContent = variantText(variants[0]);
      // Lucide chevron-down icon to match the rest of the web-remote
      // (Shneiderman #1 — same iconography across the surface). The
      // expanded state rotates the icon 180° via CSS rather than
      // swapping a separate up-pointing icon.
      const chev = svgIcon('chevronDown', 14);
      chev.classList.add('player__variant-chip-chev');
      variantChip.appendChild(variantChipLabel);
      variantChip.appendChild(chev);
      header.appendChild(variantChip);
    }
    hm.appendChild(header);

    heatmapCanvas = document.createElement('canvas');
    heatmapCanvas.className = 'player__heatmap';
    hm.appendChild(heatmapCanvas);

    // Expandable list of variants, rendered inside the heatmap wrapper
    // so it visually belongs to the variant chip above it. Hidden until
    // the chip is tapped — Nielsen #8 (no clutter when not in use).
    if (variants.length > 1) {
      // Mirror the filter sheet's `role="radiogroup"` pattern so "pick
      // one of N" looks and behaves the same wherever it appears in the
      // remote (Shneiderman #1 — same actions for same situations).
      // Filter sheet uses <label> + <input type="radio">; doing so here
      // gets us touch-bulletproof tap targets for free (radios are the
      // most reliable form control on every mobile browser) plus
      // native keyboard handling (Enter, Space, arrow keys).
      const list = document.createElement('div');
      list.className = 'player__variant-list';
      list.setAttribute('role', 'radiogroup');
      list.setAttribute('aria-label', t('webRemote.player.variantListAria')); // was English only (FT-063)
      list.hidden = true;
      let activeLabel = variants[0].label;
      let previewsRendered = false;
      // Timeout that clears the `--pending` state if the desktop never
      // confirms a switch (typical fail mode: observer disconnected
      // mid-switch, or the desktop's variant-switch path errored). 5 s
      // is generous — Handy upload is the slowest leg and rarely takes
      // more than 2-3 s. Without this recovery the pending row stays
      // ghosted forever after a single failed tap.
      let pendingTimer = null;
      let pendingRow = null;
      const clearPending = () => {
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }
        if (pendingRow) {
          pendingRow.classList.remove('player__variant-row--pending');
          pendingRow = null;
        }
      };

      // Build one row per variant. Each row is a <label> wrapping a
      // hidden <input type="radio"> and the visible content. Tapping
      // anywhere on the label toggles the input — native browser
      // behaviour, no JS needed for the tap itself. Mini heatmaps are
      // rendered LAZILY (on first expand) so we don't fetch + bin
      // every variant's funscript on initial player render.
      const radioGroupName = `variant-${video.id}`;
      const rows = variants.map((v) => {
        const row = document.createElement('label');
        row.className = 'player__variant-row';
        row.dataset.label = v.label;

        const input = document.createElement('input');
        input.type = 'radio';
        input.name = radioGroupName;
        input.value = v.label;
        input.className = 'player__variant-row-input';
        input.checked = (v.label === activeLabel);

        const labelEl = document.createElement('span');
        labelEl.className = 'player__variant-row-label';
        const nameEl = document.createElement('span');
        nameEl.className = 'player__variant-row-name';
        nameEl.textContent = variantText(v);
        labelEl.appendChild(nameEl);
        // The script the video opens on (FN-03), named like the rest.
        if (v.main) {
          const mainEl = document.createElement('span');
          mainEl.className = 'player__variant-row-main';
          mainEl.textContent = t('variants.mainTag');
          labelEl.appendChild(mainEl);
        }
        const preview = document.createElement('canvas');
        preview.className = 'player__variant-row-preview';

        row.appendChild(input);
        row.appendChild(labelEl);
        row.appendChild(preview);

        // Listen on `change` (fires when the user selects via tap, click,
        // or keyboard), not `click` — radios fire change reliably on
        // every browser/input type. The tap-to-switch contract:
        //   1. User taps row → native radio toggles → change fires.
        //   2. We mark `--pending` and send `switch-variant` to desktop.
        //   3. Desktop applies the switch and broadcasts `variant-changed`.
        //   4. Reply triggers `applyActiveVariant` which calls `clearPending`
        //      and updates the active state for real.
        // If the desktop never confirms, the 5 s pending timer resets the
        // input back to the previously-active variant so the user isn't
        // stranded on a fake-selected row.
        input.addEventListener('change', () => {
          if (!input.checked) return;
          if (v.label === activeLabel) return; // unchanged
          clearPending();
          pendingRow = row;
          row.classList.add('player__variant-row--pending');
          pendingTimer = setTimeout(() => {
            clearPending();
            // Reset the radio to the truly-active variant so the UI
            // doesn't lie about state once the timeout fires.
            const activeRow = rows.find(r => r.label === activeLabel);
            if (activeRow) activeRow.input.checked = true;
          }, 5000);
          activeSyncClient?.switchVariant?.(v.label);
        });

        return { row, input, label: v.label, preview, scriptUrl: v.scriptUrl };
      });
      for (const r of rows) list.appendChild(r.row);
      hm.appendChild(list);

      const collapseList = () => {
        list.hidden = true;
        variantChip.setAttribute('aria-expanded', 'false');
        variantChip.classList.remove('player__variant-chip--open');
      };
      // Fetch + cache bins for one row, then paint. Cached so a later
       // re-paint (when the active variant changes and `currentColor` flips
       // from accent to muted) doesn't refetch the whole script.
      const loadAndCacheBins = async (r) => {
        if (r.bins) {
          requestAnimationFrame(() => renderBins(r.preview, r.bins));
          return;
        }
        try {
          const resp = await fetch(r.scriptUrl);
          if (!resp.ok) return;
          const fs = await resp.json();
          const actions = fs?.actions;
          if (!actions || actions.length < 2) return;
          r.bins = computeBins(actions);
          requestAnimationFrame(() => renderBins(r.preview, r.bins));
        } catch { /* progressive enhancement — silent fail */ }
      };

      const expandList = () => {
        list.hidden = false;
        variantChip.setAttribute('aria-expanded', 'true');
        variantChip.classList.add('player__variant-chip--open');
        if (!previewsRendered) {
          previewsRendered = true;
          for (const r of rows) loadAndCacheBins(r);
        }
      };

      variantChip.addEventListener('click', () => {
        if (list.hidden) expandList();
        else collapseList();
      });

      // Apply a new active label arriving from the desktop. Updates the
      // chip text, the row aria-selected states, clears any pending row,
      // and re-renders the main heatmap with the new variant's actions.
      const applyActiveVariant = (label) => {
        if (!label) return;
        const match = variants.find((v) => v.label === label);
        if (!match) return;
        // Confirmation arrived — cancel the pending-recovery timer
        // before iterating rows so we don't double-clear classes.
        clearPending();
        activeLabel = label;
        if (variantChipLabel) variantChipLabel.textContent = variantText(match);
        for (const r of rows) {
          const isActive = r.label === label;
          r.input.checked = isActive;
          r.row.classList.remove('player__variant-row--pending');
        }
        // Repaint each cached preview so the canvas picks up the row's
        // new `currentColor` (accent for the active row, muted for the
        // rest). renderBins re-reads getComputedStyle each call. Wait one
        // frame so the `:has(input:checked)` style flip lands first.
        if (previewsRendered) {
          requestAnimationFrame(() => {
            for (const r of rows) {
              if (r.bins) renderBins(r.preview, r.bins);
            }
          });
        }
        // The stats follow the script shown; one this phone cannot read shows
        // none rather than the last script's (E2-02).
        if (heatmapCanvas) {
          loadHeatmap(heatmapCanvas, match.scriptUrl || video.scriptUrl,
            (actions) => setSpeedStats(actions ? computeSpeedStats(actions) : null));
        }
        collapseList();
      };
      // Stash on the wrap element so `renderSyncPill` can find it via
      // a closure-free path when `variant-changed` arrives.
      wrap._applyActiveVariant = applyActiveVariant;

      // Initial state — mark the default row as active.
      applyActiveVariant(variants[0].label);
    }

    wrap.appendChild(hm);

    // Fetch + render the main heatmap async — don't block player render.
    // A failed read keeps the library's numbers for this script.
    loadHeatmap(heatmapCanvas, startScriptUrl(video),
      (actions) => { if (actions) setSpeedStats(computeSpeedStats(actions)); });
  }

  const titleRow = document.createElement('div');
  titleRow.className = 'player__title';
  titleRow.textContent = video.name;
  wrap.appendChild(titleRow);

  const meta = document.createElement('div');
  meta.className = 'player__meta';
  if (video.sourceName) {
    const src = document.createElement('span');
    src.textContent = video.sourceName;
    meta.appendChild(src);
  }
  if (video.duration) {
    const dur = document.createElement('span');
    dur.textContent = formatDuration(video.duration);
    meta.appendChild(dur);
  }
  wrap.appendChild(meta);

  // Speed stats row (built above with the heatmap, E2-02). Hidden until a
  // script with movement is known: not yet probed, or no script.
  wrap.appendChild(speedRow);

  mainEl.innerHTML = '';
  mainEl.appendChild(wrap);
}

/* ============================================================
   Custom player controls (V4, 2026-08-04 — SCOPE-web-remote-2.md).
   Replaces the stock <video controls> chrome with the app's own
   overlay: center play, seek bar with chapter markers (F3), time
   chips, mute, fullscreen (pseudo-fullscreen on iOS — real
   fullscreen swaps in Apple's chrome and kills custom controls),
   A-B loop + gap skip (F6). Auto-hides while playing; tap reveals.
   ============================================================ */

const GAP_SKIP_THRESHOLD_MS = 10000; // phone-local default (F6)

// The Flat view's on / off is remembered on this phone (a per-viewer
// convenience): on, the next VR video opens flat too.
const FLAT_VIEW_KEY = 'funsync.remote.flatView';
function flatViewRemembered() {
  try { return localStorage.getItem(FLAT_VIEW_KEY) === '1'; } catch { return false; }
}
function rememberFlatView(on) {
  try { localStorage.setItem(FLAT_VIEW_KEY, on ? '1' : '0'); } catch { /* private mode */ }
}

/**
 * The Flat view button for a VR video (#426), or null for any other video.
 * Off by default; a press shows the video as one flat picture (drag to look
 * around, pinch to zoom) and a second press shows it as it is. If this phone
 * cannot draw it (no WebGL2) the button is disabled and says so.
 */
function buildFlatViewButton(videoWrap, videoEl, video) {
  const format = flatViewFormat(video);
  if (!format) return null;
  const btn = document.createElement('button');
  btn.className = 'pcx__btn pcx__btn--flat';
  btn.setAttribute('aria-label', t('webRemote.player.flatView'));
  btn.title = t('webRemote.player.flatViewHint');
  btn.setAttribute('aria-pressed', 'false');
  btn.appendChild(svgIcon('view', 20));
  const flat = new PhoneFlatView({ videoWrap, videoEl, format });
  const setOn = async (on) => {
    if (on) {
      const ok = await flat.enable();
      if (!ok) {
        // This phone cannot draw it (no WebGL2): the button says so and does nothing.
        btn.disabled = true;
        btn.title = t('webRemote.player.flatViewUnavailable');
        btn.setAttribute('aria-label', btn.title);
        btn.setAttribute('aria-pressed', 'false');
        return;
      }
    } else {
      flat.disable();
    }
    btn.setAttribute('aria-pressed', String(flat.on));
  };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = !flat.on;
    rememberFlatView(next);
    setOn(next);
  });
  if (flatViewRemembered()) setOn(true);
  return btn;
}

/**
 * The subtitles inside a video file (#268 thirstyduck500, 2026-11-23), for a
 * video with no subtitle file beside it: every text track is added (the
 * browser fetches one only when it is switched on); the one the file marks
 * default or forced starts on. Picture tracks (PGS / VobSub) cannot be
 * shown and are left out. Nothing is added once the video has gone.
 */
export async function addEmbeddedSubtitleTracks(videoEl, video) {
  const base = `/api/media/subtitle/${encodeURIComponent(video.id)}`;
  let tracks;
  try {
    const res = await fetch(`${base}/tracks`, { cache: 'no-cache' });
    if (!res.ok) return;
    tracks = (await res.json())?.tracks;
  } catch {
    return;
  }
  if (!videoEl.isConnected || !Array.isArray(tracks)) return;
  const choice = pickEmbeddedTrack(tracks);
  const locale = getCurrentLocale() || 'en';
  tracks.forEach((tr, i) => {
    if (!tr?.text) return;
    const el = document.createElement('track');
    el.kind = 'subtitles';
    el.label = subtitleTrackLabel(tr, i + 1, t, locale);
    el.src = `${base}/track/${tr.index}`;
    // The `default` attribute, not a mode set now: Chromium's own track
    // selection, which runs just after the tracks are added, switched EVERY
    // track on once one showed (seen live on the phone page, 2026-11-23).
    el.default = !!(choice?.show && choice.track === tr);
    videoEl.appendChild(el);
  });
}

/**
 * The CC button (#268, 2026-11-23). There once the video has a subtitle
 * track: a file beside it, or the ones inside it (they arrive a moment after
 * the video opens). Each press steps Off, then each track in turn, then Off.
 * Before it, a subtitle file beside the video was always on, with no way
 * to turn it off on the phone's own controls.
 */
export function buildSubtitleButton(videoEl) {
  const btn = document.createElement('button');
  btn.className = 'pcx__btn pcx__btn--cc';
  btn.appendChild(svgIcon('captions', 20));
  const list = () => [...(videoEl.textTracks || [])];
  const paint = () => {
    const tracks = list();
    btn.hidden = tracks.length === 0;
    const on = tracks.find((tr) => tr.mode === 'showing');
    btn.setAttribute('aria-pressed', String(!!on));
    const label = t('webRemote.player.subtitlesNow', {
      label: on ? (on.label || t('webRemote.player.subtitles')) : t('player.subtitles.off'),
    });
    btn.setAttribute('aria-label', label);
    btn.title = label;
  };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const tracks = list();
    const at = tracks.findIndex((tr) => tr.mode === 'showing');
    for (const tr of tracks) tr.mode = 'disabled';
    if (at + 1 < tracks.length) tracks[at + 1].mode = 'showing';
    paint();
  });
  videoEl.textTracks?.addEventListener?.('addtrack', paint);
  videoEl.textTracks?.addEventListener?.('change', paint);
  paint();
  return btn;
}

function buildPlayerControls(videoWrap, videoEl, video, opts = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'pcx';

  // --- center play/pause ---
  const centerBtn = document.createElement('button');
  centerBtn.className = 'pcx__center';
  centerBtn.setAttribute('aria-label', t('webRemote.player.playPause'));
  centerBtn.appendChild(svgIcon('play', 34));
  overlay.appendChild(centerBtn);

  // --- bottom bar ---
  const bar = document.createElement('div');
  bar.className = 'pcx__bar';

  const playBtn = document.createElement('button');
  playBtn.className = 'pcx__btn pcx__play';
  playBtn.setAttribute('aria-label', t('webRemote.player.playPause'));
  playBtn.appendChild(svgIcon('play', 20));

  const timeNow = document.createElement('span');
  timeNow.className = 'pcx__time';
  timeNow.textContent = '0:00';

  const seek = document.createElement('div');
  seek.className = 'pcx__seek';
  seek.setAttribute('role', 'slider');
  seek.setAttribute('aria-label', t('webRemote.player.seek'));
  const seekTrack = document.createElement('div');
  seekTrack.className = 'pcx__seek-track';
  const seekBuffered = document.createElement('div');
  seekBuffered.className = 'pcx__seek-buffered';
  const seekPlayed = document.createElement('div');
  seekPlayed.className = 'pcx__seek-played';
  const seekThumb = document.createElement('div');
  seekThumb.className = 'pcx__seek-thumb';
  const chapterLayer = document.createElement('div');
  chapterLayer.className = 'pcx__chapters';
  seekTrack.append(seekBuffered, seekPlayed, chapterLayer, seekThumb);
  seek.appendChild(seekTrack);

  const timeTotal = document.createElement('span');
  timeTotal.className = 'pcx__time';
  timeTotal.textContent = video.duration ? formatDuration(video.duration) : '0:00';

  const muteBtn = document.createElement('button');
  muteBtn.className = 'pcx__btn';
  muteBtn.setAttribute('aria-label', t('webRemote.player.mute'));
  muteBtn.appendChild(svgIcon('volume', 20));

  const fsBtn = document.createElement('button');
  fsBtn.className = 'pcx__btn';
  fsBtn.setAttribute('aria-label', t('webRemote.player.fullscreen'));
  fsBtn.appendChild(svgIcon('maximize', 20));

  // TWO ROWS (2026-08-04, Dave: "the seekbar just looks too short"). One row
  // could not work: play + both time labels + mute + fullscreen are 212px of
  // non-shrinkable children (min-width is the 44px tap target), plus 40px of
  // gaps and 20px padding. On a 390px phone that left the seek bar ~118px.
  // Giving the seek its own full-width row is what every mobile player does,
  // and it takes the crowding off the button row so the last button
  // (fullscreen) can't get squeezed out.
  //
  // NOTE: no A-B loop on the phone (removed 2026-08-04, Dave — takes up too
  // much space at phone widths and loop is a desktop-niche control).
  const seekRow = document.createElement('div');
  seekRow.className = 'pcx__seekrow';
  seekRow.append(timeNow, seek, timeTotal);

  const btnRow = document.createElement('div');
  btnRow.className = 'pcx__btnrow';
  const spacer = document.createElement('div');
  spacer.className = 'pcx__spacer';
  // Flat view (#426): a VR video shown as one flat picture, as the desktop's
  // VR Format does, for watching VR without a headset. Only on a VR video.
  const flatBtn = buildFlatViewButton(videoWrap, videoEl, video);
  // Subtitles (#268): hidden until the video has a track.
  const ccBtn = buildSubtitleButton(videoEl);
  // An audio file's visualiser style (audio-tile.js): hidden where only the spiral can move.
  const vizBtn = opts.audioCtl?.tile ? buildAudioVizButton(opts.audioCtl) : null;
  btnRow.append(playBtn, muteBtn, spacer, ...(flatBtn ? [flatBtn] : []), ...(vizBtn ? [vizBtn] : []), ccBtn, fsBtn);

  bar.append(seekRow, btnRow);
  overlay.appendChild(bar);

  // --- gap-skip chip (F6): appears inside a script gap ≥ threshold ---
  const gapChip = document.createElement('button');
  gapChip.className = 'pcx__gap-chip';
  gapChip.hidden = true;
  gapChip.textContent = t('webRemote.player.skipGap');
  overlay.appendChild(gapChip);

  videoWrap.appendChild(overlay);

  // Pinch to zoom a normal video (TedBaxter #475, 2026-12-02); Ctrl + scroll
  // or a touchpad pinch in a computer's browser. A VR video's Flat view has
  // its own pinch: while it is on this does nothing and goes back to 1x.
  new PinchZoom({ videoWrap, videoEl, suspended: () => videoWrap.classList.contains('player__video-wrap--flat') });

  // ---------- state ----------
  let hideTimer = null;
  let actions = null;      // funscript actions (for gaps), set async below
  let chapters = [];
  let gapTarget = null;    // ms to seek to when the chip is tapped
  const dur = () => (isFinite(videoEl.duration) && videoEl.duration > 0)
    ? videoEl.duration : (video.duration || 0);

  const setPlayIcons = () => {
    const name = videoEl.paused ? 'play' : 'pause';
    playBtn.replaceChildren(svgIcon(name, 20));
    centerBtn.replaceChildren(svgIcon(name, 34));
    centerBtn.classList.toggle('pcx__center--paused', videoEl.paused);
  };

  const show = () => {
    overlay.classList.add('pcx--visible');
    clearTimeout(hideTimer);
    if (!videoEl.paused) {
      hideTimer = setTimeout(() => overlay.classList.remove('pcx--visible'), 2600);
    }
  };
  show();

  const togglePlay = () => {
    if (videoEl.paused) videoEl.play().catch(() => {});
    else videoEl.pause();
  };

  // Skip-feedback flashes for double-tap seeking (YouTube convention).
  const skipFlash = (side) => {
    const el = document.createElement('div');
    el.className = `pcx__skip-flash pcx__skip-flash--${side}`;
    el.textContent = side === 'left' ? '« 10s' : '10s »';
    overlay.appendChild(el);
    setTimeout(() => el.remove(), 500);
  };

  // Tap gestures on the WHOLE wrap — not just the video element, so they
  // work in fullscreen where the video letterboxes and taps land on the
  // black bars (the original videoEl-only listener made fullscreen feel
  // dead). Single tap toggles the controls; double-tap on the left/right
  // third seeks ±10s; double-tap center toggles play. 260ms discrimination
  // timer (same idea as the desktop's click-vs-double-click handling).
  //
  // SKIP CHAIN (perceived-latency fix, Dave 2026-08-04): after a double-
  // tap skip, further taps on the same side within 800ms skip AGAIN
  // immediately — no discrimination wait per tap (YouTube's exact
  // behavior; without it every extra ±10 pays the 260ms tax). The UI
  // (seek bar + time chip) also updates OPTIMISTICALLY the moment the
  // seek is requested — the currentTime setter reflects the target right
  // away — so the interface responds instantly even while the stream
  // buffers at the new position (network seek time itself is physics).
  let tapTimer = null;
  let skipChainSide = null;
  let skipChainUntil = 0;

  // Accurate seeks, the same as `<video controls>` does natively.
  //
  // This used fastSeek() where available (2026-08-04, V4): it lands on the
  // nearest KEYFRAME rather than decoding forward to the exact frame, which
  // on paper skips the biggest part of network-seek latency. In practice, on
  // Dave's phone, seeking left audio and video out of step — and the stock
  // web player, which never had this, was fine on the same files. fastSeek
  // is explicitly approximate; the spec lets a browser trade precision for
  // speed, and there is no requirement that the audio and video tracks land
  // on the same approximation.
  //
  // Correctness over latency: an accurate seek that takes longer is a wait,
  // an approximate one that desyncs is a broken player. If seek latency
  // needs work, fix it where the time actually goes — the telemetry above
  // reports that now (Dave, 2026-08-21).
  const seekTo = (t, kind) => {
    // Labels the telemetry record, so "the scrub bar is slow" and "the ±10s
    // taps are slow" are separable in the log.
    seekKind = kind || 'seekTo';
    videoEl.currentTime = t;
  };
  const doSkip = (side) => {
    if (side === 'left') {
      seekTo(Math.max(0, videoEl.currentTime - 10), 'skip-back');
    } else {
      const d = dur();
      seekTo(d > 0 ? Math.min(d, videoEl.currentTime + 10) : videoEl.currentTime + 10, 'skip-fwd');
    }
    skipFlash(side);
    renderProgress(); // optimistic — don't wait for post-buffer timeupdate
    show();
    skipChainSide = side;
    skipChainUntil = performance.now() + 800;
  };

  videoWrap.addEventListener('pointerup', (e) => {
    // Controls handle their own events — never treat those as gestures.
    if (e.target !== videoEl && e.target !== videoWrap
        && !e.target.classList?.contains('pcx')) return;
    const rect = videoWrap.getBoundingClientRect();
    const x = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
    const side = x < 0.35 ? 'left' : (x > 0.65 ? 'right' : 'center');

    // Active skip chain + same side → immediate additional skip.
    if (skipChainSide && side === skipChainSide && performance.now() < skipChainUntil) {
      if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
      doSkip(side);
      return;
    }
    skipChainSide = null;

    if (tapTimer) {
      // Double tap.
      clearTimeout(tapTimer);
      tapTimer = null;
      if (side === 'center') togglePlay();
      else doSkip(side);
      return;
    }
    // Visibility toggles on the FIRST tap, immediately. It used to wait out
    // the 260ms discrimination timer, which made every interaction start
    // with a dead quarter-second — and an impatient second tap toward the
    // (not-yet-visible) play button landed in the left third and read as
    // double-tap = -10s skip instead of a pause. YouTube's split: controls
    // respond instantly, only the double-tap ACTION waits for the window.
    // Once controls are visible their buttons swallow taps (the guard at
    // the top of this handler), so the accidental-skip path is gone.
    if (overlay.classList.contains('pcx--visible')) {
      overlay.classList.remove('pcx--visible');
      clearTimeout(hideTimer);
    } else {
      show();
    }
    tapTimer = setTimeout(() => { tapTimer = null; }, 260);
  });
  centerBtn.addEventListener('click', togglePlay);
  playBtn.addEventListener('click', togglePlay);
  videoEl.addEventListener('play', () => { setPlayIcons(); show(); });
  videoEl.addEventListener('pause', () => {
    setPlayIcons();
    overlay.classList.add('pcx--visible');
    clearTimeout(hideTimer);
  });

  muteBtn.addEventListener('click', () => {
    videoEl.muted = !videoEl.muted;
    muteBtn.replaceChildren(svgIcon(videoEl.muted ? 'volumeOff' : 'volume', 20));
  });

  // --- fullscreen: real where supported, pseudo (fixed overlay) on iOS ---
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  fsBtn.addEventListener('click', () => {
    if (!isIOS && videoWrap.requestFullscreen) {
      if (document.fullscreenElement === videoWrap) document.exitFullscreen().catch(() => {});
      else videoWrap.requestFullscreen().catch(() => {});
    } else {
      // Pseudo-fullscreen: fixed-position wrapper; custom controls survive.
      const on = videoWrap.classList.toggle('player__video-wrap--fs');
      document.documentElement.classList.toggle('pfs-lock', on);
    }
  });

  // --- seek bar ---
  const pctFromEvent = (e) => {
    const rect = seekTrack.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  };
  // Scrub = UI-only until release. The old handlers assigned currentTime on
  // pointerdown AND every pointermove — an ACCURATE seek per move (36 in one
  // measured 600ms drag), each aborting the previous one's range requests.
  // On phone Wi-Fi with long-GOP VR files that read as multi-second freezes.
  // Now the thumb/readout track the finger optimistically and ONE seek
  // commits on release, through seekTo() — which is an accurate seek since
  // fastSeek was removed on 2026-08-21 (device sync follows the ACTUAL
  // landed time via `seeked`, so it stays correct either way).
  let scrubbing = false;
  let scrubTargetSec = null;
  seek.addEventListener('pointerdown', (e) => {
    scrubbing = true;
    // try/catch, not just `?.`: the optional call guards a MISSING method,
    // not a throwing one, and this throws NotFoundError if the pointer is
    // already gone by the time the handler runs. An exception here would
    // skip the two lines below, so the drag would track nothing and commit
    // nothing — the same silent-dead-seek shape as the seekKind bug.
    try { seek.setPointerCapture?.(e.pointerId); } catch { /* capture is a nicety */ }
    scrubTargetSec = pctFromEvent(e) * dur();
    renderProgress();
    show();
  });
  seek.addEventListener('pointermove', (e) => {
    if (!scrubbing) return;
    scrubTargetSec = pctFromEvent(e) * dur();
    renderProgress();
  });
  const endScrub = () => {
    if (!scrubbing) return;
    scrubbing = false;
    if (scrubTargetSec != null) seekTo(scrubTargetSec, 'scrub');
    scrubTargetSec = null;
  };
  seek.addEventListener('pointerup', endScrub);
  seek.addEventListener('pointercancel', endScrub);

  const renderProgress = () => {
    const d = dur();
    if (d <= 0) return;
    // Mid-scrub the finger is the truth, not the (still-playing) video —
    // otherwise every timeupdate yanks the thumb back to playback position.
    const shown = (scrubbing && scrubTargetSec != null) ? scrubTargetSec : videoEl.currentTime;
    const pct = (shown / d) * 100;
    seekPlayed.style.width = `${pct}%`;
    seekThumb.style.left = `${pct}%`;
    timeNow.textContent = formatDuration(shown);
    if (isFinite(videoEl.duration)) timeTotal.textContent = formatDuration(videoEl.duration);
    try {
      const b = videoEl.buffered;
      if (b && b.length > 0) {
        seekBuffered.style.width = `${(b.end(b.length - 1) / d) * 100}%`;
      }
    } catch { /* ignore */ }
  };

  // --- timeupdate: progress + gap detection ---
  videoEl.addEventListener('timeupdate', () => {
    renderProgress();
    if (actions && actions.length > 1) {
      const ms = videoEl.currentTime * 1000;
      gapTarget = null;
      // Binary-search-free scan is fine at 4Hz timeupdate on mobile.
      for (let i = 0; i < actions.length - 1; i++) {
        if (ms >= actions[i].at && ms < actions[i + 1].at) {
          if (actions[i + 1].at - actions[i].at >= GAP_SKIP_THRESHOLD_MS
              && ms < actions[i + 1].at - 1500) {
            gapTarget = actions[i + 1].at;
          }
          break;
        }
      }
      gapChip.hidden = gapTarget == null;
    }
  });
  gapChip.addEventListener('click', () => {
    if (gapTarget != null) videoEl.currentTime = gapTarget / 1000;
  });

  // --- chapters (F3): parse the same funscript the heatmap fetches ---
  if (startScriptUrl(video)) {
    fetch(startScriptUrl(video))
      .then((r) => (r.ok ? r.json() : null))
      .then((fs) => {
        if (!fs) return;
        if (Array.isArray(fs.actions)) {
          actions = fs.actions
            .filter((a) => a && Number.isFinite(a.at) && Number.isFinite(a.pos))
            .sort((a, b) => a.at - b.at);
        }
        const meta = fs.metadata || {};
        const list = Array.isArray(meta.chapters) ? meta.chapters : [];
        const d = (video.duration || 0) * 1000;
        if (d <= 0 || list.length === 0) return;
        chapters = list;
        for (const ch of list) {
          const startMs = parseChapterTime(ch.startTime ?? ch.start ?? ch.at);
          if (startMs == null || startMs <= 0 || startMs >= d) continue;
          const mark = document.createElement('div');
          mark.className = 'pcx__chapter-mark';
          mark.style.left = `${(startMs / d) * 100}%`;
          if (ch.name) mark.title = ch.name;
          chapterLayer.appendChild(mark);
        }
      })
      .catch(() => { /* chapters are decorative — never block playback */ });
  }

  setPlayIcons();
  renderProgress();
  return { overlay, show };
}

/**
 * Chapter start times appear as ms numbers or "HH:MM:SS[.mmm]" strings in
 * the wild (OFS exports the latter). Returns ms or null.
 */
function parseChapterTime(v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v !== 'string') return null;
  const m = v.match(/^(\d+):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  return ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 + (+(m[4] || 0));
}

/**
 * Update the device-status pill based on server messages. Visually summarises
 * whether the desktop is ready to drive devices and which are connected.
 */
function renderSyncPill(pill, msg) {
  if (!msg || !msg.type) return;
  switch (msg.type) {
    case 'script-loading':
      pill.dataset.state = 'preparing';
      pill.textContent = t('webRemote.player.preparing');
      break;
    case 'script-ready': {
      pill.dataset.state = 'ready';
      pill.textContent = t('webRemote.player.ready');
      break;
    }
    case 'script-missing':
      pill.dataset.state = 'nomatch';
      pill.textContent = t('webRemote.player.noScriptMatch');
      break;
    case 'device-status': {
      // Prefer the detailed device list when the desktop sends one;
      // fall back to the legacy booleans only for older desktop
      // versions that haven't shipped the per-device payload yet.
      const devices = Array.isArray(msg.devices) ? msg.devices : null;
      if (devices) {
        renderDevicePill(pill, devices);
      } else {
        const parts = [];
        for (const k of ['handy', 'buttplug', 'tcode', 'autoblow']) {
          if (msg[k] === 'connected') parts.push(k[0].toUpperCase() + k.slice(1));
        }
        if (parts.length > 0) {
          pill.dataset.state = 'connected';
          pill.textContent = t('webRemote.player.connected', { devices: parts.join(', ') });
        } else {
          pill.dataset.state = 'nodevice';
          pill.textContent = t('webRemote.player.noDevices');
        }
      }
      break;
    }
    default:
      break;
  }
}

/**
 * Render the device-status pill as a clickable summary with a dropdown
 * of actual device names. Pill collapsed: "Connected devices · 3"; tap
 * it to reveal the list inline. Zero-device state stays flat text
 * since there's nothing to expand to.
 */
function renderDevicePill(pill, devices) {
  pill.replaceChildren();

  if (!devices || devices.length === 0) {
    pill.dataset.state = 'nodevice';
    pill.textContent = t('webRemote.player.noDevices');
    pill.onclick = null;
    return;
  }

  pill.dataset.state = 'connected';
  pill.classList.add('player__sync-pill--expandable');

  const summary = document.createElement('div');
  summary.className = 'player__sync-pill-summary';
  summary.textContent = t('webRemote.player.connectedCount', { count: devices.length });
  const chev = document.createElement('span');
  chev.className = 'player__sync-pill-chev';
  chev.textContent = '▾';
  summary.appendChild(chev);
  pill.appendChild(summary);

  const list = document.createElement('ul');
  list.className = 'player__sync-pill-list';
  list.hidden = true;
  // One offset slider PER KIND (offsets are per-transport on the desktop,
  // so multiple Buttplug devices share one row's slider — F4).
  const kindsWithSlider = new Set();
  for (const d of devices) {
    const li = document.createElement('li');
    li.className = 'player__sync-pill-item';
    const name = document.createElement('span');
    name.className = 'player__sync-pill-item-name';
    name.textContent = d.label || '(unnamed)';
    li.appendChild(name);
    if (d.kind) {
      const tag = document.createElement('span');
      tag.className = 'player__sync-pill-item-kind';
      tag.textContent = d.kind;
      li.appendChild(tag);
    }
    list.appendChild(li);

    // Offset slider (F4): seeded from the desktop's live value; drags
    // debounce → `set-offset` over the sync WS; the desktop clamps,
    // applies through the Sync-tab paths, and re-broadcasts.
    if (d.kind && typeof d.offsetMs === 'number' && !kindsWithSlider.has(d.kind)) {
      kindsWithSlider.add(d.kind);
      const offRow = document.createElement('li');
      offRow.className = 'player__sync-pill-offset';
      const offLabel = document.createElement('span');
      offLabel.className = 'player__sync-pill-offset-label';
      const offValue = document.createElement('span');
      offValue.className = 'player__sync-pill-offset-value';
      const setLabel = (v) => {
        offLabel.textContent = t('webRemote.player.offset');
        offValue.textContent = `${v > 0 ? '+' : ''}${v} ms`;
      };
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '-1000';
      slider.max = '1000';
      slider.step = '10';
      slider.value = String(d.offsetMs);
      slider.className = 'player__sync-pill-offset-slider';
      slider.setAttribute('aria-label', `${d.kind} ${t('webRemote.player.offset')}`);
      setLabel(d.offsetMs);
      let debounce = null;
      slider.addEventListener('input', () => {
        const v = Math.round(Number(slider.value) || 0);
        setLabel(v);
        clearTimeout(debounce);
        debounce = setTimeout(() => {
          activeSyncClient?.sendSetOffset?.(d.kind, v);
        }, 150);
      });
      // Sliding must not collapse the pill (pill.onclick toggles).
      offRow.addEventListener('click', (e) => e.stopPropagation());
      const head = document.createElement('div');
      head.className = 'player__sync-pill-offset-head';
      head.append(offLabel, offValue);
      offRow.append(head, slider);
      list.appendChild(offRow);
    }
  }
  pill.appendChild(list);

  pill.onclick = () => {
    const expanded = !list.hidden;
    list.hidden = expanded;
    pill.classList.toggle('player__sync-pill--open', !expanded);
    chev.textContent = expanded ? '▾' : '▴';
  };
}

async function loadHeatmap(canvas, scriptUrl, onActions) {
  // The latest ask for this canvas wins. At the start of a session the main
  // script's load and the pinned variant's (E-09's variant-changed) race,
  // and the earlier one could land last: the main script's heatmap under a
  // chip naming the variant (verify-2, 2026-11-07).
  const ask = {};
  canvas._heatmapAsk = ask;
  const stale = () => canvas._heatmapAsk !== ask;
  // `onActions(actions)`: the script that will be drawn, or null when it
  // could not be read; never for a stale ask, so the speed stats under the
  // heatmap describe the same script it shows (E2-02).
  const report = (actions) => {
    if (typeof onActions !== 'function' || stale()) return;
    try { onActions(actions); } catch { /* the stats are an extra */ }
  };
  try {
    const resp = await fetch(scriptUrl);
    if (stale()) return;
    if (!resp.ok) { report(null); return; }
    const fs = await resp.json();
    if (stale()) return;
    const actions = fs?.actions;
    report(Array.isArray(actions) ? actions : null);
    if (!actions || actions.length < 2) return;
    const bins = computeBins(actions);
    // Wait one frame so clientWidth is measured after layout.
    requestAnimationFrame(() => { if (!stale()) renderBins(canvas, bins); });
  } catch {
    // The heatmap is a progressive enhancement — a silent fail is fine. The
    // stats under it are told the script could not be read.
    report(null);
  }
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  return `${m}:${String(ss).padStart(2, '0')}`;
}

/**
 * Point an <img> at a thumbnail URL, re-requesting while the server is still
 * generating it. `/api/media/thumb/<id>` returns a 1x1 transparent PNG
 * placeholder for an uncached (e.g. newly-added) video and generates the real
 * frame in the background. Without a retry the phone shows a black card until
 * the whole page is reloaded — the reported "takes a few restarts" bug. We
 * detect the placeholder (naturalWidth <= 1) and re-fetch with a cache-buster
 * (the placeholder is served `no-cache`, but browsers won't re-load an
 * identical src) until the real thumbnail lands or we exhaust the retries.
 * @param {HTMLImageElement} img
 * @param {string} url
 * @param {Function} onGiveUp — called if it errors or never generates.
 */
function wireThumb(img, url, onGiveUp) {
  let attempts = 0;
  // Generation is semaphore-capped at 2 concurrent ffmpeg jobs backend-side,
  // so on a cold cache the queue TAIL of a full library takes minutes. The
  // old ladder (8 tries, 4s cap ≈ 26s budget) expired for the back half of
  // the grid and those cards stayed black until a full page reload — even
  // though the server was happily serving the JPEGs by then. ~3.5 minutes
  // covers a cold 40-video library with margin.
  const MAX_ATTEMPTS = 15;
  const retry = () => {
    if (attempts >= MAX_ATTEMPTS) { if (onGiveUp) onGiveUp(); return; }
    attempts++;
    const delay = attempts <= 10 ? Math.min(1000 * attempts, 8000) : 30000;
    setTimeout(() => {
      img.src = url + (url.includes('?') ? '&' : '?') + '_r=' + attempts;
    }, delay);
  };
  img.onload = () => {
    if (img.naturalWidth > 1) {
      // Real thumbnail arrived over the network → settle-in reveal (V3).
      // Cached instant loads skip it: `img.complete` is true synchronously
      // after setting src for a memory-cache hit, so the animation only
      // plays when there was actually a wait — same rule as the desktop
      // grid's scroll rebuilds.
      if (!img.dataset.instant) img.classList.add('thumb-reveal');
      return;
    }
    retry();
  };
  // A transient error (backend mid-generation, one dropped request on a
  // flaky LAN) used to give up instantly and permanently — errors ride the
  // same ladder as placeholders now.
  img.onerror = retry;
  img.src = url;
  if (img.complete && img.naturalWidth > 1) img.dataset.instant = '1';
}

/**
 * Human-friendly total runtime for grouping rows. Shorter than
 * formatDuration — "3h 42m" / "47m" / "28s" — because the precision of
 * a 4-hour playlist down to the second is noise in a list view.
 * Returns '' for 0 so callers can skip rendering when duration is unknown.
 */
function formatTotalDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  if (s === 0) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

/**
 * The name shown for one script variation (FN-03): the name the desktop
 * shows (`text`, sent by /api/remote/videos), else its label. The scan's
 * data word "Default" is never shown: an unlabelled script without a `text`
 * is named after its file. '' only for an entry with nothing to name.
 */
function variantText(v) {
  const text = String(v?.text ?? '').trim();
  if (text) return text;
  const label = String(v?.label ?? '').trim();
  if (label && label !== 'Default') return label;
  const file = String(v?.name ?? '').trim() || String(v?.path ?? '').split(/[\\/]/).pop() || '';
  return file.replace(/\.funscript$/i, '').trim() || label;
}

/**
 * Whether a video has a script to sync to: its own, or (FN-04, fix-up after
 * block F verify-1) the hand-added variations the desktop listed for a video
 * with no script of its own. Such a video said "No funscript — playing video
 * only" and showed no list, although /api/remote/videos listed them.
 */
function hasScripts(video) {
  return !!video?.hasFunscript || (Array.isArray(video?.variants) && video.variants.length > 0);
}

/**
 * The script a phone session starts on, as the desktop starts it
 * (app.js _onRemotePhoneConnected): the video's own, else the first listed
 * variation (a pinned one is announced by the desktop's variant-changed).
 */
function startScriptUrl(video) {
  if (video?.hasFunscript && video.scriptUrl) return video.scriptUrl;
  const first = Array.isArray(video?.variants) ? video.variants[0] : null;
  return first?.scriptUrl || null;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}
