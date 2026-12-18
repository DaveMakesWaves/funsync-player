// Forum #486 (Dave 2026-12-04: search matching tags is an opt-in setting,
// "Search also finds tags"). The REAL phone SPA with the desktop's switch ON
// (/api/remote/locale says searchTags: true): a tag label finds its videos,
// a name still ranks first, and with no tags loaded the search still works.
// The OFF case (the default) stays pinned in web-remote-tag-filter-spa.test.js
// ("search does not match tags").
//
// jsdom (no docblock): app.js queries the DOM at import.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import { addTagContext, buildContextMapFromGroupings } from '../../backend/web-remote/search-context.js';

vi.mock('../../backend/web-remote/remote-sync.js', () => ({
  RemoteSyncClient: class {
    constructor(opts) { this.opts = opts; }
    start() {}
    stop() {}
  },
}));

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const SOURCE = 'C:\\Users\\sandboxuser\\funsync-sandbox\\library';
const video = (id, name) => ({
  id, name, path: `${SOURCE}\\${name}.mp4`,
  hasFunscript: true, hasSubtitle: false, duration: 60, avgSpeed: 100, maxSpeed: 200, dateAdded: 0,
  sourceName: 'Library', streamUrl: `/api/media/stream/${id}`, scriptUrl: `/api/media/script/${id}`,
  subtitleUrl: null, thumbUrl: `/api/media/thumb/${id}`, variants: [], manualVRType: null,
});
const VIDEOS = [video('a', 'Alpha Scene'), video('b', 'Bravo Scene'), video('c', 'Charlie Clip'), video('e', 'Echo POV Night')];
const P = Object.fromEntries(VIDEOS.map((v) => [v.id, v.path]));
const TAGS = {
  videoTags: {
    [P.a]: ['device:the-handy', 'content:pov'],
    [P.c]: ['content:cosplay'],
  },
  tags: [
    { key: 'device:the-handy', facet: 'device', label: 'the handy', count: 1 },
    { key: 'content:pov', facet: 'content', label: 'pov', count: 1 },
    { key: 'content:cosplay', facet: 'content', label: 'cosplay', count: 1 },
  ],
};

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}
let tagFetches = 0;
// The desktop's setting as /api/remote/locale says it now (the refresh test flips it).
let desktopSearchTags = true;
// ms the desktop takes to answer the setting (the late-paint test slows it).
let localeDelayMs = 0;
async function fakeFetch(input) {
  const p = String(input?.url ?? input).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  if (p === '/api/remote/locale') {
    const answer = desktopSearchTags;
    if (localeDelayMs) await new Promise((r) => setTimeout(r, localeDelayMs));
    return json({ locale: 'en', theme: 'dark', searchTags: answer });
  }
  if (p === '/locales/en.json') return json(EN);
  if (p === '/api/remote/videos') return json({ videos: structuredClone(VIDEOS) });
  if (p === '/api/remote/sources') return json({ sources: [{ id: 's1', name: 'Library', path: SOURCE }] });
  if (p === '/api/remote/collections') return json({ collections: [] });
  if (p === '/api/remote/playlists') return json({ playlists: [] });
  if (p === '/api/remote/categories') return json({ categories: [] });
  if (p === '/api/remote/tags') { tagFetches += 1; return json(structuredClone(TAGS)); }
  return json({ detail: 'not found' }, 404);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(20);
  }
  return cond();
}
const titles = () => [...document.querySelectorAll('#mainContent .card__title')].map((el) => el.textContent);
const search = (text) => {
  const input = document.getElementById('searchInput');
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

beforeAll(async () => {
  localStorage.clear();
  const html = fs.readFileSync('backend/web-remote/index.html', 'utf8');
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  window.matchMedia = window.matchMedia || ((q) => ({
    matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  window.HTMLMediaElement.prototype.load = function load() {};
  window.HTMLMediaElement.prototype.play = function play() { return Promise.resolve(); };
  window.HTMLMediaElement.prototype.pause = function pause() {};
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  globalThis.fetch = vi.fn(fakeFetch);
  await import('../../backend/web-remote/app.js');
  window.dispatchEvent(new Event('load'));
  await waitFor(() => titles().length === 4);
});

afterAll(() => {
  vi.restoreAllMocks();
  delete globalThis.fetch;
  localStorage.clear();
});

describe('the phone\u2019s search with "Search also finds tags" on (#486)', () => {
  it('a tag label finds its videos (the slice is fetched for it)', async () => {
    search('cosplay');
    expect(await waitFor(() => titles().join('|') === 'Charlie Clip')).toBe(true);
    expect(tagFetches).toBeGreaterThan(0);
    search('the handy');
    expect(await waitFor(() => titles().join('|') === 'Alpha Scene')).toBe(true);
  });

  it('a name still ranks first: "pov" puts the video NAMED pov before the one tagged pov', async () => {
    search('pov');
    expect(await waitFor(() => titles().length === 2)).toBe(true);
    expect(titles()).toEqual(['Echo POV Night', 'Alpha Scene']);
    document.getElementById('searchClear').click();
    expect(await waitFor(() => titles().length === 4)).toBe(true);
  });

  // Manual test 2026-12-04: read only at load, so a phone left open kept the
  // desktop's old setting. Coming back to the front reads it again.
  it('follows the desktop setting when the phone comes back to the front', async () => {
    search('cosplay');
    expect(await waitFor(() => titles().join('|') === 'Charlie Clip')).toBe(true);
    const { remoteSearchTags } = await import('../../backend/web-remote/i18n.js');
    expect(remoteSearchTags()).toBe(true);
    desktopSearchTags = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await waitFor(() => remoteSearchTags() === false)).toBe(true);
    // The return's own reload settles: waited for, not a fixed 400 ms, which
    // a loaded machine overran (FLAKY-TESTS #11, 2026-12-18: [] for Charlie
    // Clip in a full CRLF run).
    expect(await waitFor(() => titles().length === 0, 8000)).toBe(true);
    desktopSearchTags = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await waitFor(() => remoteSearchTags() === true)).toBe(true);
    expect(await waitFor(() => titles().join('|') === 'Charlie Clip', 8000)).toBe(true);
    await sleep(50);                         // and it stays: no late reload puts the old answer back
    expect(titles()).toEqual(['Charlie Clip']);
    document.getElementById('searchClear').click();
    expect(await waitFor(() => titles().length === 4)).toBe(true);
  }, 30000);
});

// FLAKY-TESTS #11 (2026-12-18, a full CRLF run): back at the front, two
// redraws race. The library reload's starts at once, reads the search with
// the OLD setting, then waits out the skeleton's 200 ms; the setting's own
// redraw lands inside that wait with the new answer, and the old one was
// painted over it. A newer redraw now wins.
describe('back at the front, the redraw with the new setting is the one that stays', () => {
  it('the setting arriving inside the reload’s skeleton wait: its answer is not painted over', async () => {
    const { remoteSearchTags } = await import('../../backend/web-remote/i18n.js');
    search('cosplay');
    expect(await waitFor(() => titles().join('|') === 'Charlie Clip')).toBe(true);
    desktopSearchTags = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await waitFor(() => remoteSearchTags() === false)).toBe(true);
    expect(await waitFor(() => titles().length === 0, 8000)).toBe(true);
    await sleep(300);
    // The desktop answers "on" 60 ms after the return: inside the reload's dwell.
    desktopSearchTags = true;
    localeDelayMs = 60;
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      expect(await waitFor(() => remoteSearchTags() === true)).toBe(true);
      await sleep(500);                      // past every dwell
      expect(titles()).toEqual(['Charlie Clip']);
    } finally {
      localeDelayMs = 0;
      document.getElementById('searchClear').click();
      await waitFor(() => titles().length === 4);
    }
  }, 30000);
});

describe('addTagContext', () => {
  it('adds each video\u2019s labels after its groupings; an unknown key reads its value', () => {
    const map = buildContextMapFromGroupings(VIDEOS, [{ name: 'Gym', videoIds: ['a'] }], [], []);
    addTagContext(map, { [P.a]: ['content:pov', 'content:mystery'] }, TAGS.tags);
    expect(map.get(P.a)).toEqual(['Gym', 'pov', 'mystery']);
  });

  it('nothing to add, or junk: the map as it was', () => {
    const map = new Map([['x', ['Gym']]]);
    expect(addTagContext(map, null, [])).toBe(map);
    expect(addTagContext(map, { x: 'nope' }, null).get('x')).toEqual(['Gym']);
    expect(addTagContext('not a map', {}, [])).toBe('not a map');
  });
});
