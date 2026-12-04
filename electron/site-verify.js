// A video page behind Cloudflare's check (Dave, 2026-11-29: "if the user gets
// redirected to a cloudflare verifyer before the page loads ... it registers
// as not working in the app, it does this with spankbang ... but in browser
// once past the cloudflare page i can download no problem").
//
// The backend's yt-dlp is not a browser, so the check stops it, and its only
// way past would be imitating a browser's TLS: evading the check, which we
// don't do. Instead the app opens the page in a window of its own (a real
// Chromium page, sandboxed, no Node, its own saved session), and YOU pass the
// check there, as in a browser. Nothing here clicks, solves or hides the
// check: if the page asks for it, the window is shown and waits for you.
// Once the real page is there, the video link the page itself gives is read
// (its player's sources, or the media its player asked for), and the backend
// downloads that link with the cookies and User-Agent this window would send
// it (Cloudflare ties its clearance to them).
//
// The session is saved, as a browser keeps its cookies: a later download from
// the same site reads the page without showing anything while the clearance
// lasts (`interactive: false` never shows the window at all).

const PARTITION = 'persist:site-verify';
const INTERACTIVE_TIMEOUT_MS = 5 * 60 * 1000;   // your time to pass the check
const QUIET_TIMEOUT_MS = 25000;                  // reading a page that needs no check
const READ_EVERY_MS = 1500;
const LOOP_AFTER = 3;                             // the check this many times in a row: the site's cookies are cleared, once
const MAX_HEIGHT = 1080;                          // as the backend's yt-dlp format
const LINK_MAX = 4096;

/** The site part of a host name: "spankbang.com" for "www.spankbang.com". */
function siteOf(hostname) {
  const parts = String(hostname || '').toLowerCase().split('.').filter(Boolean);
  return parts.slice(-2).join('.');
}

/**
 * Is a main-frame answer Cloudflare's check? Its `cf-mitigated: challenge`
 * header (any case; Electron gives each header as a list).
 */
function isChallengeResponse(statusCode, responseHeaders) {
  for (const [k, v] of Object.entries(responseHeaders || {})) {
    if (String(k).toLowerCase() !== 'cf-mitigated') continue;
    const values = Array.isArray(v) ? v : [v];
    if (values.some((x) => String(x).toLowerCase() === 'challenge')) return true;
  }
  return false;
}

const CHECK_TITLE_RE = /^\s*(just a moment|attention required|one moment, please)/i;

/** Does this page's HTML look like the check itself (not yet the page)? */
function isChallengeHtml(html) {
  const s = String(html || '').slice(0, 65536);
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(s);
  return (!!title && CHECK_TITLE_RE.test(title[1])) || /\/cdn-cgi\/challenge-platform\//i.test(s);
}

