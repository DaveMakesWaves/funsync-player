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
const chipKeys = () => [...container.querySelectorAll('#library-chips .filter-chip')].map((c) => c.dataset.filterKey);
const chip = (key) => [...container.querySelectorAll('#library-chips .filter-chip')].find((c) => c.dataset.filterKey === key);
// The Filters are the EroScripts tab's parts since the v0.12.0 design review
// (Xai, 2026-12-04): labelled dropdowns, and two tag boxes.
const selectOf = (key) => pop().querySelector(`select[data-filter-select="${key}"]`);
const fieldOf = (key) => pop().querySelector(`.library__filter[data-filter="${key}"]`);
function choose(key, value) {
  const sel = selectOf(key);
  expect(sel, `no field ${key}`).toBeTruthy();
  expect([...sel.options].map((o) => o.value), `no ${value} in ${key}`).toContain(value);
  sel.value = value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}
const includeBox = () => lib._tagIncludeBox;
const excludeBox = () => lib._tagExcludeBox;
const boxChips = (cls) => [...tagsSection().querySelectorAll(`.${cls} .es-taginput__chip`)].map((c) => c.dataset.tag);
// A pick, by its chip key: a tag into the include (`tag:`) or exclude
// (`tag-not:`) box, a category or "Tags from" in its dropdown ('' = off).
function tick(key, on = true) {
  const cut = key.indexOf(':');
  const kind = key.slice(0, cut);
  const value = key.slice(cut + 1);
  if (kind === 'tag' || kind === 'tag-not') {
    const b = kind === 'tag' ? includeBox() : excludeBox();
    if (on) expect(b.add(value), `no tag ${value}`).toBe(true);
    else b.remove(value);
    return;
  }
  choose(kind, on ? value : '');
}
// Is a pick on, as its control shows it?
function isOn(key) {
  const cut = key.indexOf(':');
  const kind = key.slice(0, cut);
  const value = key.slice(cut + 1);
  if (kind === 'tag') return boxChips('library__tags-include').includes(value);
  if (kind === 'tag-not') return boxChips('library__tags-exclude').includes(value);
  return selectOf(kind).value === value;
}
// The All / Any switch (forum #486): the EroScripts tab's segmented control.
const modeBtn = (mode) => tagsSection().querySelector(`[data-tag-mode="${mode}"]`);
const modeOn = (mode) => modeBtn(mode).getAttribute('aria-checked') === 'true';
const setMode = (mode) => modeBtn(mode).click();
// A box's suggestions as shown: [label, hint].
async function suggestionsOf(b, text = '') {
  b.input.value = text;
  if (text) b.input.dispatchEvent(new Event('input'));
  else b.input.dispatchEvent(new Event('focus'));
  await settle();
  return [...b.el.querySelectorAll('.es-taginput__opt')].map((li) => [
    li.querySelector('.es-taginput__opt-label')?.textContent ?? li.textContent,
    li.querySelector('.es-taginput__opt-hint')?.textContent ?? '',
  ]);
}
const optionsOf = (key) => [...selectOf(key).options].map((o) => [o.value, o.textContent]);
const badge = () => container.querySelector('#library-filters-badge');
const overlays = () => [...document.querySelectorAll('.modal-overlay')];

