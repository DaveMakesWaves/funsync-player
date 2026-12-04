/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Forum #479 (Tasoga, 2026-12-03): thumbnails the library grabbed itself (the
// hidden-<video> fallback) lived only in memory, so every launch loaded every
// such video again. Main now keeps them on disk (electron/fallback-thumb-cache.js)
// and hands them back when the backend fails again for the same request.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { writeFallbackThumb, readFallbackThumb, MAX_JPEG_BYTES } = require('../../electron/fallback-thumb-cache.js');

// A whole (tiny) JPEG: SOI ... EOI, as canvas.toDataURL('image/jpeg') makes.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
const DATA_URL = `data:image/jpeg;base64,${JPEG.toString('base64')}`;

let root;
let dir;
let video;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-fallback-thumb-'));
  dir = path.join(root, 'cache');
  video = path.join(root, 'Clip.mp4');
  fs.writeFileSync(video, 'not really a video');
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const OPTS = { seekPct: 0.1, width: 320, exact: false };

describe('frames the library grabbed, kept on disk', () => {
  it('a kept frame comes back for the same file and request, with its duration', async () => {
    expect(await readFallbackThumb(video, OPTS, { dir })).toBeNull();
    expect(await writeFallbackThumb(video, OPTS, DATA_URL, 93.5, { dir })).toBe(true);
    expect(await readFallbackThumb(video, OPTS, { dir })).toEqual({ dataUrl: DATA_URL, duration: 93.5 });
    // The backend's defaults are the same request.
    expect(await readFallbackThumb(video, {}, { dir })).toEqual({ dataUrl: DATA_URL, duration: 93.5 });
  });

  it('another request (seek, width, a picked frame) is another frame', async () => {
    await writeFallbackThumb(video, OPTS, DATA_URL, 10, { dir });
    expect(await readFallbackThumb(video, { ...OPTS, seekPct: 0.5 }, { dir })).toBeNull();
    expect(await readFallbackThumb(video, { ...OPTS, width: 160 }, { dir })).toBeNull();
    expect(await readFallbackThumb(video, { ...OPTS, exact: true }, { dir })).toBeNull();
  });

  it('an edited or replaced file never shows the old frame', async () => {
    await writeFallbackThumb(video, OPTS, DATA_URL, 10, { dir });
    fs.writeFileSync(video, 'a different, longer file now');
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(video, later, later);
    expect(await readFallbackThumb(video, OPTS, { dir })).toBeNull();
  });

  it('a missing video, or one that is gone, reads and writes nothing', async () => {
    const gone = path.join(root, 'Gone.mp4');
    expect(await writeFallbackThumb(gone, OPTS, DATA_URL, 1, { dir })).toBe(false);
    expect(await readFallbackThumb(gone, OPTS, { dir })).toBeNull();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('keeps only whole JPEG data URLs of a sane size', async () => {
    const cut = `data:image/jpeg;base64,${JPEG.subarray(0, 8).toString('base64')}`;
    const png = `data:image/png;base64,${JPEG.toString('base64')}`;
    const huge = `data:image/jpeg;base64,${'A'.repeat(Math.ceil(MAX_JPEG_BYTES / 3) * 4 + 8)}`;
    for (const bad of [cut, png, huge, '', null, 42, 'data:image/jpeg;base64,']) {
      expect(await writeFallbackThumb(video, OPTS, bad, 1, { dir }), String(bad).slice(0, 30)).toBe(false);
    }
    expect(await readFallbackThumb(video, OPTS, { dir })).toBeNull();
  });

  it('leaves no temp file behind and a damaged sidecar only loses the badge', async () => {
    await writeFallbackThumb(video, OPTS, DATA_URL, 12, { dir });
    const files = fs.readdirSync(dir);
    expect(files.filter((f) => f.endsWith('.part'))).toEqual([]);
    expect(files.filter((f) => f.endsWith('.jpg'))).toHaveLength(1);
    const side = files.find((f) => f.endsWith('.json'));
    fs.writeFileSync(path.join(dir, side), '{not json');
    expect(await readFallbackThumb(video, OPTS, { dir })).toEqual({ dataUrl: DATA_URL, duration: 0 });
  });
});
