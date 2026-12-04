// Eroto, forum #477 (2026-12-03): Avg Speed Slow-Fast took picking Fast-Slow,
// reopening the menu and tapping it again; "I'd like it if I could just open
// the menu and tap the down arrow ... Ideally with a box or something around
// the arrow". The REAL phone SPA (index.html + app.js): each sort row's arrow
// is a button for that field's other direction, in one tap, and the list
// follows. Only the WebSocket sync client is a fake.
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
const video = (id, name, avgSpeed) => ({
  id, name, path: `${SOURCE}\\${name}.mp4`, hasFunscript: true, hasSubtitle: false,
  duration: 8, avgSpeed, maxSpeed: avgSpeed * 2, dateAdded: 0, sourceName: 'Library',
  streamUrl: `/api/media/stream/${id}`, scriptUrl: `/api/media/script/${id}`, subtitleUrl: null,
  thumbUrl: `/api/media/thumb/${id}`, variants: [], manualVRType: null,
});
const VIDEOS = [video('m', 'Medium', 200), video('f', 'Fast', 300), video('s', 'Slow', 100)];

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}
async function fakeFetch(input) {
  const p = String(input?.url ?? input).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  if (p === '/api/remote/locale') return json({ locale: 'en', theme: 'dark' });
  if (p === '/locales/en.json') return json(EN);
  if (p === '/api/remote/videos') return json({ videos: structuredClone(VIDEOS) });
  if (p === '/api/remote/sources') return json({ sources: [{ id: 's1', name: 'Library', path: SOURCE }] });
  if (p === '/api/remote/collections') return json({ collections: [] });
  if (p === '/api/remote/playlists') return json({ playlists: [] });
  if (p === '/api/remote/categories') return json({ categories: [] });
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

beforeAll(async () => {
  localStorage.clear();
  localStorage.setItem('funsync.remote.ui', JSON.stringify({ tab: 'all', sort: 'name:asc' }));
  const html = fs.readFileSync('backend/web-remote/index.html', 'utf8');
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  window.matchMedia = window.matchMedia || ((q) => ({
    matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  globalThis.fetch = vi.fn(fakeFetch);
  await import('../../backend/web-remote/app.js');
  window.dispatchEvent(new Event('load'));
});

afterAll(() => {
  vi.restoreAllMocks();
  delete globalThis.fetch;
  localStorage.clear();
});

const titles = () => [...document.querySelectorAll('#mainContent .card__title')].map((el) => el.textContent.trim());
const row = (field) => document.querySelector(`#sortSheet input[name="sort"][value="${field}"]`).closest('.sheet__option');
const arrow = (field) => row(field).querySelector('.sheet__option-arrow');
const label = (field) => row(field).querySelector('.sheet__option-label').textContent;
const sheet = () => document.getElementById('sortSheet');
const saved = () => JSON.parse(localStorage.getItem('funsync.remote.ui'));
const tap = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

describe('the phone\'s sort arrows (forum #477)', () => {
  it('another row\'s arrow sorts by that field the other way round, in one tap, and closes the sheet', async () => {
    expect(await waitFor(() => titles().length === 3)).toBe(true);
    expect(titles()).toEqual(['Fast', 'Medium', 'Slow']);           // Name A-Z
    document.getElementById('sortBtn').click();
    expect(sheet().hidden).toBe(false);
    expect(label('avgSpeed')).toBe('Avg Speed Fast-Slow');
    expect(arrow('avgSpeed').tagName).toBe('BUTTON');
    expect(arrow('avgSpeed').getAttribute('aria-label')).toMatch(/Slow-Fast/);

    tap(arrow('avgSpeed'));
    expect(saved().sort).toBe('avgSpeed:asc');
    expect(sheet().hidden).toBe(true);
    expect(row('avgSpeed').querySelector('input').checked).toBe(true);
    expect(label('avgSpeed')).toBe('Avg Speed Slow-Fast');
    expect(await waitFor(() => titles().join() === 'Slow,Medium,Fast')).toBe(true);
  });

  it('the chosen row\'s arrow flips it once, and the sheet stays open', async () => {
    document.getElementById('sortBtn').click();
    tap(arrow('avgSpeed'));
    expect(saved().sort).toBe('avgSpeed:desc');
    expect(saved().sortDirs.avgSpeed).toBe('desc');
    expect(sheet().hidden).toBe(false);
    expect(await waitFor(() => titles().join() === 'Fast,Medium,Slow')).toBe(true);
  });

  it('the row itself still works as before (picking a field)', async () => {
    const nameRadio = row('name').querySelector('input');
    nameRadio.click();
    expect(saved().sort).toBe('name:asc');
    expect(sheet().hidden).toBe(true);
  });
});
