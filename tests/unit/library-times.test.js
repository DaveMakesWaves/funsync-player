/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// "Added to library" and "Last updated" (Xai, 2026-12-04; Dave 2026-12-10):
// main's store (electron/library-times.js) on real files in a temp folder,
// the renderer's signatures and dates (renderer/js/library-times.js), and the
// desktop and phone sorts giving the same order.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { videoDataSignature, scriptPathsOf, applyLibraryTimes, timeKey, EDIT_KEYS } from '../../renderer/js/library-times.js';
import { sortVideos as desktopSort } from '../../renderer/js/library-search.js';
import { sortVideos as phoneSort } from '../../backend/web-remote/library-search.js';
import * as desktopFit from '../../renderer/js/device-fit.js';
import * as phoneFit from '../../backend/web-remote/device-fit.js';

const require_ = createRequire(import.meta.url);
const { createLibraryTimes, FILE } = require_('../../electron/library-times.js');

let dir;
let clock;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-times-')); clock = 1_000_000; });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const LIB = 'E:\\Lib';
const OTHER = 'F:\\Other';
const NEW_SRC = 'G:\\New';
const v = (p, sig = 's1', scripts = []) => ({ path: p, sig, scripts });
const store = (extra = {}) => createLibraryTimes({ dir, now: () => clock, platform: 'win32', log: null, ...extra });

