/**
 * @vitest-environment jsdom
 * jsdom on purpose: library.js imports modules that branch on
 * `typeof window` (notes/CLAUDE.md "Test environments").
 */
// Library discovery took 10-20 minutes on a large library before a single
// video showed (Playlists showed at once: they store their paths). The
// Library view now paints the last full scan at launch and scans behind it.
//
// What must hold:
//  - the snapshot paints BEFORE the scan answers, and the grid is usable;
//  - a snapshot is display-only: no association pass, no backend
//    registration, no "provably gone" evidence until the real scan lands;
//  - the real scan replaces it, and is what gets registered and saved;
//  - callers asking for the scanned library wait for that scan;
//  - a snapshot for other sources is never painted.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../renderer/js/toast.js', () => ({ showToast: vi.fn() }));
const { Library } = await import('../../renderer/components/library.js');
const { snapshotKey } = await import('../../renderer/js/library-snapshot.js');

const SOURCES = [{ path: 'C:\\Lib', name: 'Lib' }];
const KEY = snapshotKey({ sources: SOURCES, folderScriptsAsVariants: false });
const vid = (n, extra = {}) => ({ name: n, path: `C:\\Lib\\${n}`, variants: [], ...extra });
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async () => { for (let i = 0; i < 6; i++) await tick(); };

let scans;
let snapshotRead;
let snapshotWrite;

function makeLib({ snapshot = null, sources = SOURCES } = {}) {
  scans = [];
  snapshotRead = vi.fn(async () => snapshot);
  snapshotWrite = vi.fn(async () => true);
  globalThis.window.funsync = {
    ...(globalThis.window.funsync || {}),
    scanDirectory: vi.fn(() => new Promise((resolve) => scans.push(resolve))),
    librarySnapshot: { read: snapshotRead, write: snapshotWrite, clear: vi.fn(async () => {}) },
  };
  const lib = Object.create(Library.prototype);
  lib._settings = { get: (k) => (k === 'library.sources' ? sources : undefined), set: vi.fn() };
  lib._container = null;
  lib._videos = [];
  lib._unavailablePaths = new Set();
  lib._durationCache = new Map();
  lib._videosFromSnapshot = false;
  lib._revalidation = null;
  for (const m of ['_mergeStreams', '_applyManualAssociations', '_hydrateSpeedStatsCache',
    '_hydrateDurationCache', '_registerWithBackend', '_applyFilters', '_showLoadingState',
    '_beginInitialThumbsPhase']) lib[m] = vi.fn();
  return lib;
}

beforeEach(() => { vi.useRealTimers(); });

