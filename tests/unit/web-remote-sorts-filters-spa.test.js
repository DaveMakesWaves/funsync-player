// The phone's new sorts and filters (2026-12-10), on the page: the REAL phone
// SPA (index.html + app.js) with the REAL English bundle, /api/remote/videos
// answering what the backend sends for each video (playCount, addedAt,
// updatedAt, hasPost, overCap; backend routes/remote.py list_videos), and
// /api/remote/speed-shares recording the ask. Only the WebSocket sync client
// is a fake. What is asserted is what the phone draws: the card order, the
// cards that stay, the chips and the badge.
//
//   Most Played, Added to Library, Last updated (Recently Updated): the
//     desktop's sorts (Xai, Dave 2026-12-10), the recorded time else the file's.
//   EroScripts post, Tagged, Device speed: the desktop's Filters (Xai's
//     requests 7 and 8, forum #486), session-only.
//
// jsdom (no docblock): app.js queries the DOM at import.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';

vi.mock('../../backend/web-remote/remote-sync.js', () => ({
  RemoteSyncClient: class {
    constructor(opts) { this.opts = opts; }
    start() {}
    stop() {}
  },
}));

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const SOURCE = 'C:\\Users\\sandboxuser\\funsync-sandbox\\library';
const DAY = 86400000;
const video = (id, name, extra = {}) => ({
  id, name, path: `${SOURCE}\\${name}.mp4`,
  hasFunscript: true, hasSubtitle: false, duration: 60, avgSpeed: 100, maxSpeed: 200, dateAdded: 1000 * DAY,
  sourceName: 'Library', streamUrl: `/api/media/stream/${id}`, scriptUrl: `/api/media/script/${id}`,
  subtitleUrl: null, thumbUrl: `/api/media/thumb/${id}`, variants: [], manualVRType: null,
  playCount: 0, addedAt: 0, updatedAt: 0, hasPost: false, overCap: null, ...extra,
});
// Alpha: played 9 times, added long ago, untouched since, linked, gentle.
// Bravo: added most recently, never played, fast for a Handy 2.
// Charlie: no recorded dates (file date only), played twice, tagged.
// Delta: no script.
const VIDEOS = [
  video('a', 'Alpha Scene', { playCount: 9, addedAt: 100 * DAY, updatedAt: 100 * DAY, hasPost: true, overCap: { 320: 10, 360: 5, 364: 4, 640: 0 } }),
  video('b', 'Bravo Scene', { addedAt: 3000 * DAY, updatedAt: 3000 * DAY, overCap: { 320: 400, 360: 300, 364: 290, 640: 20 } }),
  video('c', 'Charlie Clip', { playCount: 2, dateAdded: 2000 * DAY }),
  video('d', 'Delta Clip', { hasFunscript: false, scriptUrl: null, dateAdded: 50 * DAY, updatedAt: 4000 * DAY }),
];
const TAGS = { videoTags: { [VIDEOS[2].path]: ['content:pov'] }, tags: [{ key: 'content:pov', facet: 'content', label: 'pov', count: 1 }] };