describe('main: when a video was first seen', () => {
  it('the library as it is when recording begins: every video unknown (0, the file date is used)', async () => {
    const res = await store().note({ videos: [v(`${LIB}\\A.mp4`), v(`${LIB}\\B.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(res[`${LIB}\\A.mp4`].addedAt).toBe(0);
    expect(res[`${LIB}\\B.mp4`].addedAt).toBe(0);
  });

  it('a video that appears in a later scan is added then, across restarts', async () => {
    await store().note({ videos: [v(`${LIB}\\A.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    clock = 2_000_000;
    const res = await store().note({ videos: [v(`${LIB}\\A.mp4`), v(`${LIB}\\New.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(res[`${LIB}\\A.mp4`].addedAt).toBe(0);
    expect(res[`${LIB}\\New.mp4`].addedAt).toBe(2_000_000);
    clock = 3_000_000;
    const again = await store().note({ videos: [v(`${LIB}\\New.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(again[`${LIB}\\New.mp4`].addedAt).toBe(2_000_000);   // first seen, not last
  });

  it('a source set up then but offline at the first scan: its videos are not new when it comes back', async () => {
    await store().note({ videos: [v(`${LIB}\\A.mp4`)], configuredRoots: [LIB, OTHER], scannedRoots: [LIB] });
    clock = 2_000_000;
    const back = await store().note({ videos: [v(`${LIB}\\A.mp4`), v(`${OTHER}\\Old.mp4`)], configuredRoots: [LIB, OTHER], scannedRoots: [LIB, OTHER] });
    expect(back[`${OTHER}\\Old.mp4`].addedAt).toBe(0);
    clock = 3_000_000;
    const later = await store().note({ videos: [v(`${OTHER}\\Old.mp4`), v(`${OTHER}\\Fresh.mp4`)], configuredRoots: [LIB, OTHER], scannedRoots: [LIB, OTHER] });
    expect(later[`${OTHER}\\Fresh.mp4`].addedAt).toBe(3_000_000);
  });

  it('a source added later: its videos are added to the library now', async () => {
    await store().note({ videos: [v(`${LIB}\\A.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    clock = 2_000_000;
    const res = await store().note({ videos: [v(`${LIB}\\A.mp4`), v(`${NEW_SRC}\\X.mp4`)], configuredRoots: [LIB, NEW_SRC], scannedRoots: [LIB, NEW_SRC] });
    expect(res[`${NEW_SRC}\\X.mp4`].addedAt).toBe(2_000_000);
  });

  it('a video missing from a scan keeps its date (nothing is removed)', async () => {
    await store().note({ videos: [v(`${LIB}\\A.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    clock = 2_000_000;
    await store().note({ videos: [v(`${LIB}\\B.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    clock = 3_000_000;
    await store().note({ videos: [], configuredRoots: [LIB], scannedRoots: [] });
    const res = await store().note({ videos: [v(`${LIB}\\B.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(res[`${LIB}\\B.mp4`].addedAt).toBe(2_000_000);
  });

  it('a partial check (an edit) never records a video as new', async () => {
    await store().note({ videos: [v(`${LIB}\\A.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    clock = 2_000_000;
    const res = await store().note({ videos: [v(`${LIB}\\Unseen.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB], full: false });
    expect(res[`${LIB}\\Unseen.mp4`]).toEqual({ addedAt: 0, editedAt: 0, scriptsAt: 0 });
    const full = await store().note({ videos: [v(`${LIB}\\Unseen.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(full[`${LIB}\\Unseen.mp4`].addedAt).toBe(2_000_000);
  });

  it('paths are folded on Windows; the file names no file', async () => {
    await store().note({ videos: [v(`${LIB}\\Secret Name.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    clock = 2_000_000;
    const res = await store().note({ videos: [v('e:/lib/SECRET NAME.mp4')], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(res['e:/lib/SECRET NAME.mp4'].addedAt).toBe(0);
    const text = fs.readFileSync(path.join(dir, FILE), 'utf8');
    expect(text).not.toMatch(/Secret|Lib/i);
  });

  it('a damaged file starts recording again; it is replaced only by the next write', async () => {
    fs.writeFileSync(path.join(dir, FILE), '{not json');
    const res = await store().note({ videos: [v(`${LIB}\\A.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(res[`${LIB}\\A.mp4`].addedAt).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')).v).toBe(1);
  });

  it('a write that fails keeps working in memory and logs no path', async () => {
    const warn = vi.fn();
    const brokenFs = { ...fs, writeFileSync: () => { const e = new Error('EACCES: C:\\secret'); e.code = 'EACCES'; throw e; }, readFileSync: fs.readFileSync, renameSync: fs.renameSync, unlinkSync: () => {} };
    const s = store({ fs: brokenFs, log: { warn } });
    const res = await s.note({ videos: [v(`${LIB}\\A.mp4`)], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(res[`${LIB}\\A.mp4`].addedAt).toBe(0);
    expect(warn.mock.calls[0][0]).toMatch(/EACCES/);
    expect(warn.mock.calls[0][0]).not.toMatch(/secret/);
  });
});

describe('main: when a video last changed', () => {
  it('the first signature is no edit; a new one is an edit now; the same one changes nothing', async () => {
    const a = `${LIB}\\A.mp4`;
    let res = await store().note({ videos: [v(a, 'sig1')], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(res[a].editedAt).toBe(0);
    clock = 5_000_000;
    res = await store().note({ videos: [v(a, 'sig2')], configuredRoots: [LIB], scannedRoots: [LIB], full: false });
    expect(res[a].editedAt).toBe(5_000_000);
    clock = 6_000_000;
    res = await store().note({ videos: [v(a, 'sig2')], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(res[a].editedAt).toBe(5_000_000);
  });

  it('answers each video\u2019s newest script date (stat only)', async () => {
    const statFiles = vi.fn(async (paths) => paths.map((p) => ({ dateAdded: p.includes('.roll.') ? 9_000 : 7_000 })));
    const a = `${LIB}\\A.mp4`;
    const res = await store({ statFiles }).note({ videos: [v(a, 's', [`${LIB}\\A.funscript`, `${LIB}\\A.roll.funscript`])], configuredRoots: [LIB], scannedRoots: [LIB] });
    expect(res[a].scriptsAt).toBe(9_000);
    expect(statFiles).toHaveBeenCalledWith([`${LIB}\\A.funscript`, `${LIB}\\A.roll.funscript`]);
  });
});

describe('renderer: signatures and dates', () => {
  const data = (over = {}) => ({ userTags: {}, hiddenTags: {}, scriptTags: {}, associations: {}, categoriesOf: () => [], ...over });
  const V = { path: 'E:\\Lib\\A.mp4', funscriptPath: 'E:\\Lib\\A.funscript' };

  it('the same data in any key order is the same signature; a tag, a category or a pairing changes it', () => {
    const base = videoDataSignature(V, data({ userTags: { [V.path]: ['pov'] }, associations: { [V.path]: { a: 1, b: 2 } } }));
    expect(videoDataSignature(V, data({ associations: { [V.path]: { b: 2, a: 1 } }, userTags: { [V.path]: ['pov'] } }))).toBe(base);
    expect(videoDataSignature(V, data({ userTags: { [V.path]: ['pov', 'new'] }, associations: { [V.path]: { a: 1, b: 2 } } }))).not.toBe(base);
    expect(videoDataSignature(V, data({ userTags: { [V.path]: ['pov'] }, associations: { [V.path]: { a: 1, b: 2 } }, categoriesOf: () => ['c1'] }))).not.toBe(base);
    expect(videoDataSignature(V, data({ userTags: { [V.path]: ['pov'] }, associations: { [V.path]: { a: 1, b: 3 } } }))).not.toBe(base);
  });

  it('another video\u2019s data does not change this one\u2019s signature', () => {
    const base = videoDataSignature(V, data());
    expect(videoDataSignature(V, data({ userTags: { 'E:\\Lib\\Other.mp4': ['x'] } }))).toBe(base);
  });

  it('the edit keys are the maps the signature reads', () => {
    expect(EDIT_KEYS).toContain('library.userTags');
    expect(EDIT_KEYS).toContain('library.associations');
  });

  it('scriptPathsOf: main, variants, axes, each once, at most 8', () => {
    const vid = { funscriptPath: 'a', variants: [{ path: 'a' }, { path: 'b' }], _multiAxis: { axes: { roll: 'c', twist: 'd' } } };
    expect(scriptPathsOf(vid)).toEqual(['a', 'b', 'c', 'd']);
    const many = { variants: Array.from({ length: 20 }, (_, i) => ({ path: `p${i}` })) };
    expect(scriptPathsOf(many)).toHaveLength(8);
  });

  it('applyLibraryTimes: Last updated is the newest of the file, its scripts and its last edit', () => {
    const vids = [{ path: 'x', dateAdded: 100 }, { path: 'y', dateAdded: 500 }, { path: 'z', dateAdded: 50 }];
    applyLibraryTimes(vids, { x: { addedAt: 0, editedAt: 300, scriptsAt: 200 }, y: { addedAt: 900, editedAt: 0, scriptsAt: 0 } });
    expect(vids[0]).toMatchObject({ addedAt: 0, updatedAt: 300 });
    expect(vids[1]).toMatchObject({ addedAt: 900, updatedAt: 500 });
    expect(vids[2]).not.toHaveProperty('addedAt');   // not answered: left as it was
    expect(timeKey(vids[0], 'addedAt')).toBe(100);   // unknown: the file's date
    expect(timeKey(vids[1], 'addedAt')).toBe(900);
  });
});

describe('desktop and phone agree', () => {
  const vids = [
    { name: 'A.mp4', path: 'a', dateAdded: 100, addedAt: 0, updatedAt: 0, playCount: 3 },
    { name: 'B.mp4', path: 'b', dateAdded: 50, addedAt: 900, updatedAt: 950, playCount: 0 },
    { name: 'C.mp4', path: 'c', dateAdded: 700, addedAt: 0, updatedAt: 800, playCount: 3 },
    { name: 'D.mp4', path: 'd', dateAdded: 0, addedAt: 0, updatedAt: 0, playCount: 1 },
  ];
  for (const field of ['addedAt', 'updatedAt']) {
    for (const dir of ['asc', 'desc']) {
      it(`${field} ${dir}`, () => {
        const d = desktopSort(vids, field, dir).map((x) => x.name);
        const p = phoneSort(vids, field, dir).map((x) => x.name);
        expect(p).toEqual(d);
      });
    }
  }
  it('playCount (the phone reads the count on the video; the desktop from its map)', () => {
    const counts = Object.fromEntries(vids.map((x) => [x.path, { count: x.playCount }]));
    for (const dir of ['asc', 'desc']) {
      expect(phoneSort(vids, 'playCount', dir).map((x) => x.name)).toEqual(desktopSort(vids, 'playCount', dir, { playCounts: counts }).map((x) => x.name));
    }
  });

  it('device speed: the same devices, caps and results', () => {
    expect(phoneFit.FIT_DEVICES).toEqual(desktopFit.FIT_DEVICES);
    for (const id of desktopFit.FIT_DEVICES) expect(phoneFit.DEVICE_CAPS[id]).toBe(desktopFit.deviceCap(id));
    const list = [
      { name: 'a', hasFunscript: true, overCap: { 320: 0, 360: 0, 364: 0, 640: 0 } },
      { name: 'b', hasFunscript: true, overCap: { 320: 51, 360: 50, 364: 49, 640: 0 } },
      { name: 'c', hasFunscript: true, overCap: { 320: 900, 360: 800, 364: 790, 640: 100 } },
      { name: 'd', hasFunscript: true, overCap: null },
      { name: 'e', hasFunscript: false, overCap: { 320: 0, 360: 0, 364: 0, 640: 0 } },
      { name: 'f', hasFunscript: true, overCap: { 320: 5 } },
    ];
    for (const device of [null, ...desktopFit.FIT_DEVICES]) {
      for (const show of ['fits', 'tooFast']) {
        for (const percent of [0, 5, 10, 100, -3, 250, 'x', '']) {
          const st = { device, show, percent };
          expect(phoneFit.applySpeedFit(list, st).map((x) => x.name)).toEqual(desktopFit.applySpeedFit(list, st).map((x) => x.name));
          expect(phoneFit.normalizeSpeedFit(st)).toEqual(desktopFit.normalizeSpeedFit(st));
        }
      }
    }
  });
});