describe('cold launch with a snapshot for these sources', () => {
  const snapshot = { key: KEY, videos: [vid('Old.mp4', { hasFunscript: true, _manualAssociation: true })] };

  it('paints the snapshot before the scan answers, interactive, display-only', async () => {
    const lib = makeLib({ snapshot });
    const run = lib._scanDirectory('C:\\Lib', {});
    await flush();

    expect(window.funsync.scanDirectory).toHaveBeenCalledTimes(1);   // scanning behind it
    expect(lib._videos.map((v) => v.name)).toEqual(['Old.mp4']);
    expect(lib._videos[0]._manualAssociation).toBe(true);           // stored pairing shown as is
    expect(lib._videosFromSnapshot).toBe(true);
    expect(lib._scanning).toBeFalsy();                               // search / sort / filters work
    expect(lib._showLoadingState).not.toHaveBeenCalled();
    expect(lib._applyFilters).toHaveBeenCalled();
    // Display-only: nothing that acts on evidence ran on it.
    expect(lib._applyManualAssociations).not.toHaveBeenCalled();
    expect(lib._registerWithBackend).not.toHaveBeenCalled();
    expect(lib._isProvablyGone('C:\\Lib\\Anything.mp4')).toBe(false);

    scans[0]({ videos: [vid('Old.mp4'), vid('New.mp4')], failedPaths: [] });
    await run;
    expect(lib._videos.map((v) => v.name)).toEqual(['Old.mp4', 'New.mp4']);
    expect(lib._videosFromSnapshot).toBe(false);
    expect(lib._revalidation).toBeNull();
    expect(lib._applyManualAssociations).toHaveBeenCalledTimes(1);
    expect(lib._registerWithBackend).toHaveBeenCalledTimes(1);
  });

  it('saves the real scan (not the snapshot) for the next launch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lib = makeLib({ snapshot });
    const run = lib._scanDirectory('C:\\Lib', {});
    await vi.advanceTimersByTimeAsync(5000);
    expect(snapshotWrite).not.toHaveBeenCalled();   // nothing new while showing the snapshot
    scans[0]({ videos: [vid('Fresh.mp4')], failedPaths: [] });
    await run;
    await vi.advanceTimersByTimeAsync(5000);
    expect(snapshotWrite).toHaveBeenCalledTimes(1);
    // Sent as JSON text, so the main process never parses or builds it.
    const payload = snapshotWrite.mock.calls[0][0];
    expect(payload.key).toBe(KEY);
    expect(typeof payload.json).toBe('string');
    expect(JSON.parse(payload.json).videos.map((v) => v.name)).toEqual(['Fresh.mp4']);
  });

  it('a non-forced ensureScanned waits for the scan instead of reading the snapshot', async () => {
    const lib = makeLib({ snapshot });
    const run = lib._scanDirectory('C:\\Lib', {});
    await flush();
    let seen = null;
    const waiter = lib.ensureScanned().then(() => { seen = lib._videos.map((v) => v.name); });
    await flush();
    expect(seen).toBeNull();                        // still waiting on the scan
    expect(window.funsync.scanDirectory).toHaveBeenCalledTimes(1);
    scans[0]({ videos: [vid('Real.mp4')], failedPaths: [] });
    await run;
    await waiter;
    expect(seen).toEqual(['Real.mp4']);
    expect(window.funsync.scanDirectory).toHaveBeenCalledTimes(1);   // no second scan
  });

  it('Refresh pressed while the snapshot revalidates runs once more afterwards', async () => {
    const lib = makeLib({ snapshot });
    const run = lib._scanDirectory('C:\\Lib', {});
    await flush();
    lib.refresh();
    await flush();
    expect(window.funsync.scanDirectory).toHaveBeenCalledTimes(1);
    scans[0]({ videos: [vid('A.mp4')], failedPaths: [] });
    await run;
    await flush();
    expect(window.funsync.scanDirectory).toHaveBeenCalledTimes(2);
    scans[1]({ videos: [vid('A.mp4')], failedPaths: [] });
    await flush();
  });

  it('keeps showing the snapshot if the scan fails, and still never registers it', async () => {
    const lib = makeLib({ snapshot });
    window.funsync.scanDirectory = vi.fn(() => Promise.reject(new Error('EIO')));
    await lib._scanDirectory('C:\\Lib', {});
    expect(lib._videos.map((v) => v.name)).toEqual(['Old.mp4']);
    expect(lib._videosFromSnapshot).toBe(true);
    expect(lib._registerWithBackend).not.toHaveBeenCalled();
    expect(lib._scanning).toBe(false);
  });
});

describe('when the snapshot must not be painted', () => {
  it('another sources\' snapshot: the loading state, as before', async () => {
    const other = snapshotKey({ sources: [{ path: 'D:\\Else', name: 'Else' }] });
    const lib = makeLib({ snapshot: { key: other, videos: [vid('Elsewhere.mp4')] } });
    const run = lib._scanDirectory('C:\\Lib', {});
    await flush();
    expect(lib._videos).toEqual([]);
    expect(lib._showLoadingState).toHaveBeenCalled();
    expect(lib._scanning).toBe(true);
    scans[0]({ videos: [vid('A.mp4')], failedPaths: [] });
    await run;
    expect(lib._videos.map((v) => v.name)).toEqual(['A.mp4']);
  });

  it('no snapshot stored: the loading state, as before', async () => {
    const lib = makeLib({ snapshot: null });
    const run = lib._scanDirectory('C:\\Lib', {});
    await flush();
    expect(lib._showLoadingState).toHaveBeenCalled();
    scans[0]({ videos: [vid('A.mp4')], failedPaths: [] });
    await run;
  });

  it('the library already holds this session\'s scan: no snapshot read at all', async () => {
    const lib = makeLib({ snapshot: { key: KEY, videos: [vid('Old.mp4')] } });
    lib._videos = [vid('Current.mp4')];
    const run = lib._scanDirectory('C:\\Lib', {});
    await flush();
    expect(snapshotRead).not.toHaveBeenCalled();
    scans[0]({ videos: [vid('Current.mp4')], failedPaths: [] });
    await run;
  });

  it('a scan with a failed source is not saved as the snapshot', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lib = makeLib({ snapshot: null });
    const run = lib._scanDirectory('C:\\Lib', {});
    await vi.advanceTimersByTimeAsync(0);
    scans[0]({ videos: [vid('A.mp4')], failedPaths: ['C:\\Lib'] });
    await run;
    await vi.advanceTimersByTimeAsync(5000);
    expect(snapshotWrite).not.toHaveBeenCalled();
  });
});