function openFilters() {
  const btn = container.querySelector('#library-filters-btn');
  if (pop().hidden) btn.click();
  expect(pop().hidden).toBe(false);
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

describe('the Tags part of the Filters', () => {
  it('two tag boxes suggest every tag with its group and count, most used first; Category and "Tags from" list theirs with counts', async () => {
    await boot({ categories: [{ id: 'c1', name: 'Faves', color: '#f00' }], videoCategories: { [DELTA]: ['c1'] } });
    openFilters();
    const sec = tagsSection();
    expect(sec.querySelector('.library__picker-section-title').textContent).toBe('Tags');
    expect([...sec.querySelectorAll('.es-tool--tags .es-tool__label')].map((l) => l.textContent))
      .toEqual(['With these tags', 'Without these tags']);
    expect(includeBox().input.getAttribute('aria-label')).toBe('With these tags');
    expect(includeBox().input.placeholder).toBe('Type or pick a tag');
    // On focus, with nothing typed: the most used, each with its group and count.
    // the handy: Alpha (its EroScripts post) and Charlie (yours); pov: Alpha (yours) and Bravo (its file).
    const list = await suggestionsOf(includeBox());
    expect(list.slice(0, 2)).toEqual(expect.arrayContaining([['the handy', 'Device · 2'], ['pov', 'Content · 2']]));
    expect(list).toEqual(expect.arrayContaining([['osr2', 'Device · 1'], ['cosplay', 'Content · 1'], ['twin-only', 'Content · 1']]));
    expect(optionsOf('category')).toEqual([['', 'All'], ['c1', 'Faves (1)']]);
    expect(optionsOf('source')).toEqual([['', 'All'], ['eroscripts', 'EroScripts (1)'], ['funscript', 'The script file (1)'], ['user', 'You (3)']]);
  });

  it('typing narrows the suggestions (a name starting with it first); Enter takes the first; a click on one adds it', async () => {
    await boot();
    openFilters();
    expect((await suggestionsOf(includeBox(), 'o')).map((r) => r[0])).toEqual(['osr2', 'pov', 'cosplay', 'non vr', 'twin-only']);
    includeBox().input.value = 'cos';
    includeBox().input.dispatchEvent(new Event('input'));
    await settle();
    includeBox().input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(chipKeys()).toEqual(['tag:content:cosplay']);
    expect(shown()).toEqual([CHARLIE]);
    expect(boxChips('library__tags-include')).toEqual(['content:cosplay']);
    // The chip in the box shows the name, not the key.
    expect(tagsSection().querySelector('.library__tags-include .es-taginput__chip').textContent).toContain('cosplay');
    // A tag in one box is not offered in the other.
    expect((await suggestionsOf(excludeBox(), 'cos'))).toEqual([]);
    const opt = [...(await suggestionsOf(excludeBox(), 'the')), null] && excludeBox().el.querySelector('.es-taginput__opt');
    opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(chipKeys()).toEqual(['tag:content:cosplay', 'tag-not:device:the-handy']);
    expect(shown()).toEqual([]);                          // Charlie has the handy too
  });

  it('a word that is no tag adds nothing; a tag typed in full adds it (case aside)', async () => {
    await boot();
    openFilters();
    expect(includeBox().add('zzz')).toBe(false);
    expect(chipKeys()).toEqual([]);
    expect(includeBox().add('THE HANDY')).toBe(true);
    expect(chipKeys()).toEqual(['tag:device:the-handy']);
  });

  it('every tag in the box must be on the video (Dave 2026-11-22); one chip per tag; the badge counts each chip', async () => {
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
    expect(includeBox().el.classList.contains('es-tool__tags--set')).toBe(true);
  });

  it('the exclude box drops the videos with a tag (ZeroScripts #501, Xai); its chips say "not"', async () => {
    await boot();
    openFilters();
    tick('tag-not:content:pov');
    expect(shown()).not.toContain(ALPHA);
    expect(shown()).not.toContain(BRAVO);
    expect(shown()).toContain(CHARLIE);
    expect(chip('tag-not:content:pov').textContent).toBe('Content: not pov');
    expect(excludeBox().el.classList.contains('es-tool__tags--set')).toBe(true);
    chip('tag-not:content:pov').click();
    expect(isOn('tag-not:content:pov')).toBe(false);
    expect(shown()).toContain(ALPHA);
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

  it('a chip\'s × takes that tag off and out of its box; the rest stay', async () => {
    await boot();
    openFilters();
    tick('tag:device:the-handy');
    tick('tag:content:cosplay');
    expect(shown()).toEqual([CHARLIE]);
    chip('tag:content:cosplay').click();
    expect(chipKeys()).toEqual(['tag:device:the-handy']);
    expect(isOn('tag:content:cosplay')).toBe(false);
    expect(isOn('tag:device:the-handy')).toBe(true);
    expect(shown().sort()).toEqual([ALPHA, CHARLIE].sort());
    expect(badge().textContent).toBe('1');
  });

  it('a tag hidden on a video does not find it, and is not counted for it', async () => {
    await boot({ library: { hiddenTags: { [ALPHA]: ['pov'] } } });
    openFilters();
    // Only Bravo's file gives it now, so the file's spelling labels it.
    expect((await suggestionsOf(includeBox(), 'pov'))[0]).toEqual(['POV', 'Content · 1']);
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
  // these", All the default; every pick of the part counts.
  it('Category: with a tag, All needs both, Any one; the switch re-filters at once', async () => {
    await boot({
      categories: [{ id: 'c1', name: 'Faves', color: '#f00' }, { id: 'c2', name: 'Later', color: '#0f0' }],
      videoCategories: { [DELTA]: ['c1'], [ALPHA]: ['c2'], [CHARLIE]: ['c2'] },
    });
    openFilters();
    expect(modeOn('all')).toBe(true);
    tick('category:c1');
    expect(shown()).toEqual([DELTA]);
    expect(chip('category:c1').textContent).toBe('Category: Faves');
    expect(selectOf('category').classList.contains('es-tool__select--set')).toBe(true);
    tick('tag:content:cosplay');
    expect(shown()).toEqual([]);
    setMode('any');
    expect(shown().sort()).toEqual([CHARLIE, DELTA].sort());
    setMode('all');
    tick('category:c1', false);
    expect(shown()).toEqual([CHARLIE]);
    // One category at a time: another one replaces it.
    tick('category:c2');
    expect(lib._tagFilterState().categories).toEqual(['c2']);
  });

  it('"Tags from": with a tag, All needs both, Any one', async () => {
    await boot();
    openFilters();
    tick('source:funscript');
    expect(shown()).toEqual([BRAVO]);
    expect(chip('source:funscript').textContent).toBe('Tags from: The script file');
    tick('tag:device:the-handy');
    expect(shown()).toEqual([]);
    setMode('any');
    expect(shown().sort()).toEqual([ALPHA, BRAVO, CHARLIE].sort());
  });

  it('the switch: its label, the mode alone narrows nothing, arrows move it, Clear filters puts it back to All', async () => {
    await boot();
    openFilters();
    const group = tagsSection().querySelector('.library__tag-mode');
    expect(group.classList.contains('es-seg')).toBe(true);
    expect(group.getAttribute('role')).toBe('radiogroup');
    expect(group.getAttribute('aria-label')).toBe('Show videos with');
    expect([...group.querySelectorAll('[role="radio"]')].map((b) => b.textContent)).toEqual(['All of these', 'Any of these']);
    const before = shown().length;
    setMode('any');
    expect(modeBtn('any').classList.contains('es-seg__btn--on')).toBe(true);
    expect(shown()).toHaveLength(before);
    tick('tag:content:pov');
    tick('tag:content:cosplay');
    expect(shown().sort()).toEqual([ALPHA, BRAVO, CHARLIE].sort());
    modeBtn('any').focus();
    modeBtn('any').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(modeOn('all')).toBe(true);
    expect(document.activeElement).toBe(modeBtn('all'));
    setMode('any');
    lib._clearAllFilters();
    expect(modeOn('all')).toBe(true);
    expect(lib._tagFilterState().mode).toBe('all');
  });

  it('"Manage tags…" is a button at the top of the part, beside All / Any', async () => {
    await boot();
    openFilters();
    const head = tagsSection().querySelector('.library__tags-head');
    expect(head).toBe(tagsSection().firstElementChild);
    const manage = head.querySelector('.library__tag-manage');
    expect(manage.tagName).toBe('BUTTON');
    expect(manage.textContent).toBe(EN.library.tagManagerButton);
  });

  it('the empty box lists the twelve most used; typing finds the rest', async () => {
    const many = Array.from({ length: 14 }, (_, i) => `topic ${String(i).padStart(2, '0')}`);
    await boot({ library: { userTags: { [DELTA]: many } } });
    openFilters();
    expect(await suggestionsOf(includeBox())).toHaveLength(12);
    expect((await suggestionsOf(includeBox(), 'topic 13')).map((r) => r[0])).toEqual(['topic 13']);
  });

  it('a library with no tags and no categories says so; Category and "Tags from" are not shown', async () => {
    await boot({ library: { userTags: {}, scriptTags: {} }, metaMap: {} });
    openFilters();
    const note = tagsSection().querySelector('.library__tag-note');
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe('No tags or categories on your videos yet.');
    expect(fieldOf('category').hidden).toBe(true);
    expect(fieldOf('source').hidden).toBe(true);
  });
});

describe('the Filters: dropdowns as the EroScripts tab has them (the v0.12.0 design review)', () => {
  it('one grid of labelled dropdowns, each marked while it filters; Match status, VR, Type', async () => {
    await boot({ tab: 'all' });
    openFilters();
    const grid = pop().querySelector('.library__filters-grid');
    expect(grid).toBe(pop().firstElementChild);
    const visible = [...grid.querySelectorAll(':scope > .library__filter')].filter((f) => !f.hidden).map((f) => f.dataset.filter);
    // Type (videos or audio, Dave 2026-12-15) sits right after VR.
    expect(visible).toEqual(['tab', 'vr', 'type', 'post', 'tagged', 'device']);
    expect([...grid.querySelectorAll(':scope > .library__filter:not([hidden]) .es-tool__label')].map((l) => l.textContent))
      .toEqual(['Match status', 'VR', 'Type', 'EroScripts post', 'Tagged', 'Device speed']);
    expect(optionsOf('tab').map((o) => o[1])).toEqual(['All', 'Matched', 'Unmatched', 'Scripts']);
    expect(selectOf('tab').classList.contains('es-tool__select--set')).toBe(false);
    choose('tab', 'matched');
    expect(chipKeys()).toEqual(['tab']);
    expect(selectOf('tab').classList.contains('es-tool__select--set')).toBe(true);
    choose('vr', 'vr');
    expect(chipKeys()).toEqual(['tab', 'vr']);
    expect(selectOf('type').classList.contains('es-tool__select--set')).toBe(false);
    choose('type', 'audio');
    expect(chipKeys()).toEqual(['tab', 'vr', 'type']);
    expect(selectOf('type').classList.contains('es-tool__select--set')).toBe(true);
    chip('type').click();
    expect(selectOf('type').value).toBe('all');
    expect(selectOf('type').classList.contains('es-tool__select--set')).toBe(false);
    chip('vr').click();
    expect(selectOf('vr').value).toBe('all');
    chip('tab').click();
    expect(selectOf('tab').value).toBe('all');
    // Not a radio list any more.
    expect(pop().querySelectorAll('input[type="radio"]')).toHaveLength(0);
  });

  it('"EroScripts post": linked or not (Xai 8); its chip and Clear filters', async () => {
    await boot({ tab: 'all' });
    openFilters();
    expect(optionsOf('post')).toEqual([['any', 'All'], ['linked', 'Linked'], ['unlinked', 'Not linked']]);
    choose('post', 'linked');
    expect(shown()).toEqual([ALPHA]);                       // the one with a post record
    expect(chip('post').textContent).toBe('EroScripts post: Linked');
    expect(badge().textContent).toBe('1');
    choose('post', 'unlinked');
    expect(shown()).not.toContain(ALPHA);
    expect(shown().length).toBe(ALL.length - 1);
    lib._clearAllFilters();
    expect(selectOf('post').value).toBe('any');
    expect(chipKeys()).toEqual([]);
  });

  it('"Tagged": with tags or without any (Xai 8), as the tag index has them', async () => {
    await boot({ tab: 'all' });
    openFilters();
    choose('tagged', 'untagged');
    const untagged = shown();
    expect(untagged).not.toContain(ALPHA);
    expect(untagged).not.toContain(CHARLIE);
    expect(untagged).toContain(DELTA);
    expect(chip('tagged').textContent).toBe('Without tags');
    choose('tagged', 'tagged');
    expect(shown().sort()).toEqual([...lib._tagIndexMemo().get().index.keys()].filter((k) => ALL.includes(k)).sort());
    chip('tagged').click();
    expect(selectOf('tagged').value).toBe('any');
    expect(shown().length).toBe(ALL.length);
  });

  it('a video whose post names another script is not linked', async () => {
    await boot({ tab: 'all' });
    const tags = ds.get('library.scriptTags');
    ds.set('library.scriptTags', { ...tags, [ALPHA]: { ...tags[ALPHA], scriptPath: 'C:/elsewhere/Other.funscript' } });
    openFilters();
    choose('post', 'linked');
    expect(shown()).toEqual([]);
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
    choose('post', 'unlinked');
    choose('tagged', 'untagged');
    expect(setSetting).not.toHaveBeenCalled();
    const fresh = new Library({ settings: ds });
    expect(fresh._tagChips()).toEqual([]);
    expect(fresh._postTaggedChips()).toEqual([]);
  });

  it('Clear filters (the filtered-to-nothing state) clears the tags and empties their boxes', async () => {
    await boot({ tab: 'all' });
    openFilters();
    tick('tag:device:osr2');
    tick('tag:content:cosplay');
    expect(shown()).toEqual([]);
    const cta = container.querySelector('.library__grid .library__empty-btn');
    expect(cta.textContent).toBe(EN.library.emptyFilteredCta);
    cta.click();
    expect(chipKeys()).toEqual([]);
    expect(isOn('tag:device:osr2')).toBe(false);
    expect(includeBox().tags).toEqual([]);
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
    // The boxes read the index as it is now, so their counts follow at once.
    expect(lib._tagIndexMemo().get().counts.get('content:pov').count).toBe(3);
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
describe('the Device speed filter', () => {  async function bootWithShares() {
    await boot();
    const byPath = new Map(lib._videos.map((v) => [v.path, v]));
    // Alpha: slow; Bravo: 40% of moving time over Handy 2's top, 2% over the Pro's; Echo A: not known yet.
    byPath.get(ALPHA).overCap = { 320: 0, 360: 0, 364: 0, 640: 0 };
    byPath.get(BRAVO).overCap = { 320: 400, 360: 20, 364: 10, 640: 0 };
    lib._fetchSpeedSharesInBackground = async () => {};
    openFilters();
  }

  it('off by default, its other fields not shown; picking a device shows them and keeps the scripts it can play', async () => {
    await bootWithShares();
    expect(selectOf('device').value).toBe('');
    // The v0.12.0 design review: they sat there disabled before.
    expect(fieldOf('show').hidden).toBe(true);
    expect(fieldOf('percent').hidden).toBe(true);
    expect(pop().querySelector('.library__speedfit-hint').hidden).toBe(true);
    choose('device', 'handy2');
    expect(shown()).toEqual([ALPHA]);
    expect(chip('speed-fit').textContent).toBe('Fits Handy 2');
    expect(container.querySelector('#library-filters-badge').textContent).toBe('1');
    expect(fieldOf('show').hidden).toBe(false);
    expect(fieldOf('percent').hidden).toBe(false);
    expect(pop().querySelector('.library__speedfit-hint').hidden).toBe(false);
    expect(selectOf('device').classList.contains('es-tool__select--set')).toBe(true);
  });

  it('too fast, the Pro, and the percent; the chip’s × and Clear filters turn it off', async () => {
    await bootWithShares();
    choose('device', 'handy2');
    choose('show', 'tooFast');
    expect(shown()).toEqual([BRAVO]);
    expect(chip('speed-fit').textContent).toBe('Too fast for Handy 2');
    choose('device', 'handy2Pro');
    expect(shown()).toEqual([]);                      // 2% over the Pro is within 5%
    const pct = pop().querySelector('.library__speedfit-percent-input');
    pct.value = '1';
    pct.dispatchEvent(new Event('change', { bubbles: true }));
    expect(shown()).toEqual([BRAVO]);
    chip('speed-fit').querySelector('button, .filter-chip__close')?.click?.();
    if (chip('speed-fit')) chip('speed-fit').click();
    expect(chip('speed-fit')).toBeUndefined();
    expect(shown().length).toBe(ALL.length);
    choose('device', 'handy1');
    lib._clearAllFilters();
    expect(lib._speedFitState().device).toBeNull();
    expect(selectOf('device').value).toBe('');
    expect(fieldOf('show').hidden).toBe(true);
  });

  it('the overclocked Pro has a translated name', async () => {
    await bootWithShares();
    const labels = optionsOf('device').map((o) => o[1]);
    // The off choice says "All", as every other field's does (v0.12.0 design review).
    expect(labels).toEqual(['All', 'Handy 2', 'Handy 2 Pro', 'Handy 1', 'Handy 2 Pro (overclocked)']);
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
      choose('device', 'handy2');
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
  // A row's actions are in its ⋮ menu (the v0.12.0 design review): open it, choose the item.
  const menuItemOf = (key, label) => {
    rowOf(key).querySelector('.row-menu-btn').click();
    return [...rowOf(key).querySelectorAll('.row-menu__item')].find((b) => b.textContent === label);
  };
  const choose = (key, label) => menuItemOf(key, label).click();
  const showTab = (id) => tm().querySelector(`#tag-manager-tab-${id}`).click();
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
    choose('content:pov', EN.library.tagManagerRename);
    expect(await until(() => !!topPanel()?.querySelector('.modal-input'))).toBe(true);
    topPanel().querySelector('.modal-input').value = 'Point of view';
    topPanel().querySelector('.modal-btn--primary').click();
    expect(await until(() => !!rowOf('content:point-of-view'))).toBe(true);
    expect(ds.get('library.tagSettings').aliases).toEqual({ pov: 'Point of view' });
    expect(rowOf('content:pov')).toBeNull();
    expect(rowOf('content:point-of-view').querySelector('.tag-manager__count').textContent).toBe('2 videos');
    // The name as typed, and the focus on that row's ⋮ (it fell to <body>
    // when the list was drawn again: manual test 2026-12-04).
    expect(rowOf('content:point-of-view').querySelector('.tag-manager__name').textContent).toBe('Point of view');
    expect(await until(() => document.activeElement === rowOf('content:point-of-view')?.querySelector('.row-menu-btn'))).toBe(true);
    // The filter reads the renamed key.
    expect(lib._tagIndexMemo().get().index.get(ALPHA).map((t) => t.key)).toContain('content:point-of-view');
    showTab('aliases');
    tm().querySelector('.tag-manager__alias[data-alias-from="pov"] .tag-manager__alias-off').click();
    expect(await until(() => !!rowOf('content:pov'))).toBe(true);
    expect(ds.get('library.tagSettings').aliases).toEqual({});
  });

  it('Merge into… joins two tags (one row, the videos of both); its Undo splits them again', async () => {
    await boot();
    await openManager();
    choose('content:cosplay', EN.library.tagManagerMerge);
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
    choose('vr:non-vr', EN.library.tagManagerHide);
    expect(await until(() => !rowOf('vr:non-vr'))).toBe(true);
    expect(ds.get('library.tagSettings').hidden).toEqual(['vr:non-vr']);
    showTab('hidden');
    tm().querySelector('.tag-manager__hidden[data-tag-key="vr:non-vr"] .tag-manager__show').click();
    expect(await until(() => !!rowOf('vr:non-vr'))).toBe(true);
    showTab('tags');

    choose('content:cosplay', EN.library.tagManagerGroup);
    expect(await until(() => !!topPanel()?.querySelector('.modal-list-item[data-id="display"]'))).toBe(true);
    topPanel().querySelector('.modal-list-item[data-id="display"]').click();
    expect(await until(() => !!rowOf('display:cosplay'))).toBe(true);
    expect(ds.get('library.tagSettings').facetOverrides).toEqual({ cosplay: 'display' });
  });
});

describe('the tag manager: tabs and the ⋮ menu (the v0.12.0 design review)', () => {
  const tm = () => [...document.querySelectorAll('.tag-manager')].find((p) => !p.classList.contains('tag-manager--pick'));
  const rowOf = (key) => tm()?.querySelector(`.tag-manager__row[data-tag-key="${key}"]`);
  async function openIt() {
    openFilters();
    tagsSection().querySelector('.library__tag-manage').click();
    for (let i = 0; i < 30 && !tm(); i++) await flush();
  }

  it('three tabs in the canonical strip, counts on them, one panel on screen, arrows move along', async () => {
    await boot();
    ds.set('library.tagSettings', { aliases: { pov: 'Point of view' }, hidden: ['vr:non-vr', 'content:old'], facetOverrides: {} });
    await openIt();
    const tabs = [...tm().querySelectorAll('.dialog-tabs [role="tab"]')];
    expect(tabs.map((b) => b.dataset.tab)).toEqual(['tags', 'aliases', 'hidden']);
    expect(tm().querySelector('.dialog-tabs').getAttribute('role')).toBe('tablist');
    const count = (id) => tm().querySelector(`#tag-manager-tab-${id} .dialog-tab__count`).textContent;
    expect([count('aliases'), count('hidden')]).toEqual(['1', '2']);
    expect(Number(count('tags'))).toBe(tm().querySelectorAll('.tag-manager__row').length);
    const panel = (id) => tm().querySelector(`#tag-manager-panel-${id}`);
    expect([panel('tags').hidden, panel('aliases').hidden, panel('hidden').hidden]).toEqual([false, true, true]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    tabs[0].focus();
    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(tabs[1]);
    expect([panel('tags').hidden, panel('aliases').hidden]).toEqual([true, false]);
    tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(panel('hidden').hidden).toBe(false);
    // One scroll area, no list scrolling on its own.
    expect(tm().querySelectorAll('.tag-manager__scroll')).toHaveLength(1);
  });

  it('each row has one ⋮ (no pill buttons); its menu: arrows move, Escape closes the menu and not the dialog', async () => {
    await boot();
    await openIt();
    const row = rowOf('content:pov');
    expect(row.querySelectorAll('.modal-btn')).toHaveLength(0);
    const btn = row.querySelector('.row-menu-btn');
    expect(btn.getAttribute('aria-haspopup')).toBe('menu');
    expect(btn.getAttribute('aria-label')).toBe(EN.library.tagManagerRowMenu.replace('{tag}', row.querySelector('.tag-manager__name').textContent));
    btn.click();
    const menu = row.querySelector('.row-menu[role="menu"]');
    expect(menu).toBeTruthy();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    expect(items.map((b) => b.textContent)).toEqual([EN.library.tagManagerRename, EN.library.tagManagerMerge, EN.library.tagManagerGroup, EN.library.tagManagerHide]);
    expect(document.activeElement).toBe(items[0]);
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(items[1]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    for (let i = 0; i < 5; i++) await flush();
    expect(row.querySelector('.row-menu')).toBeNull();
    expect(tm()).toBeTruthy();                       // the dialog stays
    expect(document.activeElement).toBe(btn);        // back on the ⋮
    btn.click();
    btn.click();                                    // the same ⋮ again: shut
    expect(row.querySelector('.row-menu')).toBeNull();
  });

  it('a name has no Group… (names keep their own groups)', async () => {
    await boot();
    ds.set('library.userTags', { ...ds.get('library.userTags'), [ALPHA]: ['performer:Ann Lee'] });
    await openIt();
    const row = rowOf('performer:ann-lee');
    row.querySelector('.row-menu-btn').click();
    expect([...row.querySelectorAll('.row-menu__item')].map((b) => b.textContent)).not.toContain(EN.library.tagManagerGroup);
  });

  it('an empty tab says so', async () => {
    await boot();
    ds.set('library.tagSettings', { aliases: {}, hidden: [], facetOverrides: {} });
    await openIt();
    expect(tm().querySelector('#tag-manager-panel-aliases .tag-manager__empty').textContent).toBe(EN.library.tagManagerAliasesNone);
    expect(tm().querySelector('#tag-manager-panel-hidden .tag-manager__empty').textContent).toBe(EN.library.tagManagerHiddenNone);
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
    // cosplay: Charlie's own tag only. non-vr: from Alpha's post. In each
    // row's ⋮ menu; Remove from all is marked as the destructive item.
    const items = (key) => {
      row(key).querySelector('.row-menu-btn').click();
      const list = [...row(key).querySelectorAll('.row-menu__item')];
      return list;
    };
    const cosplay = items('content:cosplay');
    expect(cosplay.map((b) => b.textContent)).toContain(EN.library.tagManagerRemoveAll);
    expect(cosplay.map((b) => b.textContent)).not.toContain(EN.library.tagManagerHide);
    expect(cosplay.find((b) => b.textContent === EN.library.tagManagerRemoveAll).classList.contains('row-menu__item--danger')).toBe(true);
    expect(items('vr:non-vr').map((b) => b.textContent)).toContain(EN.library.tagManagerHide);
    items('content:cosplay').find((b) => b.textContent === EN.library.tagManagerRemoveAll).click();
    for (let i = 0; i < 20 && row('content:cosplay'); i++) await flush();
    expect(row('content:cosplay')).toBeNull();
    expect(ds.get('library.userTags')[CHARLIE]).toEqual(['the handy']);
    [...document.querySelectorAll('#toast-container .update-toast__btn')].at(-1).click();
    for (let i = 0; i < 20 && !row('content:cosplay'); i++) await flush();
    expect(ds.get('library.userTags')[CHARLIE]).toEqual(['the handy', 'cosplay']);
  });
});
