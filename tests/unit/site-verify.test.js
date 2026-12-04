/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// A video page behind Cloudflare's check (Dave, 2026-11-29: "if the user gets
// redirected to a cloudflare verifyer before the page loads ... it registers
// as not working in the app ... in browser once past the cloudflare page i
// can download no problem"). electron/site-verify.js opens the page in an app
// window where YOU pass the check, then reads the page's own video link. The
// window here is a fake with Electron's lifecycle: main-frame answers through
// onHeadersReceived, then did-stop-loading; the page's HTML through
// executeJavaScript; closing it fires 'closed'.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sv = require('../../electron/site-verify.js');

const PAGE = 'https://spankbang.com/abc12/video/some+title';
const CHECK_HTML = '<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';
const VIDEO_HTML = `<html><head><title>Some title - SpankBang</title><meta property="og:title" content="Some title"></head><body><script>
  var stream_url_240p = 'https://vdownload-1.sb-cd.com/1/2/12345-240p.mp4?secure=a';
  var stream_url_720p = 'https://vdownload-1.sb-cd.com/1/2/12345-720p.mp4?secure=b';
  var stream_url_1080p = 'https://vdownload-1.sb-cd.com/1/2/12345-1080p.mp4?secure=c';
  var stream_url_4k = 'https://vdownload-1.sb-cd.com/1/2/12345-4k.mp4?secure=d';
  var stream_url_m3u8 = 'https://hls.sb-cd.com/1/2/12345.m3u8';
</script></body></html>`;

describe('reading a page', () => {
  it('the check is told by its header or its page', () => {
    expect(sv.isChallengeResponse(403, { 'cf-mitigated': ['challenge'] })).toBe(true);
    expect(sv.isChallengeResponse(403, { 'CF-Mitigated': 'challenge' })).toBe(true);
    expect(sv.isChallengeResponse(403, { server: ['cloudflare'] })).toBe(false);
    expect(sv.isChallengeHtml(CHECK_HTML)).toBe(true);
    expect(sv.isChallengeHtml(VIDEO_HTML)).toBe(false);
  });

  it("the page's own links: SpankBang's stream_url_ variables (as yt-dlp reads them), else og:video, else the ONE <video>'s sources", () => {
    const links = sv.pageVideoLinks(VIDEO_HTML, PAGE);
    expect(links.map((l) => [l.height, l.isHls])).toEqual([[240, false], [720, false], [1080, false], [2160, false], [null, true]]);
    // og:video names the page's video: it wins over a <video> tag.
    const other = sv.pageVideoLinks('<video><source src="/media/clip-480p.mp4" type="video/mp4"></video><meta property="og:video" content="https://cdn.example/clip.mp4">', 'https://example.com/v/1');
    expect(other.map((l) => l.url)).toEqual(['https://cdn.example/clip.mp4']);
    // One player with its qualities: all of them.
    const one = sv.pageVideoLinks('<video controls><source src="/v/1080.mp4" label="1080p"><source src="/v/720.mp4" label="720p"></video>', 'https://example.com/v/1');
    expect(one.map((l) => [l.url, l.height])).toEqual([['https://example.com/v/1080.mp4', 1080], ['https://example.com/v/720.mp4', 720]]);
    expect(sv.pageVideoLinks('<video src="blob:https://x/1"></video>', 'https://x/')).toEqual([]);
  });

  // Live, 2026-11-29 (the sandbox, Dave passing the check): SpankBang then
  // answered 451 "Your country requires age verification", a page of 60
  // hover previews; the first (a 10 s 320x180 clip of ANOTHER video) was
  // downloaded as the video.
  it('a page of previews gives nothing (several <video>s are other videos)', () => {
    const previews = Array.from({ length: 60 }, (_, i) => `<div class="thumb"><video muted loop preload="none"><source src="https://tbv.sb-cd.com/t/${14032628 + i}/c8/97/td.mp4" type="video/mp4"></video></div>`).join('');
    expect(sv.pageVideoLinks(`<html><title>SpankBang</title>${previews}</html>`, PAGE)).toEqual([]);
  });

  it('SpankBang without the variables: its stream key and the API answer the player gets', () => {
    expect(sv.streamKeyOf('<div id="video" data-streamkey="Xy12">')).toBe('Xy12');
    expect(sv.streamApiLinks({ '480p': ['https://c.example/480.mp4'], '1080p': [], m3u8: ['https://c.example/m.m3u8'] }, PAGE))
      .toEqual([{ url: 'https://c.example/480.mp4', height: 480, isHls: false }, { url: 'https://c.example/m.m3u8', height: null, isHls: true }]);
  });

  it('picks a file, the most lines up to 1080 (as the backend), else the smallest above, else HLS', () => {
    expect(sv.pickPageVideo(sv.pageVideoLinks(VIDEO_HTML, PAGE)).height).toBe(1080);
    expect(sv.pickPageVideo([{ url: 'a', height: 2160 }, { url: 'b', height: 1440 }]).url).toBe('b');
    expect(sv.pickPageVideo([{ url: 'h', isHls: true }]).url).toBe('h');
    expect(sv.pickPageVideo([])).toBeNull();
  });

  it('the Cookie header is what Chromium would send, never a broken header', () => {
    expect(sv.cookieHeader([{ name: 'cf_clearance', value: 'x1' }, { name: 'a', value: 'b' }])).toBe('cf_clearance=x1; a=b');
    expect(sv.cookieHeader([{ name: 'bad', value: 'x\r\nY: 1' }, { name: 'ok', value: '1' }])).toBe('ok=1');
  });
});