// Review follow-ups on the snapshot paint (2026-12-01).
describe('after a failed revalidation, and around it', () => {
  const snapshot = { key: KEY, videos: [vid('Old.mp4')] };

  it('showing the view again scans again, behind the snapshot, instead of reusing it', async () => {
    const lib = makeLib({ snapshot });
    window.funsync.scanDirectory = vi.fn(() => Promise.reject(new Error('EIO')));
    await lib._scanDirectory('C:\Lib', {});
    expect(lib._videosFromSnapshot).toBe(true);
    lib._lastScanKey = 'C:\Lib';
    // show() must not take the cache path: nothing would ever retry.
    expect(lib._canReuseScan('C:\Lib')).toBe(false);

    // The retry keeps the snapshot on screen (no loading state) and is a
    // revalidation that waiters can follow.
    window.funsync.scanDirectory = vi.fn(() => new Promise((resolve) => scans.push(resolve)));
    scans = [];
    const run = lib._scanDirectory('C:\Lib', {});
    await flush();
    expect(lib._showLoadingState).not.toHaveBeenCalled();
    expect(lib._scanning).toBeFalsy();
    expect(lib._revalidation).not.toBeNull();
    expect(lib._canReuseScan('C:\Lib')).toBe(true);   // a scan runs: the list stands
    scans[0]({ videos: [vid('New.mp4')], failedPaths: [] });
    await run;
    expect(lib._videos.map((v) => v.name)).toEqual(['New.mp4']);
    expect(lib._videosFromSnapshot).toBe(false);
    expect(lib._canReuseScan('C:\Lib')).toBe(true);   // this session's scan now
  });

  it('a this-session scan is reused as before', () => {
    const lib = makeLib();
    lib._videos = [vid('A.mp4')];
    lib._lastScanKey = 'C:\Lib';
    expect(lib._canReuseScan('C:\Lib')).toBe(true);
    expect(lib._canReuseScan('C:\Other')).toBe(false);
  });

  it('a save pending from the last scan never stores a later partial scan under the complete key', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lib = makeLib({ snapshot: null });
    // A complete scan, then an association edit schedules a save.
    const first = lib.ensureScanned({ forceRescan: true });
    await vi.advanceTimersByTimeAsync(0);
    scans[0]({ videos: [vid('A.mp4'), vid('B.mp4')], failedPaths: [] });
    await first;
    await vi.advanceTimersByTimeAsync(5000);
    snapshotWrite.mockClear();
    lib._scheduleSnapshotSave();
    // The next scan loses the source. The pending save fires the moment its
    // list is in place (the earliest point of the window, before the toast's
    // await): it must not save that list under the last scan's key.
    lib._mergeStreams = vi.fn(() => { vi.advanceTimersByTime(5000); });
    const second = lib.ensureScanned({ forceRescan: true });
    await vi.advanceTimersByTimeAsync(0);
    scans[1]({ videos: [vid('A.mp4')], failedPaths: ['C:\Lib'] });
    await second;
    await vi.advanceTimersByTimeAsync(5000);
    expect(lib._mergeStreams).toHaveBeenCalled();
    expect(snapshotWrite).not.toHaveBeenCalled();
  });

  it('the refresh button spins on the header rebuilt by a hide/show, and stops when the scan lands', async () => {
    const lib = makeLib({ snapshot });
    const container = document.createElement('div');
    container.innerHTML = '<button class="library__refresh-btn"></button>';
    lib._container = container;
    const run = lib._scanDirectory('C:\Lib', {});
    await flush();
    expect(container.querySelector('.library__refresh-btn').classList.contains('library__refresh-btn--spinning')).toBe(true);

    // hide/show rebuilds the header: the old button is gone. The rebuild
    // spins the new one while a revalidation runs (as `_renderWithHeader`).
    container.innerHTML = '<button class="library__refresh-btn"></button>';
    const fresh = container.querySelector('.library__refresh-btn');
    if (lib._revalidation) fresh.classList.add('library__refresh-btn--spinning');
    expect(fresh.classList.contains('library__refresh-btn--spinning')).toBe(true);

    scans[0]({ videos: [vid('A.mp4')], failedPaths: [] });
    await run;
    expect(fresh.classList.contains('library__refresh-btn--spinning')).toBe(false);
  });
});
