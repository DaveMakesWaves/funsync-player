/**
 * @vitest-environment node
 * No DOM required: the main-process client with a fake fetch.
 */
// The forum's move (December 2026, forum #518, LVL1024): "the eroscripts
// section doesn't seem to be showing thumbnails for videos anymore and instead
// shows the profile picture of the creator of the post".
//
// Since the move every `image_url` and `thumbnails[].url` comes protocol-
// relative (`//eroscripts-discourse.eroscripts.com/...`, and new uploads
// `//discourse.s3.eu-central-lz-sof-a.cloud.ovh.net/...`). The client glued
// anything not starting "http" onto the forum's origin, so every thumbnail was
// `https://discuss.eroscripts.com//eroscripts-discourse...`, a 404, and the
// row fell back to the avatar. The shapes below are copied from the live
// forum on 2026-12-16 (/latest.json, /c/14/l/latest.json, /t/<id>.json,
// /uploads/lookup-urls), ids and hashes as served.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const log = (await import('../../electron/logger.js')).default;
const {
  EroScriptsAPI, latestTopicsToResults, forumAbsoluteUrl, isForumUploadUrl, FORUM_UPLOAD_HOSTS,
} = await import('../../electron/eroscripts-api.js');
const { FORUM_UPLOAD_HOSTS: RENDERER_UPLOAD_HOSTS } = await import('../../renderer/js/eroscripts-post.js');

let prevFileLevel;
let prevConsoleLevel;
beforeAll(() => {
  prevFileLevel = log.transports.file.level;
  prevConsoleLevel = log.transports.console.level;
  log.transports.file.level = false;
  log.transports.console.level = false;
});
afterAll(() => {
  log.transports.file.level = prevFileLevel;
  log.transports.console.level = prevConsoleLevel;
});
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function response({ status = 200, body = '', headers = {}, bytes = null } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const buf = bytes || new TextEncoder().encode(text);
  return {
    status, ok: status >= 200 && status < 300,
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    text: async () => text, json: async () => JSON.parse(text),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    clone() { return this; },
  };
}

const OLD_CDN = '//eroscripts-discourse.eroscripts.com/optimized/4X/a/9/a/a9a186d2628a751118dc0a5986459d00b15a1afd_2_1024x576.jpeg';
const NEW_S3 = '//discourse.s3.eu-central-lz-sof-a.cloud.ovh.net/optimized/4X/7/e/6/7e628e39c8b0baab11b10ad8787a478821727218_2_1024x682.jpeg';
const GLUED = /discuss\.eroscripts\.com\/\//;

describe('forumAbsoluteUrl', () => {
  it('a protocol-relative address gets https:, never the forum\'s origin in front', () => {
    expect(forumAbsoluteUrl(OLD_CDN)).toBe(`https:${OLD_CDN}`);
    expect(forumAbsoluteUrl(NEW_S3)).toBe(`https:${NEW_S3}`);
  });

  it('a forum path gets the origin, an http(s) address is kept, anything else is null', () => {
    expect(forumAbsoluteUrl('/user_avatar/discuss.eroscripts.com/slibowitz/90/590337_2.png'))
      .toBe('https://discuss.eroscripts.com/user_avatar/discuss.eroscripts.com/slibowitz/90/590337_2.png');
    expect(forumAbsoluteUrl(' https://cdn.example/a.jpg ')).toBe('https://cdn.example/a.jpg');
    expect(forumAbsoluteUrl('http://cdn.example/a.jpg')).toBe('http://cdn.example/a.jpg');
    for (const bad of [null, undefined, '', '   ', 42, 'a.jpg', 'javascript:alert(1)', 'upload://x.png', 'data:image/png;base64,AA']) {
      expect(forumAbsoluteUrl(bad)).toBeNull();
    }
  });
});

