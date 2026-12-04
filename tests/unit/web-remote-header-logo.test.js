// The REAL phone SPA (index.html + app.js) with the desktop on Holiday
// (2026-12-03): the page takes the desktop's style, and the header is the
// FunSync logo in the library and the view's name elsewhere. Only the
// WebSocket sync client is a fake.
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
const VIDEO = {
  id: 'v1', name: 'Alpha Scene', path: `${SOURCE}\\Alpha Scene.mp4`, hasFunscript: true, hasSubtitle: false,
  duration: 8, avgSpeed: 100, maxSpeed: 200, dateAdded: 0, sourceName: 'Library',
  streamUrl: '/api/media/stream/v1', scriptUrl: '/api/media/script/v1', subtitleUrl: null,
  thumbUrl: '/api/media/thumb/v1', variants: [], manualVRType: null,
};

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}
async function fakeFetch(input) {
  const p = String(input?.url ?? input).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  if (p === '/api/remote/locale') return json({ locale: 'en', theme: 'dark', style: 'holiday', snow: true });
  if (p === '/locales/en.json') return json(EN);
  if (p === '/api/remote/videos') return json({ videos: [structuredClone(VIDEO)] });
  if (p === '/api/remote/sources') return json({ sources: [{ id: 's1', name: 'Library', path: SOURCE }] });
  if (p === '/api/remote/collections') return json({ collections: [] });
  if (p === '/api/remote/playlists') return json({ playlists: [] });
  if (p === '/api/remote/categories') return json({ categories: [] });
  if (p.startsWith('/api/media/script/')) return json({ actions: [{ at: 0, pos: 0 }, { at: 1000, pos: 100 }] });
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
  const html = fs.readFileSync('backend/web-remote/index.html', 'utf8');
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  document.documentElement.setAttribute('data-style', 'modern');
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
});

afterAll(() => {
  vi.restoreAllMocks();
  delete globalThis.fetch;
  localStorage.clear();
});

const title = () => document.getElementById('title');

describe('the phone with the desktop on Holiday', () => {
  it('takes the desktop\'s style, and the library header is the logo', async () => {
    expect(await waitFor(() => document.documentElement.dataset.season === 'holiday'
      && document.querySelectorAll('#mainContent .card').length === 1)).toBe(true);
    expect(document.documentElement.dataset.style).toBe('modern');
    expect(document.querySelector('.holiday-snow')).not.toBe(null);
    const logo = title().querySelector('.header__logo');
    expect(logo).not.toBe(null);
    expect(logo.getAttribute('role')).toBe('img');
    expect(logo.getAttribute('aria-label')).toBe('FunSync');
    expect(title().classList.contains('header__title--logo')).toBe(true);
    expect(title().textContent).toBe('');
  });

  it('a video\'s page names the video, with no logo; back in the library the logo returns', async () => {
    window.location.hash = 'play/v1';
    expect(await waitFor(() => title().textContent === 'Alpha Scene')).toBe(true);
    expect(title().querySelector('.header__logo')).toBe(null);
    expect(title().classList.contains('header__title--logo')).toBe(false);
    window.location.hash = '';
    expect(await waitFor(() => !!title().querySelector('.header__logo'))).toBe(true);
    expect(title().classList.contains('header__title--logo')).toBe(true);
  });
});
