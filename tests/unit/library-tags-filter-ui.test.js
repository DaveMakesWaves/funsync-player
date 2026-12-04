/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL Library renders its header, Filters picker, chip
 * strip and cards into a DOM and opens the REAL video options dialog through
 * the REAL Modal; i18n.js branches on `typeof window` (notes/CLAUDE.md
 * "Test environments").
 */
// The desktop Tags filter (P1 wiring, Round 3, 2026-11-18; DESIGN-video-
// options.md (e), PLAN-next-major-2026-11.md §2.2 "Filtering" / "Showing
// tags"; Dave's answers 4 and 5), driven the way a user drives it: open
// Filters, tick a tag, read the grid, the chips and the badge.
//
// The script files' own metadata comes from script-meta-store.js, a stub
// another stage fills in; it is replaced here by a controllable fake with the
// same documented exports (scriptMetaMap / scriptMetaVersion /
// onScriptMetaChanged / getScriptMeta).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { DataService } from '../../renderer/js/data-service.js';
import { _resetVideoOptionsSessionForTests } from '../../renderer/components/video-options-dialog.js';

const meta = vi.hoisted(() => ({ map: {}, version: 0, listeners: new Set(), asked: [] }));
vi.mock('../../renderer/js/script-meta-store.js', () => ({
  scriptMetaMap: () => meta.map,
  scriptMetaVersion: () => meta.version,
  onScriptMetaChanged: (cb) => { meta.listeners.add(cb); return () => meta.listeners.delete(cb); },
  getScriptMeta: async (p) => { meta.asked.push(p); return meta.map[p] ?? null; },
}));

const { Library } = await import('../../renderer/components/library.js');

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));

const LIB = 'C:\\Lib';
const ALPHA = `${LIB}\\Alpha Scene.mp4`;
const ALPHA_OWN = `${LIB}\\Alpha Scene.funscript`;
const BRAVO = `${LIB}\\Bravo Take.mp4`;
const BRAVO_OWN = `${LIB}\\Bravo Take.funscript`;
const CHARLIE = `${LIB}\\Charlie Cut.mp4`;
const DELTA = `${LIB}\\Delta Plain.mp4`;
const ECHO_A = `${LIB}\\A\\Echo Twin.mp4`;    // has a script: the copy dedupe keeps
const ECHO_A_OWN = `${LIB}\\A\\Echo Twin.funscript`;
const ECHO_B = `${LIB}\\B\\Echo Twin.mp4`;    // no script, but the tag

const video = (path, own = null) => ({
  name: path.split('\\').pop(), path, hasFunscript: !!own, funscriptPath: own,
  hasSubtitle: false, subtitlePath: null, variants: own ? [{ label: 'Default', path: own, name: own.split('\\').pop() }] : [],
});

const ALL = [ALPHA, BRAVO, CHARLIE, DELTA, ECHO_A, ECHO_B];

let lib;
let ds;
let container;
let setSetting;

function scanResult() {
  return {
    videos: [
      video(ALPHA, ALPHA_OWN), video(BRAVO, BRAVO_OWN), video(CHARLIE), video(DELTA),
      video(ECHO_A, ECHO_A_OWN), video(ECHO_B),
    ],
    unmatchedFunscripts: [],
    allFunscripts: [ALPHA_OWN, BRAVO_OWN, ECHO_A_OWN].map((p) => ({ name: p.split('\\').pop(), path: p })),
    failedPaths: [],
    skippedPaths: [],
  };
}

function baseLibrary(extra = {}) {
  return {
    viewMode: 'grid',
    sources: [{ id: 's1', name: 'Lib', path: LIB, enabled: true }],
    associations: {},
    userTags: {
      [ALPHA]: ['pov'],
      [CHARLIE]: ['the handy', 'cosplay'],
      [ECHO_B]: ['twin-only'],
    },
    hiddenTags: {},
    scriptTags: {
      [ALPHA]: { tags: ['the-handy', 'non-vr'], topicId: 11, scriptPath: ALPHA_OWN, source: 'eroscripts', savedAt: 1 },
    },
    tagSettings: { aliases: {}, hidden: [], facetOverrides: {} },
    ...extra,
  };
}

async function boot({ library = {}, categories = [], videoCategories = {}, tab = 'all', metaMap = null } = {}) {
  meta.map = metaMap || { [BRAVO_OWN]: { tags: ['POV', 'osr2'], topicTags: [], performers: [], creator: null } };
  meta.version = 1;
  ds = new DataService();
  ds._cache.settings = { backend: { port: 5123 }, player: {}, library: baseLibrary(library) };
  ds._cache.categories = categories;
  ds._cache.videoCategories = videoCategories;
  ds._initialized = true;
  lib = new Library({ settings: ds });
  lib._queueThumbnail = () => {};
  lib._validateAssociationsInBackground = () => {};
  lib._validateManualVariantsInBackground = () => {};
  lib._precomputeSpeedStatsInBackground = async () => {};
  lib._precomputeDurationsInBackground = async () => {};
  lib._activeTab = tab;
  container = document.createElement('div');
  document.body.appendChild(container);
  await lib.show(container);
  const wrapper = container.querySelector('.library__grid-wrapper');
  Object.defineProperty(wrapper, 'clientHeight', { value: 900, configurable: true });
  Object.defineProperty(wrapper, 'clientWidth', { value: 1700, configurable: true });
  await settle();
  setSetting.mockClear();
  return lib;
}

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const flush = () => new Promise((r) => setTimeout(r, 0));
const shown = () => [...container.querySelectorAll('.library__grid [data-video-path]')].map((el) => el.dataset.videoPath);
const pop = () => container.querySelector('#library-filters-pop');
const tagsSection = () => pop().querySelector('.library__picker-section--tags');
const box = (key) => tagsSection().querySelector(`input[type="checkbox"][data-filter-key="${key}"]`);
const chipKeys = () => [...container.querySelectorAll('#library-chips .filter-chip')].map((c) => c.dataset.filterKey);
const chip = (key) => [...container.querySelectorAll('#library-chips .filter-chip')].find((c) => c.dataset.filterKey === key);
// The All / Any switch (forum #486).
const modeRadio = (mode) => tagsSection().querySelector(`input[type="radio"][data-tag-mode="${mode}"]`);
function setMode(mode) {
  const r = modeRadio(mode);
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
}
const badge = () => container.querySelector('#library-filters-badge');
const overlays = () => [...document.querySelectorAll('.modal-overlay')];

