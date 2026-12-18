/**
 * jsdom on purpose: library.js imports modules that branch on `typeof window`.
 */
// The library's side of "Added to library" / "Last updated" and the phone's
// Most Played and EroScripts-post filter (2026-12-10): the REAL Library
// methods on a bare instance. `_fillLibraryTimes` sends every video's
// signature and scripts to main and puts the dates on the videos; an edit is
// checked a moment later (no new videos recorded then); the backend
// registration carries the play count and the post link.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { Library } = await import('../../renderer/components/library.js');

const SOURCES = [{ path: 'C:\\Lib', name: 'Lib', enabled: true }, { path: 'D:\\Gone', name: 'Gone', enabled: true }];
const vid = (n, extra = {}) => ({ name: n, path: `C:\\Lib\\${n}`, variants: [], hasFunscript: true, funscriptPath: `C:\\Lib\\${n}.funscript`, dateAdded: 1000, ...extra });

let settings;
function makeLib(videos) {
  const lib = Object.create(Library.prototype);
  settings = {
    'library.sources': SOURCES,
    'library.userTags': { 'C:\\Lib\\A.mp4': ['pov'] },
    'library.playCounts': { 'C:\\Lib\\A.mp4': { count: 4, lastAt: 1 } },
    'library.scriptTags': {},
  };
  lib._settings = { get: (k) => settings[k], set: vi.fn((k, val) => { settings[k] = val; }), getVideoCategories: () => [] };
  lib._videos = videos;
  lib._failedScanPaths = new Set(['D:\\Gone']);
  lib._unavailablePaths = new Set();
  lib._scanning = false;
  lib._sortKey = 'addedAt:desc';
  lib._applyFilters = vi.fn();
  return lib;
}

let posted;
beforeEach(() => {
  posted = [];
  globalThis.window.funsync = {
    libraryTimes: vi.fn(async ({ videos }) => Object.fromEntries(videos.map((x) => [x.path, { addedAt: 500, editedAt: 2000, scriptsAt: 1500 }]))),
  };
  globalThis.fetch = vi.fn(async (_url, init) => { posted.push(JSON.parse(init.body)); return { ok: true }; });
});
afterEach(() => { delete globalThis.fetch; vi.useRealTimers(); });

describe('_fillLibraryTimes', () => {
  it('sends each video\u2019s signature and scripts, the sources and which scanned, and puts the dates on', async () => {
    const lib = makeLib([vid('A.mp4'), vid('B.mp4', { variants: [{ path: 'C:\\Lib\\B (Soft).funscript' }] }), { name: 'S', path: 'stream:x', _stream: true }]);
    expect(await lib._fillLibraryTimes(lib._videos, { full: true })).toBe(true);
    const arg = window.funsync.libraryTimes.mock.calls[0][0];
    expect(arg.full).toBe(true);
    expect(arg.configuredRoots).toEqual(['C:\\Lib', 'D:\\Gone']);
    expect(arg.scannedRoots).toEqual(['C:\\Lib']);                     // D:\Gone failed this pass
    expect(arg.videos.map((x) => x.path)).toEqual(['C:\\Lib\\A.mp4', 'C:\\Lib\\B.mp4']);   // no stream
    expect(arg.videos[1].scripts).toEqual(['C:\\Lib\\B.mp4.funscript', 'C:\\Lib\\B (Soft).funscript']);
    expect(arg.videos[0].sig).not.toBe(arg.videos[1].sig);             // A has a tag, B none
    expect(lib._videos[0]).toMatchObject({ addedAt: 500, updatedAt: 2000 });
  });

  it('main not answering: nothing changes, never throws', async () => {
    window.funsync.libraryTimes = vi.fn(async () => { throw new Error('boom'); });
    const lib = makeLib([vid('A.mp4')]);
    expect(await lib._fillLibraryTimes(lib._videos)).toBe(false);
    expect(lib._videos[0].addedAt).toBeUndefined();
    delete window.funsync.libraryTimes;
    expect(await lib._fillLibraryTimes(lib._videos)).toBe(false);
  });

  it('an edit: checked a moment after the last change, as a partial check; a Last updated sort redraws', async () => {
    vi.useFakeTimers();
    const lib = makeLib([vid('A.mp4')]);
    lib._sortKey = 'updatedAt:desc';
    lib._registerWithBackend = vi.fn();
    lib._scheduleTimesCheck();
    lib._scheduleTimesCheck();
    await vi.advanceTimersByTimeAsync(1600);
    expect(window.funsync.libraryTimes).toHaveBeenCalledTimes(1);
    expect(window.funsync.libraryTimes.mock.calls[0][0].full).toBe(false);
    expect(lib._applyFilters).toHaveBeenCalled();
    expect(lib._registerWithBackend).toHaveBeenCalled();
  });
});

describe('the backend registration', () => {
  it('carries the play count and the post link the desktop decided', async () => {
    const lib = makeLib([vid('A.mp4'), vid('B.mp4')]);
    settings['library.scriptTags'] = {
      'C:\\Lib\\B.mp4': { tags: ['x'], topicId: 5, topicUrl: 'https://discuss.eroscripts.com/t/5', title: 'T', creator: 'c', scriptPath: 'C:\\Lib\\B.mp4.funscript', match: 'download', source: 'download', savedAt: 1, fetchedAt: 1, stale: false },
    };
    lib._registerWithBackend();
    await vi.waitFor(() => expect(posted.length).toBe(1));
    const byName = Object.fromEntries(posted[0].videos.map((x) => [x.name, x]));
    expect(byName['A.mp4'].playCount).toBe(4);
    expect(byName['B.mp4'].playCount).toBeUndefined();
    expect(byName['B.mp4'].hasPost).toBe(true);
    expect(byName['A.mp4'].hasPost).toBeUndefined();
  });

  it('a new play re-registers once, a little later (not once per play)', async () => {
    vi.useFakeTimers();
    const lib = makeLib([vid('A.mp4')]);
    lib._registerWithBackend = vi.fn();
    lib._schedulePlayCountRegister();
    lib._schedulePlayCountRegister();
    await vi.advanceTimersByTimeAsync(9000);
    expect(lib._registerWithBackend).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(lib._registerWithBackend).toHaveBeenCalledTimes(1);
  });
});