/** SpankBang's page for a removed video (yt-dlp's extractor checks the same mark). */
function isRemovedHtml(html) {
  return /<[^>]+\b(?:id|class)\s*=\s*["'][^"']*\bvideo_removed\b/i.test(String(html || ''));
}

/** Clear the saved cookies of one site (`site`, e.g. "spankbang.com", and its sub-domains). */
async function clearSiteCookies(ses, site) {
  let list = [];
  try { list = await ses.cookies.get({}); } catch { return 0; }
  let n = 0;
  for (const c of list || []) {
    const domain = String(c.domain || '').replace(/^\./, '').toLowerCase();
    if (domain !== site && !domain.endsWith(`.${site}`)) continue;
    try { await ses.cookies.remove(`http${c.secure ? 's' : ''}://${domain}${c.path || '/'}`, c.name); n++; } catch { /* gone */ }
  }
  return n;
}

function absolute(url, base) {
  try {
    const u = new URL(String(url).replace(/\\\//g, '/').replace(/&amp;/g, '&'), base);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.href.length <= LINK_MAX ? u.href : null;
  } catch { return null; }
}

/** "1080p" -> 1080, "4k" -> 2160, else null. */
function heightOf(label) {
  const s = String(label || '').toLowerCase();
  if (/(^|[^0-9])4k\b/.test(s)) return 2160;
  const m = /(\d{3,4})p\b/.exec(s);
  return m ? Number(m[1]) : null;
}

const isHlsUrl = (u) => /\.m3u8(\?|#|$)/i.test(u);
const isVideoUrl = (u) => /\.(mp4|m4v|webm|mov|mkv)(\?|#|$)/i.test(u) || isHlsUrl(u);

/** The sources of one <video> element's markup (its src, its <source>s). */
function videoTagSources(markup) {
  const out = [];
  for (const m of String(markup).matchAll(/<(?:video|source)\b[^>]*?\bsrc\s*=\s*(["'])([^"']{1,4096})\1[^>]*>/gi)) {
    const tag = m[0];
    if (/^blob:/i.test(m[2])) continue;
    const label = (/\b(?:label|res|size|title)\s*=\s*["']([^"']+)["']/i.exec(tag) || [])[1] || '';
    if (isVideoUrl(m[2]) || /type\s*=\s*["'](?:video\/|application\/(?:x-mpegurl|vnd\.apple\.mpegurl))/i.test(tag)) out.push([m[2], label]);
  }
  return out;
}

/**
 * The video links a page's own HTML gives for ITS video: [{url, height,
 * isHls}], each once. Only what names this page's video, in order of trust:
 * `stream_url_<quality> = '<url>'` variables (SpankBang's player, as yt-dlp's
 * extractor reads them); else og:video and a JSON-LD `contentUrl`; else the
 * sources of the ONE <video> on the page. A page with several <video>s
 * gives nothing: a tube page's other videos are hover previews (live,
 * 2026-11-29: SpankBang's age-check page held 60 of them, and the first, a
 * 10 s 320x180 preview of another video, was downloaded as the video).
 */
function pageVideoLinks(html, pageUrl) {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const add = (raw, label = '') => {
    const url = absolute(raw, pageUrl);
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, height: heightOf(label) ?? heightOf(url), isHls: isHlsUrl(url) || /m3u8/i.test(label) });
  };
  for (const m of s.matchAll(/stream_url_([A-Za-z0-9_]+)\s*=\s*(["'])((?:(?!\2).){1,4096})\2/g)) add(m[3], m[1]);
  if (out.length) return out;
  for (const m of s.matchAll(/<meta\b[^>]*?\bproperty\s*=\s*["']og:video(?::url|:secure_url)?["'][^>]*?\bcontent\s*=\s*["']([^"']{1,4096})["']/gi)) {
    if (isVideoUrl(m[1])) add(m[1]);
  }
  for (const m of s.matchAll(/"contentUrl"\s*:\s*"([^"]{1,4096})"/g)) if (isVideoUrl(m[1])) add(m[1]);
  if (out.length) return out;
  // <video>…</video> blocks, and a lone <video src=…> with no closing tag.
  const blocks = [...s.matchAll(/<video\b[^>]*>[\s\S]*?<\/video>|<video\b[^>]*\/?>/gi)].map((m) => videoTagSources(m[0])).filter((b) => b.length);
  if (blocks.length === 1) for (const [raw, label] of blocks[0]) add(raw, label);
  return out;
}

/**
 * SpankBang's other way (as yt-dlp's extractor): no stream_url_ variables,
 * a `data-streamkey` the page's player sends to /api/videos/stream. The key,
 * or null.
 */
function streamKeyOf(html) {
  const m = /data-streamkey\s*=\s*(["'])((?:(?!\1).){1,200})\1/i.exec(String(html || ''));
  return m ? m[2] : null;
}

/** That API's answer {"480p": ["url"], "m3u8": [...], ...} as links. */
function streamApiLinks(json, pageUrl) {
  const out = [];
  if (!json || typeof json !== 'object') return out;
  for (const [label, v] of Object.entries(json)) {
    const raw = Array.isArray(v) ? v[0] : v;
    if (typeof raw !== 'string' || !raw) continue;
    const url = absolute(raw, pageUrl);
    if (!url) continue;
    out.push({ url, height: heightOf(label) ?? heightOf(url), isHls: isHlsUrl(url) || /m3u8/i.test(label) });
  }
  return out;
}

/**
 * The one to download: a file (not HLS) of the most lines up to 1080
 * (the backend's yt-dlp choice), else the smallest above it, else one of
 * unknown size, else HLS.
 */
function pickPageVideo(links, maxHeight = MAX_HEIGHT) {
  const list = Array.isArray(links) ? links.filter((l) => l && l.url) : [];
  const files = list.filter((l) => !l.isHls);
  const pool = files.length ? files : list;
  const known = pool.filter((l) => Number.isFinite(l.height));
  const under = known.filter((l) => l.height <= maxHeight).sort((a, b) => b.height - a.height);
  if (under.length) return under[0];
  const unknown = pool.find((l) => !Number.isFinite(l.height));
  if (unknown) return unknown;
  return known.sort((a, b) => a.height - b.height)[0] || null;
}

/** A Cookie header from Electron's cookie list (what Chromium would send). */
function cookieHeader(cookies) {
  return (Array.isArray(cookies) ? cookies : [])
    .filter((c) => c && typeof c.name === 'string' && typeof c.value === 'string' && !/[\r\n;]/.test(c.name + c.value))
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

function _log(msg) {
  try { require('./logger').info(`[SiteVerify] ${msg}`); } catch { /* no logger (tests) */ }
}

/** host + path of a URL, no query or fragment (they can hold tokens). */
function pathOf(url) {
  try { const u = new URL(url); return `${u.hostname}${u.pathname.slice(0, 80)}`; } catch { return '?'; }
}

const states = new Map();      // webContents id -> {lastMain, media}
const pending = new Map();     // page URL -> promise (one window per page)

/** The session's handlers, once: no downloads, no video or audio, every main-frame answer noted. */
function guardSession(ses, userAgent) {
  if (ses.__funsyncSiteVerify) return;
  ses.__funsyncSiteVerify = true;
  if (userAgent) ses.setUserAgent(userAgent);
  ses.on('will-download', (e) => e.preventDefault());
  const { refusePageRequest } = require('./page-media-block');
  // No video or audio plays here (a page's video kept FunSync from finishing
  // its quit, page-media-block.js): refused, but its address noted, since
  // the player asking for it is the page giving its video link.
  ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
    const st = states.get(details.webContentsId);
    const url = String(details.url || '');
    if (st && (details.resourceType === 'media' || (details.resourceType === 'xhr' && isHlsUrl(url))) && url.length <= LINK_MAX) {
      if (!st.media.includes(url)) st.media.push(url);
    }
    callback({ cancel: refusePageRequest(details) });
  });
  ses.webRequest.onHeadersReceived({ urls: ['*://*/*'] }, (details, callback) => {
    const st = states.get(details.webContentsId);
    if (st && details.resourceType === 'mainFrame') {
      st.lastMain = { url: details.url, status: details.statusCode, challenge: isChallengeResponse(details.statusCode, details.responseHeaders) };
      if (st.lastMain.challenge) st.challenges = (st.challenges || 0) + 1;
      // What the window was answered (status, host, path; never the query,
      // which can carry the check's tokens): "it loops" can be read from the log.
      _log(`page ${details.statusCode} ${pathOf(details.url)}${st.lastMain.challenge ? ' (Cloudflare check)' : ''}`);
    }
    callback({});
  });
}

/**
 * Open `pageUrl` and read its video link: {ok: true, link, name, isHls,
 * cookie, userAgent, count} or {error: 'invalid' | 'needsCheck' (quiet, and
 * the page wants the check) | 'cancelled' (the window was closed) | 'timeout'
 * | 'noVideo' | 'failed'}. `interactive`: show the window when the page asks
 * for the check (or shows anything but its video). `electron` is injected.
 */
function verifySite(pageUrl, opts = {}) {
  let url;
  try { url = new URL(String(pageUrl || '')); } catch { return Promise.resolve({ error: 'invalid' }); }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.href.length > LINK_MAX) return Promise.resolve({ error: 'invalid' });
  const key = `${opts.interactive ? 'i' : 'q'}|${url.href}`;
  if (pending.has(key)) return pending.get(key);
  const p = _verify(url.href, opts).finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

async function _verify(pageUrl, { electron, parent = null, interactive = false, title = '', userAgent = '',
  timeoutMs = interactive ? INTERACTIVE_TIMEOUT_MS : QUIET_TIMEOUT_MS } = {}) {
  const { BrowserWindow, session } = electron;
  const ses = session.fromPartition(PARTITION);
  guardSession(ses, userAgent);
  const site = siteOf(new URL(pageUrl).hostname);
  const win = new BrowserWindow({
    show: false, width: 1000, height: 760, parent: parent || undefined, autoHideMenuBar: true,
    title: String(title || '').slice(0, 200) || 'FunSync Player',
    webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const wc = win.webContents;
  const wcId = wc.id;       // read now: a closed window's webContents throws
  const st = { lastMain: null, media: [] };
  states.set(wcId, st);
  wc.setAudioMuted?.(true);
  wc.setWindowOpenHandler?.(() => ({ action: 'deny' }));
  // This window stays on the video's site (the check reloads the same page).
  wc.on('will-navigate', (e, to) => {
    try { if (siteOf(new URL(to).hostname) !== site) e.preventDefault(); } catch { e.preventDefault(); }
  });
  // Keep the window's own title: it says why it is open.
  win.on('page-title-updated', (e) => e.preventDefault());

  const answer = await new Promise((resolve) => {
    let done = false;
    let timer = null;
    let tick = null;
    let reading = false;
    const finish = (a) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(tick);
      resolve(a);
    };
    timer = setTimeout(() => finish({ error: 'timeout' }), timeoutMs);
    // Closed on a legal block (451: "Your country requires age verification",
    // SpankBang from the UK, 2026-11-29): not available here, said so.
    win.on('closed', () => finish({ error: st.lastMain?.status === 451 ? 'geo' : 'cancelled' }));

    const show = () => {
      if (!interactive) { finish({ error: 'needsCheck' }); return; }
      if (!win.isDestroyed() && !win.isVisible()) { win.show(); win.focus(); }
    };

    const read = async () => {
      if (done || reading || win.isDestroyed()) return;
      reading = true;
      try {
        if (st.lastMain?.challenge) {
          // Your tick did not bring the clearance, again and again (live,
          // 2026-11-29: the window's saved SpankBang cookies from earlier
          // tries kept it looping; with them cleared, one tick went through):
          // the site's cookies cleared, once, and the page loaded again, as
          // you would in a browser.
          if (interactive && (st.challenges || 0) >= LOOP_AFTER && !st.cleared) {
            st.cleared = true;
            _log(`the check came back ${st.challenges} times: the site's cookies cleared, the page loaded again`);
            await clearSiteCookies(ses, site);
            try { wc.loadURL(pageUrl).catch(() => {}); } catch { /* closed */ }
            return;
          }
          show();
          return;
        }
        // The video is gone (SpankBang answers 404 for a removed one, live
        // 2026-11-29): said, not a window left waiting.
        if (st.lastMain && (st.lastMain.status === 404 || st.lastMain.status === 410)) { finish({ error: 'notFound' }); return; }
        // Not the page (a block, an age wall, an error): never read for a
        // link; yours to see, and to answer if it asks you something.
        if (st.lastMain && st.lastMain.status >= 400) { show(); return; }
        let html = '';
        try { html = await wc.executeJavaScript('document.documentElement ? document.documentElement.outerHTML : ""', true); } catch { html = ''; }
        if (done) return;
        if (isChallengeHtml(html)) { show(); return; }
        if (isRemovedHtml(html)) { finish({ error: 'notFound' }); return; }
        let here = pageUrl;
        try { here = wc.getURL() || pageUrl; } catch { return; }
        let links = pageVideoLinks(html, here);
        const sk = !links.length ? streamKeyOf(html) : null;
        if (sk && typeof ses.fetch === 'function') {
          // The request the page's own player makes, from this window's session.
          try {
            const r = await ses.fetch(new URL('/api/videos/stream', here).href, {
              method: 'POST',
              credentials: 'include',     // the session's cookies, as the page's own request carries them
              headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', Referer: here },
              body: `id=${encodeURIComponent(sk)}&data=0`,
            });
            if (r.ok) links = streamApiLinks(await r.json(), here);
          } catch { /* the media the player asks for may still come */ }
        }
        // The media the page's player asked for: only when it asked for one
        // video (several are previews, as several <video>s are).
        if (!links.length && st.media.length === 1) links = [{ url: st.media[0], height: heightOf(st.media[0]), isHls: isHlsUrl(st.media[0]) }];
        const pick = pickPageVideo(links);
        if (pick) {
          let name = '';
          try { name = String(await wc.executeJavaScript('(document.querySelector(\'meta[property="og:title"]\')||{}).content||document.title||""', true)).slice(0, 300); } catch { name = ''; }
          finish({ ok: true, link: pick.url, isHls: !!pick.isHls, name, count: links.length });
          return;
        }
        // The page is there but shows no video yet (an age question, a
        // play button): yours to answer in the window, or no video at all.
        if (!interactive) finish({ error: st.lastMain && st.lastMain.status >= 400 ? 'needsCheck' : 'noVideo' });
        else show();
      } finally {
        reading = false;
      }
    };
    wc.on('did-stop-loading', () => {
      // The site's cookie NAMES after each load (never a value): whether
      // Cloudflare's clearance (cf_clearance) was ever set.
      // Once per page answer, not on every frame's load.
      if (st.lastMain && st.cookiesLoggedFor !== st.lastMain) {
        st.cookiesLoggedFor = st.lastMain;
        ses.cookies.get({ url: pageUrl }).then((list) => _log(`cookies: ${(list || []).map((c) => c.name).join(', ') || 'none'}`)).catch(() => {});
      }
      read();
    });
    tick = setInterval(() => { if (win.isVisible?.()) read(); }, READ_EVERY_MS);
    wc.loadURL(pageUrl).catch(() => { /* a load the check replaces is fine; the timer ends a real failure */ });
  });

  let out = answer;
  if (answer.ok) {
    try {
      const cookie = cookieHeader(await ses.cookies.get({ url: answer.link }));
      out = { ...answer, cookie, userAgent: ses.getUserAgent?.() || userAgent || '' };
    } catch { out = { error: 'failed' }; }
  }
  states.delete(wcId);
  try { if (!win.isDestroyed()) win.destroy(); } catch { /* already */ }
  return out;
}

module.exports = {
  PARTITION, siteOf, isChallengeResponse, isChallengeHtml, isRemovedHtml, pageVideoLinks, streamKeyOf, streamApiLinks,
  pickPageVideo, cookieHeader, clearSiteCookies, verifySite,
};
