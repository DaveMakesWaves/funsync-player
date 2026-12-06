/**
 * @vitest-environment jsdom
 * jsdom on purpose: library.js imports modules that branch on
 * `typeof window` (notes/CLAUDE.md "Test environments").
 */
// The library shows the scan's list before its sizes and dates are read
// (2026-12-01: those stats were a minute of a cold scan on an SMB share).
// What must hold:
//  - the scan is asked without stats, and ensureScanned does not wait for them;
//  - they land on the same video objects, in order;
//  - until then a video keeps the date the list before had for it (display
//    and sort only), never the size (the Stash check and sync go by it);
//  - when they land: the backend gets them, the snapshot is saved WITH them
//    (never before), a Recently Added sort is redrawn, 'library:stats' fires;
//  - a newer scan's list is never touched by an older scan's late stats;
//  - whenStatsReady waits for the scan behind a snapshot and then its stats.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../renderer/js/toast.js', () => ({ showToast: vi.fn() }));
const { Library } = await import('../../renderer/components/library.js');
const { snapshotKey } = await import('../../renderer/js/library-snapshot.js');
const { eventBus } = await import('../../renderer/js/event-bus.js');

const SOURCES = [{ path: 'C:\\Lib', name: 'Lib' }];
const KEY = snapshotKey({ sources: SOURCES, folderScriptsAsVariants: false });
const P = (n) => `C:\\Lib\\${n}`;
const vid = (n, extra = {}) => ({ name: n, path: P(n), variants: [], dateAdded: 0, size: null, ...extra });
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async () => { for (let i = 0; i < 6; i++) await tick(); };

let scans;
let stats;
let snapshotWrite;
let statsEvents;
let off;

function makeLib({ snapshot = null, sortKey = 'name:asc' } = {}) {
  scans = [];
  stats = [];
  snapshotWrite = vi.fn(async () => true);
  globalThis.window.funsync = {
    scanDirectory: vi.fn(() => new Promise((resolve) => scans.push(resolve))),
    statVideos: vi.fn((paths) => new Promise((resolve, reject) => stats.push({ paths, resolve, reject }))),
    librarySnapshot: { read: vi.fn(async () => snapshot), write: snapshotWrite, clear: vi.fn(async () => {}) },
  };
  const lib = Object.create(Library.prototype);
  lib._settings = { get: (k) => (k === 'library.sources' ? SOURCES : undefined), set: vi.fn() };
  lib._container = null;
  lib._videos = [];
  lib._unavailablePaths = new Set();
  lib._durationCache = new Map();
  lib._videosFromSnapshot = false;
  lib._revalidation = null;
  lib._statsFill = null;
  lib._sortKey = sortKey;
  for (const m of ['_mergeStreams', '_applyManualAssociations', '_hydrateSpeedStatsCache',
    '_hydrateDurationCache', '_registerWithBackend', '_applyFilters', '_showLoadingState',
    '_beginInitialThumbsPhase']) lib[m] = vi.fn();
  return lib;
}

beforeEach(() => {
  vi.useRealTimers();
  statsEvents = [];
  off = eventBus.on('library:stats', (p) => statsEvents.push(p));
});
afterEach(() => { if (typeof off === 'function') off(); });