function openFilters() {
  const btn = container.querySelector('#library-filters-btn');
  if (pop().hidden) btn.click();
  expect(pop().hidden).toBe(false);
}

function tick(key, on = true) {
  const b = box(key);
  expect(b, `no row ${key}`).toBeTruthy();
  b.checked = on;
  b.dispatchEvent(new Event('change', { bubbles: true }));
}

function rowsOf(facet) {
  const set = tagsSection().querySelector(`fieldset[data-facet="${facet}"]`);
  if (!set) return null;
  return [...set.querySelectorAll('.library__tag-option')].map((l) => [
    l.querySelector('.library__tag-option-label').textContent,
    l.querySelector('.library__tag-option-count').textContent,
  ]);
}

beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  _resetVideoOptionsSessionForTests();
  document.body.innerHTML = '<div id="toast-container"></div>';
  meta.listeners.clear();
  meta.asked = [];
  vi.stubGlobal('requestAnimationFrame', (cb) => { cb(0); return 0; });
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
  setSetting = vi.fn();
  const known = {
    setSetting,
    scanDirectory: vi.fn(async () => scanResult()),
    readFunscript: vi.fn(async () => null),
    filesExist: vi.fn(async (list) => list.map(() => true)),
    fileExists: vi.fn(async () => true),
    assignCategory: vi.fn(),
    unassignCategory: vi.fn(),
  };
  window.funsync = new Proxy(known, { get: (o, k) => (k in o ? o[k] : vi.fn(async () => null)) });
});

afterEach(async () => {
  while (overlays().length > 0) {
    overlays().at(-1).querySelector('.modal-close-btn').click();
    await flush();
  }
  container?.remove();
  vi.unstubAllGlobals();
  delete globalThis.fetch;
  delete window.funsync;
  delete window.app;
});