describe('the EroScripts tab\'s opening list (latestTopicsToResults)', () => {
  it('thumbnails from the old CDN and the new upload store load, not the glued 404', () => {
    const data = {
      users: [{ id: 1, username: 'maker', avatar_template: '/user_avatar/discuss.eroscripts.com/maker/{size}/1_2.png' }],
      topic_list: {
        topics: [
          { id: 357300, title: 'New one', slug: 'new-one', category_id: 14, image_url: NEW_S3, posters: [{ user_id: 1, description: 'Original Poster' }] },
          { id: 94940, title: 'Old one', slug: 'old-one', category_id: 14, image_url: OLD_CDN, posters: [{ user_id: 1, description: 'Original Poster' }] },
          { id: 356660, title: 'No picture', slug: 'no-picture', category_id: 15, image_url: null, posters: [{ user_id: 1, description: 'Original Poster' }] },
        ],
      },
    };
    const out = latestTopicsToResults(data);
    expect(out.map((r) => r.thumbnail)).toEqual([`https:${NEW_S3}`, `https:${OLD_CDN}`, null]);
    for (const r of out) expect(r.avatar).toBe('https://discuss.eroscripts.com/user_avatar/discuss.eroscripts.com/maker/90/1_2.png');
    expect(JSON.stringify(out)).not.toMatch(GLUED);
  });
});

describe('search results', () => {
  it('thumbnails[] urls (protocol-relative now) come back absolute', async () => {
    const api = new EroScriptsAPI();
    api.restoreSession('cookie', 'dave');
    const payload = {
      topics: [{
        id: 351707, title: 'T', slug: 't', category_id: 14, posts_count: 1, tags: [],
        thumbnails: [
          { max_width: null, max_height: null, width: 1672, height: 941, url: '//eroscripts-discourse.eroscripts.com/original/4X/a/9/a/a9a186d2628a751118dc0a5986459d00b15a1afd.jpeg' },
          { max_width: 1024, max_height: 1024, width: 1024, height: 576, url: OLD_CDN },
        ],
      }],
      posts: [{ id: 1, topic_id: 351707, username: 'maker', avatar_template: '/user_avatar/discuss.eroscripts.com/maker/{size}/1_2.png', post_number: 1 }],
      users: [],
    };
    globalThis.fetch = vi.fn(async () => response({ body: payload, headers: { 'Content-Type': 'application/json' } }));
    const { results } = await api.search('t');
    expect(results[0].thumbnail).toBe(`https:${OLD_CDN}`);
    expect(results[0].avatar).toBe('https://discuss.eroscripts.com/user_avatar/discuss.eroscripts.com/maker/90/1_2.png');
  });

  it('the posts-only answer: an image in the blurb, protocol-relative, comes back absolute', async () => {
    const api = new EroScriptsAPI();
    api.restoreSession('cookie', 'dave');
    const payload = {
      topics: [],
      posts: [{ id: 1, topic_id: 9, username: 'maker', avatar_template: '/a/{size}.png', post_number: 1,
        blurb: `<img src="${NEW_S3}"> hello`, topic_title_headline: 'Nine' }],
      users: [],
    };
    globalThis.fetch = vi.fn(async () => response({ body: payload, headers: { 'Content-Type': 'application/json' } }));
    const { results } = await api.search('nine');
    expect(results[0].thumbnail).toBe(`https:${NEW_S3}`);
  });
});