describe('the scan shows before its sizes and dates', () => {
  it('asks the scan without stats and resolves before they land', async () => {
    const lib = makeLib();
    const done = lib.ensureScanned({ forceRescan: true });
    await flush();
    expect(window.funsync.scanDirectory).toHaveBeenCalledWith('C:\\Lib', { 'C:\\Lib': 'Lib' }, { withStats: false });
    scans[0]({ videos: [vid('A.mp4'), vid('B.mp4')], failedPaths: [] });
    await done;                                            // not waiting on stats
    expect(lib._videos.map((v) => v.name)).toEqual(['A.mp4', 'B.mp4']);
    expect(lib._videos.map((v) => v.size)).toEqual([null, null]);
    expect(stats).toHaveLength(1);
    expect(stats[0].paths).toEqual([P('A.mp4'), P('B.mp4')]);
    expect(lib._statsFill).not.toBeNull();
  });

  it('fills them on the same objects in order, then registers, saves with them and announces', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lib = makeLib();
    const done = lib.ensureScanned({ forceRescan: true });
    await vi.advanceTimersByTimeAsync(0);
    scans[0]({ videos: [vid('A.mp4'), vid('B.mp4')], failedPaths: [] });
    await done;
    const [a, b] = lib._videos;
    expect(lib._registerWithBackend).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(snapshotWrite).not.toHaveBeenCalled();          // never without the sizes
    stats[0].resolve([{ dateAdded: 111, size: 10 }, { dateAdded: 222, size: 20 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(lib._videos[0]).toBe(a);
    expect([a.dateAdded, a.size, b.dateAdded, b.size]).toEqual([111, 10, 222, 20]);
    expect(lib._statsFill).toBeNull();
    expect(lib._registerWithBackend).toHaveBeenCalledTimes(2);
    expect(statsEvents).toEqual([{ count: 2 }]);
    expect(lib._applyFilters).not.toHaveBeenCalled();     // sorted by name: nothing moves
    await vi.advanceTimersByTimeAsync(5000);
    expect(snapshotWrite).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(snapshotWrite.mock.calls[0][0].json).videos;
    expect(saved.map((v) => [v.name, v.size, v.dateAdded])).toEqual([['A.mp4', 10, 111], ['B.mp4', 20, 222]]);
  });

  it('a Recently Added sort is redrawn when the dates land', async () => {
    const lib = makeLib({ sortKey: 'dateAdded:desc' });
    const done = lib.ensureScanned({ forceRescan: true });
    await flush();
    scans[0]({ videos: [vid('A.mp4')], failedPaths: [] });
    await done;
    lib._applyFilters.mockClear();
    stats[0].resolve([{ dateAdded: 5, size: 1 }]);
    await flush();
    expect(lib._applyFilters).toHaveBeenCalledTimes(1);
  });

  it('until then a video keeps the date the list before had, never its size', async () => {
    const lib = makeLib();
    const first = lib.ensureScanned({ forceRescan: true });
    await flush();
    scans[0]({ videos: [vid('A.mp4')], failedPaths: [] });
    await first;
    stats[0].resolve([{ dateAdded: 777, size: 99 }]);
    await flush();
    // Refresh: the new scan's A has no stats yet.
    const second = lib.ensureScanned({ forceRescan: true });
    await flush();
    scans[1]({ videos: [vid('A.mp4'), vid('New.mp4')], failedPaths: [] });
    await second;
    const [a, n] = lib._videos;
    expect([a.dateAdded, a.size]).toEqual([777, null]);
    expect([n.dateAdded, n.size]).toEqual([0, null]);
  });

  it('a failed read leaves both unknown (no carried-over date) and still saves and announces', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lib = makeLib();
    lib._videosByPath = new Map([[P('A.mp4'), { path: P('A.mp4'), dateAdded: 777, size: 99 }]]);
    const done = lib.ensureScanned({ forceRescan: true });
    await vi.advanceTimersByTimeAsync(0);
    scans[0]({ videos: [vid('A.mp4')], failedPaths: [] });
    await done;
    expect(lib._videos[0].dateAdded).toBe(777);
    stats[0].reject(new Error('IPC gone'));
    await vi.advanceTimersByTimeAsync(0);
    expect([lib._videos[0].dateAdded, lib._videos[0].size]).toEqual([0, null]);
    expect(statsEvents).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(snapshotWrite).toHaveBeenCalledTimes(1);
  });

  it('an older scan\'s late stats never touch or announce the newer list', async () => {
    const lib = makeLib();
    const first = lib.ensureScanned({ forceRescan: true });
    await flush();
    scans[0]({ videos: [vid('A.mp4')], failedPaths: [] });
    await first;
    const second = lib.ensureScanned({ forceRescan: true });
    await flush();
    scans[1]({ videos: [vid('A.mp4')], failedPaths: [] });
    await second;
    const current = lib._videos[0];
    lib._registerWithBackend.mockClear();
    stats[0].resolve([{ dateAdded: 1, size: 1 }]);           // the first scan's
    await flush();
    expect([current.dateAdded, current.size]).toEqual([0, null]);
    expect(lib._registerWithBackend).not.toHaveBeenCalled();
    expect(statsEvents).toEqual([]);
    expect(lib._statsFill).not.toBeNull();                  // still the second's
    stats[1].resolve([{ dateAdded: 2, size: 2 }]);
    await flush();
    expect([current.dateAdded, current.size]).toEqual([2, 2]);
    expect(statsEvents).toEqual([{ count: 1 }]);
  });

  it('without the bridge (an older main) the scan carries its own stats, as before', async () => {
    const lib = makeLib();
    delete window.funsync.statVideos;
    const done = lib.ensureScanned({ forceRescan: true });
    await flush();
    expect(window.funsync.scanDirectory.mock.calls[0]).toEqual(['C:\\Lib', { 'C:\\Lib': 'Lib' }]);
    scans[0]({ videos: [vid('A.mp4', { size: 3, dateAdded: 4 })], failedPaths: [] });
    await done;
    expect(lib._statsFill).toBeNull();
    expect([lib._videos[0].size, lib._videos[0].dateAdded]).toEqual([3, 4]);
  });
});

describe('whenStatsReady', () => {
  it('waits for the scan behind a snapshot, then for its stats', async () => {
    const snapshot = { key: KEY, videos: [vid('Old.mp4', { size: 5, dateAdded: 6 })] };
    const lib = makeLib({ snapshot });
    const run = lib._scanDirectory('C:\\Lib', {});
    await flush();
    expect(lib._videosFromSnapshot).toBe(true);
    let ready = false;
    const wait = lib.whenStatsReady().then(() => { ready = true; });
    await flush();
    expect(ready).toBe(false);                               // the snapshot is not the scan
    scans[0]({ videos: [vid('Old.mp4')], failedPaths: [] });
    await run;
    await flush();
    expect(ready).toBe(false);                               // the scan, but not its sizes
    expect(lib._videos[0].dateAdded).toBe(6);                // the snapshot's date meanwhile
    expect(lib._videos[0].size).toBeNull();                  // never its size
    stats[0].resolve([{ dateAdded: 8, size: 9 }]);
    await wait;
    expect([lib._videos[0].dateAdded, lib._videos[0].size]).toEqual([8, 9]);
  });

  it('resolves at once with nothing pending', async () => {
    const lib = makeLib();
    await expect(lib.whenStatsReady()).resolves.toBeUndefined();
  });
});
