/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// The library's scan no longer waits for one stat per video (2026-12-01: a
// minute of a 2.3-minute cold scan was the stats of 10.6k videos on an SMB
// share). `scanLibrary(..., { withStats: false })` skips them, and
// `statVideos` fills them in afterwards, in order. Every other caller of the
// scan still gets them in the scan.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require_ = createRequire(import.meta.url);
const { scanLibrary, statVideos } = require_('../../electron/library-scan.js');

const quiet = { info() {}, warn() {}, error() {} };
let tmp;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-stats-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

function file(rel, bytes, mtimeMs) {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(bytes));
  if (mtimeMs) fs.utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
  return p;
}

const T1 = Date.UTC(2025, 0, 2);
const T2 = Date.UTC(2026, 5, 7);

describe('scanLibrary withStats', () => {
  it('fills size and date in the scan by default, as before', async () => {
    file('A.mp4', 11, T1);
    file('sub/B.mp4', 22, T2);
    const { videos } = await scanLibrary(tmp, {}, { log: quiet });
    const by = Object.fromEntries(videos.map((v) => [v.name, v]));
    expect(by['A.mp4'].size).toBe(11);
    expect(by['B.mp4'].size).toBe(22);
    expect(Math.abs(by['A.mp4'].dateAdded - T1)).toBeLessThan(1000);
    expect(Math.abs(by['B.mp4'].dateAdded - T2)).toBeLessThan(1000);
  });

  it('withStats: false never stats a video and reports both as unknown', async () => {
    file('A.mp4', 11, T1);
    file('B.mkv', 22, T2);
    const spy = vi.spyOn(fs.promises, 'stat');
    try {
      const { videos } = await scanLibrary(tmp, {}, { log: quiet, withStats: false });
      expect(videos.map((v) => [v.name, v.size, v.dateAdded])).toEqual([['A.mp4', null, 0], ['B.mkv', null, 0]]);
      const statted = spy.mock.calls.map((c) => String(c[0]));
      expect(statted.filter((p) => /\.(mp4|mkv)$/i.test(p))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('the same pairing either way: only size and date differ', async () => {
    file('A.mp4', 11, T1);
    file('A.funscript', 3);
    file('B.mp4', 22, T2);
    const strip = (r) => ({ ...r, videos: r.videos.map(({ size, dateAdded, ...rest }) => rest) });
    const withStats = await scanLibrary(tmp, {}, { log: quiet });
    const without = await scanLibrary(tmp, {}, { log: quiet, withStats: false });
    expect(strip(without)).toEqual(strip(withStats));
  });
});

describe('statVideos', () => {
  it('answers in input order, whatever order the stats finish in', async () => {
    const a = file('A.mp4', 5, T1);
    const b = file('B.mp4', 7, T2);
    // B's stat finishes first.
    const stat = (p) => new Promise((resolve, reject) => {
      setTimeout(() => fs.promises.stat(p).then(resolve, reject), p === a ? 30 : 0);
    });
    const out = await statVideos([a, b], { stat });
    expect(out.map((s) => s.size)).toEqual([5, 7]);
    expect(Math.abs(out[0].dateAdded - T1)).toBeLessThan(1000);
    expect(Math.abs(out[1].dateAdded - T2)).toBeLessThan(1000);
  });

  it('a missing file, a bad entry or a nonsense stat gives an unknown size and date 0, in its place', async () => {
    const a = file('A.mp4', 5, T1);
    const weird = async () => ({ size: -1, mtimeMs: NaN });
    expect(await statVideos([path.join(tmp, 'gone.mp4'), a, '', null, 42]))
      .toEqual([
        { dateAdded: 0, size: null },
        { dateAdded: expect.any(Number), size: 5 },
        { dateAdded: 0, size: null },
        { dateAdded: 0, size: null },
        { dateAdded: 0, size: null },
      ]);
    expect(await statVideos([a], { stat: weird })).toEqual([{ dateAdded: 0, size: null }]);
    expect(await statVideos([a], { stat: async () => ({ size: 2 ** 60, mtimeMs: 5 }) }))
      .toEqual([{ dateAdded: 5, size: null }]);
  });

  it('not a list: an empty answer', async () => {
    expect(await statVideos(undefined)).toEqual([]);
    expect(await statVideos('C:\\x.mp4')).toEqual([]);
  });
});