describe('a topic\'s picture and attachments', () => {
  it('getTopicImage: the first post\'s image on the new upload store', async () => {
    const api = new EroScriptsAPI();
    const cooked = '<p><a class="lightbox" href="//discourse.s3.eu-central-lz-sof-a.cloud.ovh.net/original/4X/d/7/d/d7d6082d3b03e0ef7333a392d08b22f8bcab496e.png">'
      + '<img src="//discourse.s3.eu-central-lz-sof-a.cloud.ovh.net/optimized/4X/d/7/d/d7d6082d3b03e0ef7333a392d08b22f8bcab496e_2_690x145.png" width="690" height="145"></a></p>';
    globalThis.fetch = vi.fn(async () => response({ body: { post_stream: { posts: [{ cooked }] } }, headers: { 'Content-Type': 'application/json' } }));
    expect(await api.getTopicImage(357195))
      .toBe('https://discourse.s3.eu-central-lz-sof-a.cloud.ovh.net/optimized/4X/d/7/d/d7d6082d3b03e0ef7333a392d08b22f8bcab496e_2_690x145.png');
  });

  it('an upload:// attachment the lookup answers protocol-relative is downloadable at its real address', async () => {
    const api = new EroScriptsAPI();
    api.restoreSession('cookie', 'dave');
    const s3 = '//discourse.s3.eu-central-lz-sof-a.cloud.ovh.net/original/4X/3/2/c/32c25dc47a40c5e39096adc5e61a1a56aca83821.funscript';
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).endsWith('/uploads/lookup-urls')) {
        return response({ body: [{ short_url: 'upload://7f2iGpo0A13mELKhQIXo8xC2Fu9.funscript', url: s3, short_path: '/uploads/short-url/7f2iGpo0A13mELKhQIXo8xC2Fu9.funscript' }], headers: { 'Content-Type': 'application/json' } });
      }
      return response({
        body: { id: 357008, title: 'T', slug: 't', posts_count: 1, tags: [], details: { created_by: { username: 'maker' } },
          post_stream: { posts: [{ id: 1, post_number: 1, username: 'maker', cooked: '<a href="upload://7f2iGpo0A13mELKhQIXo8xC2Fu9.funscript">x</a>' }], stream: [1] } },
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const r = await api.getTopicAttachments(357008);
    expect(r.attachments.map((a) => a.url)).toEqual([`https:${s3}`]);
    expect(api.checkDownloadRequest(`https:${s3}`, 'C:\\x\\a.funscript', { platform: 'win32' })).toBeNull();
  });

  it('an attachment link written protocol-relative in the post is read as its real address', async () => {
    const api = new EroScriptsAPI();
    const s3 = '//discourse.s3.eu-central-lz-sof-a.cloud.ovh.net/original/4X/3/2/c/32c.funscript';
    globalThis.fetch = vi.fn(async () => response({
      body: { id: 5, title: 'T', slug: 't', posts_count: 1, tags: [], details: { created_by: { username: 'maker' } },
        post_stream: { posts: [{ id: 1, post_number: 1, username: 'maker', cooked: `<a class="attachment" href="${s3}">Song.funscript</a>` }], stream: [1] } },
      headers: { 'Content-Type': 'application/json' },
    }));
    const r = await api.getTopicAttachments(5);
    expect(r.attachments).toEqual([expect.objectContaining({ name: 'Song.funscript', url: `https:${s3}` })]);
  });
});

describe('the post reader\'s images on the new upload store', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  it('load without a click, and never with the session cookie', async () => {
    const api = new EroScriptsAPI();
    api.restoreSession('cookie123', 'dave');
    globalThis.fetch = vi.fn(async () => response({ bytes: PNG, headers: { 'Content-Type': 'image/png' } }));
    const r = await api.fetchImage(`https:${NEW_S3}`);
    expect(r).toMatchObject({ ok: true });
    expect(globalThis.fetch.mock.calls[0][1].headers.Cookie).toBeUndefined();
  });

  it('only that host: a look-alike or another bucket still asks first', async () => {
    const api = new EroScriptsAPI();
    globalThis.fetch = vi.fn(async () => response({ bytes: PNG, headers: { 'Content-Type': 'image/png' } }));
    for (const url of [
      'https://other.s3.eu-central-lz-sof-a.cloud.ovh.net/a.png',
      'https://discourse.s3.eu-central-lz-sof-a.cloud.ovh.net.evil.example/a.png',
      'http://discourse.s3.eu-central-lz-sof-a.cloud.ovh.net/a.png',
    ]) {
      expect(isForumUploadUrl(url)).toBe(false);
    }
    expect(await api.fetchImage('https://other.s3.eu-central-lz-sof-a.cloud.ovh.net/a.png')).toMatchObject({ notForum: true });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('one list of upload hosts', () => {
  it('main and the renderer name the same hosts, and the window\'s CSP lets their images in', () => {
    expect([...RENDERER_UPLOAD_HOSTS]).toEqual([...FORUM_UPLOAD_HOSTS]);
    const html = fs.readFileSync(path.join(__dirname, '../../renderer/index.html'), 'utf8');
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
    const imgSrc = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('img-src')).split(/\s+/);
    for (const host of FORUM_UPLOAD_HOSTS) expect(imgSrc).toContain(`https://${host}`);
  });
});