let sharesAsked = 0;
let videosAnswer = () => structuredClone(VIDEOS);
function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}
async function fakeFetch(input, init = {}) {
  const p = String(input?.url ?? input).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  if (p === '/api/remote/locale') return json({ locale: 'en', theme: 'dark' });
  if (p === '/locales/en.json') return json(EN);
  if (p === '/api/remote/videos') return json({ videos: videosAnswer() });
  if (p === '/api/remote/sources') return json({ sources: [{ id: 's1', name: 'Library', path: SOURCE }] });
  if (p === '/api/remote/collections') return json({ collections: [] });
  if (p === '/api/remote/playlists') return json({ playlists: [] });
  if (p === '/api/remote/categories') return json({ categories: [] });
  if (p === '/api/remote/tags') return json(structuredClone(TAGS));
  if (p === '/api/remote/speed-shares' && init.method === 'POST') { sharesAsked += 1; return json({ queued: 0, running: false }); }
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
const showsOnly = (names) => waitFor(() => titles().join('|') === names.join('|'));
const chips = () => [...document.querySelectorAll('#filterChips .filter-chip')].map((c) => c.textContent);
const radio = (name, value) => document.querySelector(`input[type="radio"][name="${name}"][value="${value}"]`);
function pick(name, value) {
  const r = radio(name, value);
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
}
function sortBy(field, dir) {
  const row = radio('sort', field).closest('.sheet__option');
  pick('sort', field);
  const arrow = row.querySelector(`.sheet__option-dir[data-dir="${dir}"]`);
  arrow.click();
}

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

describe('the phone\u2019s new sorts', () => {
  it('the sort sheet offers them with the desktop\u2019s words', () => {
    const label = (f) => radio('sort', f).closest('.sheet__option').querySelector('.sheet__option-label').textContent;
    expect(label('addedAt')).toBe(EN.webRemote.sortSheet.addedAtDesc);
    expect(label('updatedAt')).toBe(EN.webRemote.sortSheet.updatedAtDesc);
    expect(label('playCount')).toBe(EN.webRemote.sortSheet.playCountDesc);
    expect(label('dateAdded')).toBe('Recently Added');          // the v0.12.0 words, kept (Dave 2026-12-10)
    expect(label('addedAt')).toBe('Added to Library New-Old');
  });

  it('Most Played: most first; never played last, A-Z among them', async () => {
    sortBy('playCount', 'desc');
    expect(await showsOnly(['Alpha Scene', 'Charlie Clip', 'Bravo Scene', 'Delta Clip'])).toBe(true);
  });

  it('Recently Added: the recorded first-seen time, else the file\u2019s date', async () => {
    sortBy('addedAt', 'desc');
    // Bravo 3000, Charlie (file) 2000, Alpha 100, Delta (file) 50
    expect(await showsOnly(['Bravo Scene', 'Charlie Clip', 'Alpha Scene', 'Delta Clip'])).toBe(true);
    sortBy('addedAt', 'asc');
    expect(await showsOnly(['Delta Clip', 'Alpha Scene', 'Charlie Clip', 'Bravo Scene'])).toBe(true);
  });

  it('Recently Updated: the newest change, else the file\u2019s date', async () => {
    sortBy('updatedAt', 'desc');
    // Delta 4000, Bravo 3000, Charlie (file) 2000, Alpha 100
    expect(await showsOnly(['Delta Clip', 'Bravo Scene', 'Charlie Clip', 'Alpha Scene'])).toBe(true);
  });
});

describe('the phone\u2019s new filters', () => {
  it('EroScripts post: linked, then not linked; a chip and the badge', async () => {
    sortBy('name', 'asc');
    document.getElementById('filtersBtn').click();
    pick('post', 'linked');
    expect(await showsOnly(['Alpha Scene'])).toBe(true);
    expect(chips()).toContain(EN.webRemote.filterSheet.postLinked);
    expect(document.getElementById('filtersBadge').textContent).toBe('1');
    pick('post', 'unlinked');
    expect(await showsOnly(['Bravo Scene', 'Charlie Clip', 'Delta Clip'])).toBe(true);
    pick('post', 'any');
    expect(await showsOnly(['Alpha Scene', 'Bravo Scene', 'Charlie Clip', 'Delta Clip'])).toBe(true);
  });

  it('Tagged: with tags, then without (the desktop\u2019s tag slice)', async () => {
    pick('tagged', 'tagged');
    expect(await showsOnly(['Charlie Clip'])).toBe(true);
    pick('tagged', 'untagged');
    expect(await showsOnly(['Alpha Scene', 'Bravo Scene', 'Delta Clip'])).toBe(true);
    pick('tagged', 'any');
  });

  it('Device speed: picking a device asks for the shares and shows its more rows', async () => {
    const more = () => [...document.querySelectorAll('[data-speed-fit-more]')].every((el) => !el.hidden);
    expect(more()).toBe(false);
    expect(document.querySelector('[data-speed-device="handy2ProOverclocked"]').textContent).toBe('Handy 2 Pro (overclocked)');
    pick('speedDevice', 'handy2');
    expect(await waitFor(() => sharesAsked === 1)).toBe(true);
    expect(more()).toBe(true);
    // Fits a Handy 2 at 5 %: Alpha (1 %); Bravo is 40 %; Charlie has no shares yet; Delta no script.
    expect(await showsOnly(['Alpha Scene'])).toBe(true);
    expect(chips()).toContain('Fits Handy 2');
    pick('speedShow', 'tooFast');
    expect(await showsOnly(['Bravo Scene'])).toBe(true);
    expect(chips()).toContain('Too fast for Handy 2');
  });

  it('the percent: 50 % lets Bravo fit too; it is a whole number 0-100', async () => {
    pick('speedShow', 'fits');
    const pct = document.getElementById('speedFitPercent');
    pct.value = '50';
    pct.dispatchEvent(new Event('change', { bubbles: true }));
    expect(await showsOnly(['Alpha Scene', 'Bravo Scene'])).toBe(true);
    pct.value = '250';
    pct.dispatchEvent(new Event('change', { bubbles: true }));
    expect(pct.value).toBe('100');
  });

  it('a script\u2019s shares arriving later join the list (the phone fetches them again)', async () => {
    videosAnswer = () => structuredClone(VIDEOS).map((v) => (v.id === 'c' ? { ...v, overCap: { 320: 0, 360: 0, 364: 0, 640: 0 } } : v));
    expect(await waitFor(() => titles().includes('Charlie Clip'), 8000)).toBe(true);
  }, 12000);

  it('removing the chip clears the filter and hides its rows again', async () => {
    const chip = [...document.querySelectorAll('#filterChips .filter-chip')].find((c) => c.textContent.startsWith('Fits'));
    chip.click();
    expect(await showsOnly(['Alpha Scene', 'Bravo Scene', 'Charlie Clip', 'Delta Clip'])).toBe(true);
    expect([...document.querySelectorAll('[data-speed-fit-more]')].some((el) => !el.hidden)).toBe(false);
    expect(radio('speedDevice', 'any').checked).toBe(true);
  });

  it('none of the three is remembered (session-only, as on the desktop)', () => {
    const stored = JSON.parse(localStorage.getItem('funsync.remote.ui') || '{}');
    expect(stored).not.toHaveProperty('post');
    expect(stored).not.toHaveProperty('tagged');
    expect(stored).not.toHaveProperty('speedDevice');
  });
});