describe('the Tags section of the Filters picker', () => {
  it('lists the engine\'s facets, translated, each value with its count of videos; Category and "Tags from" too', async () => {
    await boot({ categories: [{ id: 'c1', name: 'Faves', color: '#f00' }], videoCategories: { [DELTA]: ['c1'] } });
    openFilters();
    const sec = tagsSection();
    expect(sec.querySelector('.library__picker-section-title').textContent).toBe('Tags');
    expect([...sec.querySelectorAll('fieldset')].map((f) => f.dataset.facet))
      .toEqual(['category', 'vr', 'device', 'content', 'source']);
    expect([...sec.querySelectorAll('legend')].map((l) => l.textContent))
      .toEqual(['Category', 'VR', 'Device', 'Content', 'Tags from']);
    // the handy: Alpha (its EroScripts post) and Charlie (yours); osr2: Bravo's file.
    expect(rowsOf('device')).toEqual([['the handy', '2'], ['osr2', '1']]);
    // pov: Alpha (yours) and Bravo (its file).
    // Most used first; your own spelling is the label (twin-only as typed).
    expect(rowsOf('content')).toEqual([['pov', '2'], ['cosplay', '1'], ['twin-only', '1']]);
    expect(rowsOf('category')).toEqual([['Faves', '1']]);
    expect(rowsOf('source')).toEqual([['EroScripts', '1'], ['The script file', '1'], ['You', '3']]);
    expect(box('tag:device:the-handy').getAttribute('aria-label')).toBe('the handy, 2 videos');
  });

  it('every ticked tag must be on the video (Dave 2026-11-22); one chip per tag; the badge counts each chip', async () => {
    await boot();
    openFilters();
    tick('tag:device:the-handy');
    expect(shown().sort()).toEqual([ALPHA, CHARLIE].sort());
    tick('tag:content:pov');
    expect(shown()).toEqual([ALPHA]);                       // the handy AND pov
    tick('tag:device:osr2');
    expect(shown()).toEqual([]);                            // no video has all three
    expect(chipKeys()).toEqual(['tag:device:the-handy', 'tag:content:pov', 'tag:device:osr2']);
    expect(chip('tag:device:the-handy').textContent).toBe('Device: the handy');
    expect(badge().hidden).toBe(false);
    expect(badge().textContent).toBe('3');
  });

  it('the badge counts the Match status chip and every tag chip', async () => {
    await boot({ tab: 'matched' });
    openFilters();
    tick('tag:content:pov');
    tick('tag:vr:non-vr');
    expect(chipKeys()).toEqual(['tab', 'tag:content:pov', 'tag:vr:non-vr']);
    expect(badge().textContent).toBe('3');
    expect(shown()).toEqual([ALPHA]);
  });

  it('a chip\'s × takes that tag off and unticks its row; the rest stay', async () => {
    await boot();
    openFilters();
    tick('tag:device:the-handy');
    tick('tag:content:cosplay');
    expect(shown()).toEqual([CHARLIE]);
    chip('tag:content:cosplay').click();
    expect(chipKeys()).toEqual(['tag:device:the-handy']);
    expect(box('tag:content:cosplay').checked).toBe(false);
    expect(box('tag:device:the-handy').checked).toBe(true);
    expect(shown().sort()).toEqual([ALPHA, CHARLIE].sort());
    expect(badge().textContent).toBe('1');
  });

  it('a tag hidden on a video does not find it, and is not counted for it', async () => {
    await boot({ library: { hiddenTags: { [ALPHA]: ['pov'] } } });
    openFilters();
    // Only Bravo's file gives it now, so the file's spelling labels it.
    expect(rowsOf('content').find((r) => r[0].toLowerCase() === 'pov')).toEqual(['POV', '1']);
    tick('tag:content:pov');
    expect(shown()).toEqual([BRAVO]);
  });

  it('runs BEFORE the duplicate-name collapse: the copy holding the tag is the one shown', async () => {
    await boot({ library: { hideDuplicateNames: true } });
    // Collapsed without the filter: the scripted copy stands for both.
    expect(shown()).toContain(ECHO_A);
    expect(shown()).not.toContain(ECHO_B);
    openFilters();
    tick('tag:content:twin-only');
    expect(shown()).toEqual([ECHO_B]);
  });

  // Forum #486 (Dave 2026-12-04): "Show videos with: All of these / Any of
  // these", All the default; every pick of the section counts.
  it('Category: All needs every picked category, Any one; the switch re-filters at once', async () => {
    await boot({
      categories: [{ id: 'c1', name: 'Faves', color: '#f00' }, { id: 'c2', name: 'Later', color: '#0f0' }],
      videoCategories: { [DELTA]: ['c1'], [ALPHA]: ['c2'], [CHARLIE]: ['c2'] },
    });
    openFilters();
    expect(modeRadio('all').checked).toBe(true);
    tick('category:c1');
    expect(shown()).toEqual([DELTA]);
    expect(chip('category:c1').textContent).toBe('Category: Faves');
    tick('category:c2');
    expect(shown()).toEqual([]);
    setMode('any');
    expect(shown().sort()).toEqual([ALPHA, CHARLIE, DELTA].sort());
    setMode('all');
    tick('category:c1', false);
    tick('tag:content:cosplay');
    expect(shown()).toEqual([CHARLIE]);
  });

  it('"Tags from": All needs tags from every picked source, Any from one', async () => {
    await boot();
    openFilters();
    tick('source:funscript');
    expect(shown()).toEqual([BRAVO]);
    expect(chip('source:funscript').textContent).toBe('Tags from: The script file');
    tick('source:eroscripts');
    expect(shown()).toEqual([]);
    setMode('any');
    expect(shown().sort()).toEqual([ALPHA, BRAVO].sort());
  });

  it('the switch: its label, the mode alone narrows nothing, Clear filters puts it back to All', async () => {
    await boot();
    openFilters();
    const group = tagsSection().querySelector('.library__tag-mode');
    expect(group.getAttribute('role')).toBe('radiogroup');
    expect(group.getAttribute('aria-label')).toBe('Show videos with');
    expect([...group.querySelectorAll('label')].map((l) => l.textContent)).toEqual(['All of these', 'Any of these']);
    const before = shown().length;
    setMode('any');
    expect(shown()).toHaveLength(before);
    tick('tag:content:pov');
    tick('tag:content:cosplay');
    expect(shown().sort()).toEqual([ALPHA, BRAVO, CHARLIE].sort());
    lib._clearAllFilters();
    expect(modeRadio('all').checked).toBe(true);
    expect(lib._tagFilterState().mode).toBe('all');
  });

  it('the find box narrows the rows; nothing found says so', async () => {
    await boot({ categories: [{ id: 'c1', name: 'Handy picks', color: '#f00' }], videoCategories: { [DELTA]: ['c1'] } });
    openFilters();
    const find = tagsSection().querySelector('.library__tag-find');
    find.value = 'HAN';
    find.dispatchEvent(new Event('input'));
    expect([...tagsSection().querySelectorAll('fieldset')].map((f) => f.dataset.facet)).toEqual(['category', 'device']);
    expect(rowsOf('device')).toEqual([['the handy', '2']]);
    find.value = 'zzz';
    find.dispatchEvent(new Event('input'));
    expect(tagsSection().querySelectorAll('fieldset')).toHaveLength(0);
    const note = tagsSection().querySelector('.library__tag-note');
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe('Nothing matches “zzz”.');
  });

  it('a long facet shows ten rows and "Show all (n)"; ticked rows always show', async () => {
    const many = Array.from({ length: 12 }, (_, i) => `topic ${String(i).padStart(2, '0')}`);
    await boot({ library: { userTags: { [DELTA]: many } } });
    openFilters();
    // Twelve of Delta's, and pov from Bravo's file.
    expect(rowsOf('content')).toHaveLength(10);
    const more = tagsSection().querySelector('fieldset[data-facet="content"] .library__tag-show-all');
    expect(more.textContent).toBe('Show all (13)');
    more.click();
    expect(rowsOf('content')).toHaveLength(13);
    tick('tag:content:topic-11');
    tagsSection().querySelector('fieldset[data-facet="content"] .library__tag-show-all').click(); // Show fewer
    expect(rowsOf('content').map((r) => r[0])).toContain('topic 11');
  });

  it('a library with no tags and no categories says so', async () => {
    await boot({ library: { userTags: {}, scriptTags: {} }, metaMap: {} });
    openFilters();
    const note = tagsSection().querySelector('.library__tag-note');
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe('No tags or categories on your videos yet.');
  });
});