// --- a fake Electron, as its lifecycle goes ----------------------------------------

function fakeElectron({ cookies = [{ name: 'cf_clearance', value: 'abc' }] } = {}) {
  const ses = {
    ua: '', handlers: {}, webRequest: {
      onBeforeRequest: vi.fn((_f, fn) => { ses.handlers.before = fn; }),
      onHeadersReceived: vi.fn((_f, fn) => { ses.handlers.headers = fn; }),
    },
    on: vi.fn(),
    setUserAgent: vi.fn((u) => { ses.ua = u; }),
    getUserAgent: () => ses.ua,
    cookies: { get: vi.fn(async () => cookies) },
  };
  const windows = [];
  let nextId = 1;
  class BrowserWindow {
    constructor(opts) {
      this.opts = opts;
      this.visible = false;
      this.destroyed = false;
      this.events = {};
      this.html = '';
      const win = this;
      this.webContents = {
        id: nextId++, events: {},
        on(ev, fn) { (this.events[ev] ||= []).push(fn); },
        setAudioMuted: vi.fn(), setWindowOpenHandler: vi.fn(),
        loadURL: vi.fn(async () => {}),
        getURL: () => PAGE,
        executeJavaScript: vi.fn(async (code) => (/og:title/.test(code) ? 'Some title' : win.html)),
      };
      windows.push(this);
    }
    on(ev, fn) { (this.events[ev] ||= []).push(fn); }
    show() { this.visible = true; }
    focus() {}
    isVisible() { return this.visible; }
    isDestroyed() { return this.destroyed; }
    destroy() { if (!this.destroyed) { this.destroyed = true; (this.events.closed || []).forEach((f) => f()); } }
    // The page answers: a main-frame response, then the load stops.
    answer(status, headers, html) {
      this.html = html;
      ses.handlers.headers({ webContentsId: this.webContents.id, resourceType: 'mainFrame', url: PAGE, statusCode: status, responseHeaders: headers }, () => {});
      (this.webContents.events['did-stop-loading'] || []).forEach((f) => f());
    }
  }
  return { electron: { BrowserWindow, session: { fromPartition: vi.fn(() => ses) } }, ses, windows };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the window', () => {
  beforeEach(() => vi.useRealTimers());

  it('the check: the window is shown and waits for you; once passed, the page\'s link with the window\'s cookie and User-Agent', async () => {
    const { electron, ses, windows } = fakeElectron();
    const p = sv.verifySite(PAGE, { electron, interactive: true, title: 'SpankBang: pass the check', userAgent: 'Mozilla/5.0 Chrome/146 FunSyncPlayer/0.11.0' });
    await settle();
    const win = windows[0];
    expect(win.opts.show).toBe(false);
    expect(win.opts.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, partition: sv.PARTITION });
    win.answer(403, { 'cf-mitigated': ['challenge'] }, CHECK_HTML);
    await settle();
    expect(win.visible).toBe(true);                                  // shown, for you to pass
    // Nothing is clicked for you: until the page itself comes, it waits.
    await settle();
    win.answer(200, {}, VIDEO_HTML);                                 // you passed; the page reloads
    const r = await p;
    expect(r).toMatchObject({ ok: true, link: 'https://vdownload-1.sb-cd.com/1/2/12345-1080p.mp4?secure=c', isHls: false, name: 'Some title', cookie: 'cf_clearance=abc' });
    expect(r.userAgent).toBe('Mozilla/5.0 Chrome/146 FunSyncPlayer/0.11.0');
    expect(ses.cookies.get).toHaveBeenCalledWith({ url: r.link });
    expect(win.destroyed).toBe(true);
  });

  it('quiet (a clearance already held): read without showing anything; if the check is there, it says so and shows nothing', async () => {
    let { electron, windows } = fakeElectron();
    let p = sv.verifySite(PAGE, { electron, interactive: false });
    await settle();
    windows[0].answer(200, {}, VIDEO_HTML);
    expect((await p).ok).toBe(true);
    expect(windows[0].visible).toBe(false);

    ({ electron, windows } = fakeElectron());
    p = sv.verifySite(PAGE, { electron, interactive: false });
    await settle();
    windows[0].answer(403, { 'cf-mitigated': ['challenge'] }, CHECK_HTML);
    expect(await p).toEqual({ error: 'needsCheck' });
    expect(windows[0].visible).toBe(false);
    expect(windows[0].destroyed).toBe(true);
  });

  it('a block page (451 age verification) is never read for a link: quiet says so, the window shows it, closing it says not available here', async () => {
    const BLOCK = '<html><title>SpankBang</title><h1>18+</h1><p>Your country requires age verification.</p><video muted><source src="https://tbv.sb-cd.com/t/1/td.mp4" type="video/mp4"></video></html>';
    let { electron, windows } = fakeElectron();
    let p = sv.verifySite(PAGE, { electron, interactive: false });
    await settle();
    windows[0].answer(451, {}, BLOCK);
    expect(await p).toEqual({ error: 'needsCheck' });

    ({ electron, windows } = fakeElectron());
    p = sv.verifySite(PAGE, { electron, interactive: true });
    await settle();
    windows[0].answer(451, {}, BLOCK);
    await settle();
    expect(windows[0].visible).toBe(true);                    // yours to see (an age check you may pass)
    windows[0].destroy();
    expect(await p).toEqual({ error: 'geo' });
  });

  // Live, 2026-11-29 (Dave, no driver): tick, the check again, four times;
  // never a clearance. With the window's saved SpankBang cookies cleared, one
  // tick went through, and SpankBang answered 404: that video was removed.
  it('a removed video (404, or SpankBang\'s video_removed page) ends it: the file is gone, no window left waiting', async () => {
    let { electron, windows } = fakeElectron();
    let p = sv.verifySite(PAGE, { electron, interactive: true });
    await settle();
    windows[0].answer(403, { 'cf-mitigated': ['challenge'] }, CHECK_HTML);
    await settle();
    windows[0].answer(404, {}, '<html><title>404</title></html>');
    expect(await p).toEqual({ error: 'notFound' });
    expect(windows[0].destroyed).toBe(true);

    ({ electron, windows } = fakeElectron());
    p = sv.verifySite(PAGE, { electron, interactive: false });
    await settle();
    windows[0].answer(200, {}, '<html><div id="video_removed" class="video_removed">This video is no longer available</div></html>');
    expect(await p).toEqual({ error: 'notFound' });
  });

  it('the check over and over: that site\'s saved cookies cleared once (no other site\'s), the page loaded again, then it goes through', async () => {
    const jar = [
      { name: '__cf_bm', value: 'x', domain: '.spankbang.com', path: '/', secure: true },
      { name: 'coc', value: 'GB', domain: 'spankbang.com', path: '/', secure: true },
      { name: 'other', value: 'y', domain: '.example.com', path: '/', secure: true },
    ];
    const { electron, ses, windows } = fakeElectron({ cookies: jar });
    ses.cookies.remove = vi.fn(async () => {});
    const p = sv.verifySite(PAGE, { electron, interactive: true });
    await settle();
    const win = windows[0];
    for (let i = 0; i < 3; i++) { win.answer(403, { 'cf-mitigated': ['challenge'] }, CHECK_HTML); await settle(); await settle(); }
    expect(ses.cookies.remove.mock.calls).toEqual([['https://spankbang.com/', '__cf_bm'], ['https://spankbang.com/', 'coc']]);
    expect(win.webContents.loadURL).toHaveBeenCalledTimes(2);           // the first load, and once again
    win.answer(403, { 'cf-mitigated': ['challenge'] }, CHECK_HTML);       // the check on the clean session: yours
    await settle(); await settle();
    expect(ses.cookies.remove).toHaveBeenCalledTimes(2);                  // once only
    win.answer(200, {}, VIDEO_HTML);
    expect((await p).ok).toBe(true);
  });

  it('closing the window before the video showed: cancelled', async () => {
    const { electron, windows } = fakeElectron();
    const p = sv.verifySite(PAGE, { electron, interactive: true });
    await settle();
    windows[0].answer(403, { 'cf-mitigated': ['challenge'] }, CHECK_HTML);
    await settle();
    windows[0].destroy();
    expect(await p).toEqual({ error: 'cancelled' });
  });

  it('the check page without the header is still the check; media the player asks for is refused but its address read', async () => {
    const { electron, ses, windows } = fakeElectron();
    const p = sv.verifySite('https://tube.example/v/9', { electron, interactive: false });
    await settle();
    const win = windows[0];
    // The player asks for its file: refused (no video plays in a page window), noted.
    const cb = vi.fn();
    ses.handlers.before({ webContentsId: win.webContents.id, resourceType: 'media', url: 'https://cdn.example/9-720p.mp4' }, cb);
    expect(cb).toHaveBeenCalledWith({ cancel: true });
    win.answer(200, {}, '<html><title>A video</title><div id="player"></div></html>');
    const r = await p;
    expect(r).toMatchObject({ ok: true, link: 'https://cdn.example/9-720p.mp4' });

    const two = fakeElectron();
    const q = sv.verifySite('https://tube.example/v/10', { electron: two.electron, interactive: false });
    await settle();
    two.windows[0].answer(403, {}, CHECK_HTML);
    expect(await q).toEqual({ error: 'needsCheck' });
  });

  it('only http(s) pages; one window per page at a time', async () => {
    const { electron, windows } = fakeElectron();
    expect(await sv.verifySite('file:///C:/x.html', { electron })).toEqual({ error: 'invalid' });
    const a = sv.verifySite(PAGE, { electron, interactive: true });
    const b = sv.verifySite(PAGE, { electron, interactive: true });
    expect(a).toBe(b);
    await settle();
    expect(windows).toHaveLength(1);
    windows[0].answer(200, {}, VIDEO_HTML);
    await a;
  });

  it('main answers it through the session with the forum\'s User-Agent; preload exposes it', async () => {
    const fs = await import('node:fs');
    const main = fs.readFileSync(new URL('../../electron/main.js', import.meta.url), 'utf8');
    const preload = fs.readFileSync(new URL('../../electron/preload.js', import.meta.url), 'utf8');
    expect(main).toContain("ipcMain.handle('site-verify', async (_event, url, opts) => {");
    expect(main).toContain('userAgent: EROSCRIPTS_USER_AGENT,');
    expect(preload).toContain("siteVerify: (url, opts) => ipcRenderer.invoke('site-verify', url, opts),");
  });
});