describe('what the Tags filter leaves alone', () => {
  it('search does not match tags (Dave\'s answer 4) while "Search also finds tags" is off (the default)', async () => {
    await boot();
    const input = container.querySelector('.library__search-input');
    input.value = 'cosplay';
    input.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 150));
    expect(shown()).not.toContain(CHARLIE);
    expect(shown()).toEqual([]);
  });

  // Forum #486 (Dave 2026-12-04: "Opt-in setting").
  it('with "Search also finds tags" on, a tag label finds its videos; a name still ranks first', async () => {
    await boot({ library: { searchTags: true } });
    const input = container.querySelector('.library__search-input');
    input.value = 'cosplay';
    input.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 150));
    expect(shown()).toEqual([CHARLIE]);
    // "the handy": Alpha's post tag and Charlie's own (the display label).
    input.value = 'the handy';
    input.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 150));
    expect(shown().sort()).toEqual([ALPHA, CHARLIE].sort());
    // A name match comes before a tag match: "Bravo" is a name, nobody's tag.
    input.value = 'bravo';
    input.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 150));
    expect(shown()[0]).toBe(BRAVO);
  });

  it('turning the setting on re-runs a search already on screen', async () => {
    await boot();
    const input = container.querySelector('.library__search-input');
    input.value = 'cosplay';
    input.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 150));
    expect(shown()).toEqual([]);
    ds.set('library.searchTags', true);
    await new Promise((r) => setTimeout(r, 50));
    expect(shown()).toEqual([CHARLIE]);
  });

  it('is not remembered: nothing is written to the store, and a new library starts with no tag filter (answer 5)', async () => {
    await boot();
    openFilters();
    tick('tag:content:pov');
    chip('tag:content:pov').click();
    tick('source:user');
    expect(setSetting).not.toHaveBeenCalled();
    const fresh = new Library({ settings: ds });
    expect(fresh._tagChips()).toEqual([]);
  });

  it('Clear filters (the filtered-to-nothing state) clears the tags and unticks their rows', async () => {
    await boot({ tab: 'all' });
    openFilters();
    tick('tag:device:osr2');
    tick('tag:content:cosplay');
    expect(shown()).toEqual([]);
    const cta = container.querySelector('.library__grid .library__empty-btn');
    expect(cta.textContent).toBe(EN.library.emptyFilteredCta);
    cta.click();
    expect(chipKeys()).toEqual([]);
    expect(box('tag:device:osr2').checked).toBe(false);
    expect(shown().length).toBe(ALL.length);
  });
});

describe('the one tag index follows the data', () => {
  it('the script files\' metadata changes: re-indexed, and the filtered grid follows', async () => {
    await boot();
    openFilters();
    tick('tag:content:pov');
    expect(shown().sort()).toEqual([ALPHA, BRAVO].sort());
    meta.map = { ...meta.map, [ECHO_A_OWN]: { tags: ['pov'], topicTags: [], performers: [], creator: null } };
    meta.version = 2;
    for (const cb of meta.listeners) cb();
    expect(rowsOf('content')[0]).toEqual(['pov', '3']); // the open picker's count, at once
    await flush();
    expect(shown().sort()).toEqual([ALPHA, BRAVO, ECHO_A].sort());
  });

  it('a tag written to the store re-filters once, and a pass that ran since is not repeated', async () => {
    await boot();
    openFilters();
    tick('tag:content:cosplay');
    expect(shown()).toEqual([CHARLIE]);
    const renders = vi.spyOn(lib, '_applyFilters');
    ds.set('library.userTags', { ...ds.get('library.userTags'), [DELTA]: ['cosplay'] });
    ds.set('library.hiddenTags', {});
    await flush();
    expect(renders).toHaveBeenCalledTimes(1);
    expect(shown().sort()).toEqual([CHARLIE, DELTA].sort());

    // A pass that ran after the write (the dialog's close, say) already read
    // the new tags: the queued one does not render the grid a second time.
    renders.mockClear();
    ds.set('library.userTags', { ...ds.get('library.userTags'), [DELTA]: [] });
    lib._applyFilters();
    await flush();
    expect(renders).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual([CHARLIE]);
  });

  it('while the video options dialog is open the render is owed to its close', async () => {
    await boot();
    openFilters();
    tick('tag:content:cosplay');
    lib._videoOptionsOpen = true;
    const renders = vi.spyOn(lib, '_applyFilters');
    ds.set('library.userTags', { ...ds.get('library.userTags'), [DELTA]: ['cosplay'] });
    await flush();
    expect(renders).not.toHaveBeenCalled();
    expect(lib._renderOwedOnClose).toBe(true);
    lib._videoOptionsOpen = false;
  });

  it('one index for the filter, the counts and the cards: built once while nothing changes', async () => {
    await boot({ library: { showTagsOnCards: true } });
    const memo = lib._tagIndexMemo();
    const before = memo.builds;
    openFilters();
    tick('tag:content:pov');
    chip('tag:content:pov').click();
    lib._applyFilters();
    expect(memo.builds).toBe(before);
    ds.set('library.userTags', { ...ds.get('library.userTags'), [DELTA]: ['x'] });
    lib._applyFilters();
    expect(memo.builds).toBe(before + 1);
  });
});

describe('tags on cards (Settings > Appearance, off by default)', () => {
  it('off: no tag line at all, cards as before', async () => {
    await boot();
    expect(container.querySelectorAll('.library__card-tags')).toHaveLength(0);
  });

  it('on: every card has a tag line; a few tags, then "+N"', async () => {
    const many = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
    await boot({ library: { showTagsOnCards: true, userTags: { [DELTA]: many, [CHARLIE]: ['the handy', 'cosplay'] } } });
    const cards = [...container.querySelectorAll('.library__card')];
    expect(cards.length).toBe(ALL.length);
    expect(cards.every((c) => c.querySelector('.library__card-tags'))).toBe(true);
    const line = (p) => cards.find((c) => c.dataset.videoPath === p).querySelector('.library__card-tags');
    expect([...line(CHARLIE).querySelectorAll('.library__card-tag')].map((s) => s.textContent)).toEqual(['the handy', 'cosplay']);
    expect([...line(DELTA).querySelectorAll('.library__card-tag')].map((s) => s.textContent)).toEqual(['alpha', 'beta', 'delta', '+2']);
    expect(line(DELTA).title).toBe('alpha, beta, delta, epsilon, gamma');
    expect(line(ECHO_A).children).toHaveLength(0);
  });

  it('a tag named like markup is text on the card, never an element', async () => {
    await boot({ library: { showTagsOnCards: true, userTags: { [DELTA]: ['<img src=x onerror=alert(1)>'] } } });
    const card = [...container.querySelectorAll('.library__card')].find((c) => c.dataset.videoPath === DELTA);
    const line = card.querySelector('.library__card-tags');
    expect(line.querySelector('img')).toBeNull();
    expect(line.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('list rows get the line too', async () => {
    await boot({ library: { showTagsOnCards: true, viewMode: 'list' } });
    const row = [...container.querySelectorAll('.library__list-item')].find((r) => r.dataset.videoPath === CHARLIE);
    expect(row.querySelector('.library__card-tags--list').textContent).toBe('the handycosplay');
  });
});

describe('the video options dialog\'s Tags section, from the library', () => {
  async function openTags(path) {
    lib._openVideoOptions(lib.getVideoByPath(path), { section: 'tags' });
    await vi.waitFor(() => expect(document.querySelector('.modal-body.video-options .video-options-tags')).toBeTruthy());
    return document.querySelector('.video-options__panel[data-section="tags"]');
  }
  const tagChip = (panel, key) => [...panel.querySelectorAll('.video-options-tags__chip')].find((li) => li.dataset.tagKey === key);

  it('"Show videos with this tag": the dialog closes, that tag\'s chip filters the grid, the focus is on the grid', async () => {
    await boot();
    openFilters();
    tick('tag:device:osr2'); // another pick: replaced by the one tag
    container.querySelector('#library-filters-btn').click(); // close the picker
    const panel = await openTags(ALPHA);
    tagChip(panel, 'content:pov').querySelector('.video-options-tags__chip-label').click();
    const item = [...panel.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Show videos with this tag');
    expect(item).toBeTruthy();
    item.click();
    await vi.waitFor(() => expect(overlays()).toHaveLength(0));
    await settle();
    expect(chipKeys()).toEqual(['tag:content:pov']);
    expect(chip('tag:content:pov').textContent).toBe('Content: pov');
    expect(shown().sort()).toEqual([ALPHA, BRAVO].sort());
    const firstCard = container.querySelector('.library__grid .library__card');
    expect(document.activeElement).toBe(firstCard.querySelector('.library__kebab-btn'));
    expect(lib._videoOptionsOpen).toBe(false);
  });

  it('the script file\'s own metadata reaches the section (ctx.getScriptMeta) and the rail count', async () => {
    await boot();
    const panel = await openTags(BRAVO);
    expect(meta.asked).toContain(BRAVO_OWN);
    await vi.waitFor(() => expect(tagChip(panel, 'device:osr2')).toBeTruthy());
    const count = document.querySelector('.video-options__rail-item[data-section="tags"] .video-options__rail-count');
    expect(count.textContent).toBe('2');
  });

  it('the add box suggests from the library\'s one index (the script files\' tags included)', async () => {
    await boot();
    const panel = await openTags(CHARLIE);
    const input = panel.querySelector('.video-options-tags__add input, input.video-options-tags__add-input')
      || panel.querySelector('input[type="text"]');
    input.value = 'osr';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const options = [...panel.querySelectorAll('[role="option"]')].map((o) => o.dataset.tagKey);
    expect(options).toEqual(['device:osr2']);
  });

  it('the EroScripts hooks: the panel\'s session check, and its answer after a refusal (2d\'s TODO)', async () => {
    await boot();
    const panelApi = {
      checkSession: vi.fn(async () => 'expired'),
      handleSessionExpired: vi.fn(async () => 'valid'),
      login: vi.fn(async () => true),
    };
    window.app = { eroscriptsPanel: panelApi };
    const hooks = lib._videoOptionsHost().eroscripts;
    expect(typeof hooks.checkSession).toBe('function');
    expect(await hooks.checkSession({ force: true })).toBe('expired');
    expect(panelApi.checkSession).toHaveBeenCalledWith({ force: true });
    expect(await hooks.sessionExpired()).toBe('valid');
    delete window.app;
    expect(hooks.checkSession).toBeUndefined();
    expect(await hooks.sessionExpired()).toBeUndefined();
  });
});

// Forum #486 (ZeroScripts; Dave 2026-12-04): add or remove tags on all the
// selected videos (Select mode > "Tags…", bulk-tags-modal.js).
describe('bulk tag editing from Select mode', () => {
  const modal = () => document.querySelector('.bulk-tags');
  const rowOf = (key) => modal()?.querySelector(`.bulk-tags__row[data-tag-key="${key}"]`);
  const undoButtons = () => [...document.querySelectorAll('#toast-container .update-toast__btn')];
  async function openFor(paths) {
    if (!document.getElementById('toast-container')) {
      const tc = document.createElement('div');
      tc.id = 'toast-container';
      document.body.appendChild(tc);
    }
    container.querySelector('.library__select-mode-btn').click();
    for (const p of paths) lib._selectedPaths.add(p);
    lib._repaintSelection?.();
    container.querySelector('.library__selection-action[data-action="tags"]').click();
    for (let i = 0; i < 20 && !modal(); i++) await flush();
    expect(modal(), 'the Tags dialog opened').toBeTruthy();
  }

  it('lists the selection’s tags with "on X of N"; Add adds to all, one Undo puts every video back', async () => {
    await boot();
    await openFor([ALPHA, CHARLIE]);
    expect(modal().querySelector('.modal-title, h2')?.textContent || '').toContain('2 videos');
    expect(rowOf('device:the-handy').querySelector('.bulk-tags__count').textContent).toBe('on 2 of 2');
    expect(rowOf('content:cosplay').querySelector('.bulk-tags__count').textContent).toBe('on 1 of 2');
    expect(rowOf('device:the-handy').querySelector('.bulk-tags__add-all')).toBeNull();

    const input = modal().querySelector('.bulk-tags__input');
    input.value = 'solo';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(ds.get('library.userTags')[ALPHA]).toEqual(['pov', 'solo']);
    expect(ds.get('library.userTags')[CHARLIE]).toEqual(['the handy', 'cosplay', 'solo']);
    expect(rowOf('content:solo').querySelector('.bulk-tags__count').textContent).toBe('on 2 of 2');
    expect(input.value).toBe('');

    undoButtons().at(-1).click();
    expect(ds.get('library.userTags')[ALPHA]).toEqual(['pov']);
    expect(ds.get('library.userTags')[CHARLIE]).toEqual(['the handy', 'cosplay']);
    expect(rowOf('content:solo')).toBeNull();
  });

  it('Add to all gives a tag to the videos that lack it; Remove takes it off every one (hidden where a post gives it)', async () => {
    await boot();
    await openFor([ALPHA, CHARLIE]);
    rowOf('content:cosplay').querySelector('.bulk-tags__add-all').click();
    expect(ds.get('library.userTags')[ALPHA]).toEqual(['pov', 'cosplay']);
    expect(rowOf('content:cosplay').querySelector('.bulk-tags__count').textContent).toBe('on 2 of 2');

    // "the handy": Charlie's own copy, Alpha's from its EroScripts post.
    rowOf('device:the-handy').querySelector('.bulk-tags__remove').click();
    expect(ds.get('library.userTags')[CHARLIE]).toEqual(['cosplay']);
    expect(ds.get('library.hiddenTags')[ALPHA]).toEqual(['device:the-handy']);
    expect(rowOf('device:the-handy')).toBeNull();
    // The grid follows: Alpha no longer shows under that tag.
    // The library's index follows: neither video has the tag now.
    const index = lib._tagIndexMemo().get().index;
    for (const p of [ALPHA, CHARLIE]) expect((index.get(p) || []).map((t) => t.key)).not.toContain('device:the-handy');
    library_closeBulk();
  });

  it('an empty tag says so and writes nothing; Done closes and ends Select mode only after a change', async () => {
    await boot();
    await openFor([BRAVO]);
    const input = modal().querySelector('.bulk-tags__input');
    input.value = '   ';
    modal().querySelector('.bulk-tags__add').click();
    const note = modal().querySelector('.bulk-tags__note');
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe(EN.videoOptions.tags.live.reason.empty);
    expect(setSetting).not.toHaveBeenCalled();
    modal().querySelector('.bulk-tags__done').click();
    for (let i = 0; i < 10 && modal(); i++) await flush();
    expect(modal()).toBeNull();
    expect(lib._selectMode).toBe(true);
  });

  function library_closeBulk() {
    modal()?.querySelector('.bulk-tags__done')?.click();
  }
});

// Forum #486 (Dave 2026-12-04): "too fast for my device" in the Filters picker.
describe('the Device speed filter', () => {
  const sec = () => pop().querySelector('.library__picker-section--speedfit');
  const pick = (name, value) => {
    const r = sec().querySelector(`input[name="${name}"][value="${value}"]`);
    r.checked = true;
    r.dispatchEvent(new Event('change', { bubbles: true }));
  };
  async function bootWithShares() {
    await boot();
    const byPath = new Map(lib._videos.map((v) => [v.path, v]));
    // Alpha: slow; Bravo: 40% of moving time over Handy 2's top, 2% over the Pro's; Echo A: not known yet.
    byPath.get(ALPHA).overCap = { 320: 0, 360: 0, 364: 0, 640: 0 };
    byPath.get(BRAVO).overCap = { 320: 400, 360: 20, 364: 10, 640: 0 };
    lib._fetchSpeedSharesInBackground = async () => {};
    openFilters();
  }

  it('off by default; picking a device keeps the scripts it can play, with a chip and the badge', async () => {
    await bootWithShares();
    expect(sec().querySelector('input[name="library-filter-speedfit-device"][value=""]').checked).toBe(true);
    expect(sec().querySelector('input[name="library-filter-speedfit-show"][value="fits"]').disabled).toBe(true);
    pick('library-filter-speedfit-device', 'handy2');
    expect(shown()).toEqual([ALPHA]);
    expect(chip('speed-fit').textContent).toBe('Fits Handy 2');
    expect(container.querySelector('#library-filters-badge').textContent).toBe('1');
    expect(sec().querySelector('input[name="library-filter-speedfit-show"][value="fits"]').disabled).toBe(false);
  });

  it('too fast, the Pro, and the percent; the chip’s × and Clear filters turn it off', async () => {
    await bootWithShares();
    pick('library-filter-speedfit-device', 'handy2');
    pick('library-filter-speedfit-show', 'tooFast');
    expect(shown()).toEqual([BRAVO]);
    expect(chip('speed-fit').textContent).toBe('Too fast for Handy 2');
    pick('library-filter-speedfit-device', 'handy2Pro');
    expect(shown()).toEqual([]);                      // 2% over the Pro is within 5%
    const pct = sec().querySelector('.library__speedfit-percent-input');
    pct.value = '1';
    pct.dispatchEvent(new Event('change', { bubbles: true }));
    expect(shown()).toEqual([BRAVO]);
    chip('speed-fit').querySelector('button, .filter-chip__close')?.click?.();
    if (chip('speed-fit')) chip('speed-fit').click();
    expect(chip('speed-fit')).toBeUndefined();
    expect(shown().length).toBe(ALL.length);
    pick('library-filter-speedfit-device', 'handy1');
    lib._clearAllFilters();
    expect(lib._speedFitState().device).toBeNull();
    expect(sec().querySelector('input[name="library-filter-speedfit-device"][value=""]').checked).toBe(true);
  });

  it('the overclocked Pro has a translated name', async () => {
    await bootWithShares();
    const labels = [...sec().querySelectorAll('input[name="library-filter-speedfit-device"]')].map((r) => r.closest('label').textContent);
    expect(labels).toEqual(['Any device (off)', 'Handy 2', 'Handy 2 Pro', 'Handy 1', 'Handy 2 Pro (overclocked)']);
  });
});

describe('the Device speed filter fills in shares it does not have yet', () => {
  it('turning it on asks the backend once; arriving shares are cached and the grid follows', async () => {
    await boot();
    const before = window.funsync;
    const shares = { 320: 0, 360: 0, 364: 0, 640: 0 };
    const getSpeedStats = vi.fn(async () => ({
      [ALPHA_OWN]: { avgSpeed: 120, maxSpeed: 200, overCap: shares },
      [BRAVO_OWN]: { avgSpeed: 300, maxSpeed: 500, overCap: { 320: 600, 360: 500, 364: 500, 640: 0 } },
    }));
    window.funsync = { ...(before || {}), getSpeedStats };
    try {
      openFilters();
      const r = pop().querySelector('.library__picker-section--speedfit input[name="library-filter-speedfit-device"][value="handy2"]');
      r.checked = true;
      r.dispatchEvent(new Event('change', { bubbles: true }));
      expect(shown()).toEqual([]);              // nothing known yet
      for (let i = 0; i < 20 && shown().length === 0; i++) await flush();
      expect(getSpeedStats).toHaveBeenCalled();
      expect(shown()).toEqual([ALPHA]);
      expect(ds.get('library.speedStatsCache')[BRAVO_OWN].overCap).toEqual({ 320: 600, 360: 500, 364: 500, 640: 0 });
    } finally {
      window.funsync = before;
    }
  });
});

// Forum #486 (ZeroScripts: "A tag manager: rename, merge and alias tags, and
// treat a creator's handles as one"; Dave 2026-12-04).
describe('the tag manager', () => {
  const tm = () => [...document.querySelectorAll('.tag-manager')].find((p) => !p.classList.contains('tag-manager--pick'));
  const rowOf = (key) => tm()?.querySelector(`.tag-manager__row[data-tag-key="${key}"]`);
  const topPanel = () => [...document.querySelectorAll('.modal-overlay')].at(-1);
  const until = async (cond) => { for (let i = 0; i < 30 && !cond(); i++) await flush(); return cond(); };
  async function openManager() {
    if (!document.getElementById('toast-container')) {
      const tc = document.createElement('div');
      tc.id = 'toast-container';
      document.body.appendChild(tc);
    }
    openFilters();
    tagsSection().querySelector('.library__tag-manage').click();
    expect(await until(() => !!tm())).toBe(true);
  }

  it('lists every tag with how many videos have it, most first', async () => {
    await boot();
    await openManager();
    const rows = [...tm().querySelectorAll('.tag-manager__row')].map((r) => [r.dataset.tagKey, r.querySelector('.tag-manager__count').textContent]);
    // Two videos each, then by label.
    expect(rows.slice(0, 2)).toEqual([['content:pov', '2 videos'], ['device:the-handy', '2 videos']]);
    expect(rows.map((r) => r[0])).toEqual(expect.arrayContaining(['content:pov', 'content:cosplay', 'vr:non-vr']));
    // A name the row cuts short has its whole text on hover (German, manual
    // test 2026-12-04).
    const name = rowOf('content:pov').querySelector('.tag-manager__name');
    expect(name.title).toBe(name.textContent);
  });

  it('lists only aliases the engine reads, an unseen target as written', async () => {
    await boot();
    ds.set('library.tagSettings', { aliases: { a: null, b: { x: 1 }, c: '', d: 'Good Name', e: 'performer:Ann Lee' }, hidden: [], facetOverrides: {} });
    await openManager();
    const list = [...tm().querySelectorAll('.tag-manager__alias')].map((li) => [li.dataset.aliasFrom, li.textContent]);
    expect(list.map((r) => r[0])).toEqual(['d', 'e']);
    expect(list[0][1]).toContain('Good Name');
    expect(list[1][1]).toContain('Ann Lee');
  });

  it('gives the focus to Filters when it closes (its opener went with the picker)', async () => {
    await boot();
    await openManager();
    tm().querySelector('.tag-manager__done').click();
    expect(await until(() => !tm() && document.activeElement?.id === 'library-filters-btn')).toBe(true);
  });

  it('Rename… renames the tag for every video and source; Take off puts it back', async () => {
    await boot();
    await openManager();
    rowOf('content:pov').querySelector('.tag-manager__rename').click();
    expect(await until(() => !!topPanel()?.querySelector('.modal-input'))).toBe(true);
    topPanel().querySelector('.modal-input').value = 'Point of view';
    topPanel().querySelector('.modal-btn--primary').click();
    expect(await until(() => !!rowOf('content:point-of-view'))).toBe(true);
    expect(ds.get('library.tagSettings').aliases).toEqual({ pov: 'Point of view' });
    expect(rowOf('content:pov')).toBeNull();
    expect(rowOf('content:point-of-view').querySelector('.tag-manager__count').textContent).toBe('2 videos');
    // The name as typed, and the focus on that row's Rename (it fell to
    // <body> when the list was drawn again: manual test 2026-12-04).
    expect(rowOf('content:point-of-view').querySelector('.tag-manager__name').textContent).toBe('Point of view');
    expect(await until(() => document.activeElement === rowOf('content:point-of-view')?.querySelector('.tag-manager__rename'))).toBe(true);
    // The filter reads the renamed key.
    expect(lib._tagIndexMemo().get().index.get(ALPHA).map((t) => t.key)).toContain('content:point-of-view');
    tm().querySelector('.tag-manager__alias[data-alias-from="pov"] .tag-manager__alias-off').click();
    expect(await until(() => !!rowOf('content:pov'))).toBe(true);
    expect(ds.get('library.tagSettings').aliases).toEqual({});
  });

  it('Merge into… joins two tags (one row, the videos of both); its Undo splits them again', async () => {
    await boot();
    await openManager();
    rowOf('content:cosplay').querySelector('.tag-manager__merge').click();
    const pick = () => document.querySelector('.tag-manager--pick');
    expect(await until(() => !!pick())).toBe(true);
    const find = pick().querySelector('.tag-manager__find');
    find.value = 'pov';
    find.dispatchEvent(new Event('input'));
    pick().querySelector('.tag-manager__pick[data-tag-key="content:pov"]').click();
    expect(await until(() => !rowOf('content:cosplay'))).toBe(true);
    expect(rowOf('content:pov').querySelector('.tag-manager__count').textContent).toBe('3 videos');
    [...document.querySelectorAll('#toast-container .update-toast__btn')].at(-1).click();
    expect(await until(() => !!rowOf('content:cosplay'))).toBe(true);
    expect(ds.get('library.tagSettings').aliases).toEqual({});
  });

  it('Hide everywhere and Show again; Group… moves a tag to another group', async () => {
    await boot();
    await openManager();
    rowOf('vr:non-vr').querySelector('.tag-manager__hide').click();
    expect(await until(() => !rowOf('vr:non-vr'))).toBe(true);
    expect(ds.get('library.tagSettings').hidden).toEqual(['vr:non-vr']);
    tm().querySelector('.tag-manager__hidden[data-tag-key="vr:non-vr"] .tag-manager__show').click();
    expect(await until(() => !!rowOf('vr:non-vr'))).toBe(true);

    rowOf('content:cosplay').querySelector('.tag-manager__group').click();
    expect(await until(() => !!topPanel()?.querySelector('.modal-list-item[data-id="display"]'))).toBe(true);
    topPanel().querySelector('.modal-list-item[data-id="display"]').click();
    expect(await until(() => !!rowOf('display:cosplay'))).toBe(true);
    expect(ds.get('library.tagSettings').facetOverrides).toEqual({ cosplay: 'display' });
  });
});

describe('the tag manager: a tag only you gave', () => {
  it('offers Remove from all (not Hide everywhere, which never hides your own); Undo puts your copies back', async () => {
    await boot();
    if (!document.getElementById('toast-container')) {
      const tc = document.createElement('div');
      tc.id = 'toast-container';
      document.body.appendChild(tc);
    }
    openFilters();
    tagsSection().querySelector('.library__tag-manage').click();
    for (let i = 0; i < 30 && !document.querySelector('.tag-manager'); i++) await flush();
    const row = (key) => document.querySelector(`.tag-manager .tag-manager__row[data-tag-key="${key}"]`);
    // cosplay: Charlie's own tag only. non-vr: from Alpha's post.
    expect(row('content:cosplay').querySelector('.tag-manager__remove-all')).toBeTruthy();
    expect(row('content:cosplay').querySelector('.tag-manager__hide')).toBeNull();
    expect(row('vr:non-vr').querySelector('.tag-manager__hide')).toBeTruthy();
    row('content:cosplay').querySelector('.tag-manager__remove-all').click();
    for (let i = 0; i < 20 && row('content:cosplay'); i++) await flush();
    expect(row('content:cosplay')).toBeNull();
    expect(ds.get('library.userTags')[CHARLIE]).toEqual(['the handy']);
    [...document.querySelectorAll('#toast-container .update-toast__btn')].at(-1).click();
    for (let i = 0; i < 20 && !row('content:cosplay'); i++) await flush();
    expect(ds.get('library.userTags')[CHARLIE]).toEqual(['the handy', 'cosplay']);
  });
});
