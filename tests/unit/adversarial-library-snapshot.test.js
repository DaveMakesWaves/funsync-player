/**
 * @vitest-environment jsdom
 * jsdom on purpose: library.js imports modules that branch on `typeof window`.
 */
// Adversarial QA of the library snapshot (stale-while-revalidate) slice.
// Each test asserts the contract the PR states (library-snapshot.js header,
// `_paintFromSnapshot` doc comment): a snapshot is display-only, one scan at
// a time, callers of ensureScanned() never get the snapshot as "the scan",
// and the store's newest operation wins. Red = the code breaks that contract.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../renderer/js/toast.js', () => ({ showToast: vi.fn() }));
const { Library } = await import('../../renderer/components/library.js');
const { snapshotKey } = await import('../../renderer/js/library-snapshot.js');
const require_ = createRequire(import.meta.url);
const { createLibrarySnapshotStore } = require_('../../electron/library-snapshot.js');

const SOURCES = [{ path: 'C:\\Lib', name: 'Lib' }];
const KEY = snapshotKey({ sources: SOURCES, folderScriptsAsVariants: false });
const vid = (n, extra = {}) => ({ name: n, path: `C:\\Lib\\${n}`, variants: [], ...extra });
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async () => { for (let i = 0; i < 8; i++) await tick(); };
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

let scans;
let readGate;

function makeLib({ snapshot, gateRead = false, stub = [] } = {}) {
  scans = [];
  readGate = gateRead ? deferred() : null;
  globalThis.window.funsync = {
    scanDirectory: vi.fn(() => new Promise((resolve, reject) => scans.push({ resolve, reject }))),
    librarySnapshot: {
      read: vi.fn(async () => { if (readGate) await readGate.p; return snapshot; }),
      write: vi.fn(async () => true),
      clear: vi.fn(async () => {}),
    },
  };
  const lib = Object.create(Library.prototype);
  lib._settings = { get: (k) => (k === 'library.sources' ? SOURCES : undefined), set: vi.fn() };
  lib._container = null;
  lib._videos = [];
  lib._unavailablePaths = new Set();
  lib._durationCache = new Map();
  lib._videosFromSnapshot = false;
  lib._revalidation = null;
  const stubs = ['_mergeStreams', '_applyManualAssociations', '_hydrateSpeedStatsCache',
    '_hydrateDurationCache', '_applyFilters', '_showLoadingState', '_beginInitialThumbsPhase', ...stub];
  for (const m of stubs) lib[m] = vi.fn();
  return lib;
}

const SNAP = { key: KEY, videos: [vid('Old.mp4'), vid('Deleted.mp4')] };
const REAL = { videos: [vid('Old.mp4')], failedPaths: [] };

beforeEach(() => { vi.useRealTimers(); });

describe('Q2 concurrency', () => {
  it('2a: Refresh pressed while the snapshot is being read does not start a second concurrent scan', async () => {
    const lib = makeLib({ snapshot: SNAP, gateRead: true, stub: ['_registerWithBackend'] });
    const first = lib._scanDirectory('C:\\Lib', {});
    await flush();                      // _paintFromSnapshot is awaiting the IPC read
    const second = lib.refresh();       // old code: _scanning was already true here -> deferred
    await flush();
    readGate.resolve();
    await flush();
    // Contract: one scan in flight (the press is queued via _refreshAgain).
    expect(window.funsync.scanDirectory).toHaveBeenCalledTimes(1);
    // ...and the painted snapshot is not swapped for a loading state.
    expect(lib._showLoadingState).toHaveBeenCalledTimes(0);
    for (const s of scans) s.resolve(REAL);
    await first; await second; await flush();
    for (const s of scans) s.resolve(REAL);
    await flush();
  });

  it('2f: a non-forced ensureScanned() already in flight when the snapshot paints never resolves onto the snapshot', async () => {
    const lib = makeLib({ snapshot: SNAP, stub: ['_registerWithBackend'] });
    let fromSnapshotWhenDone = null;
    let namesWhenDone = null;
    const vrWaiter = lib.ensureScanned().then(() => {   // e.g. app.js:2767 VR match at startup
      fromSnapshotWhenDone = lib._videosFromSnapshot;
      namesWhenDone = lib._videos.map((v) => v.name);
    });
    await flush();
    const show = lib._scanDirectory('C:\\Lib', {});    // Library opened: paints, revalidates
    await flush();
    expect(lib._videosFromSnapshot).toBe(true);
    scans[0].resolve(REAL);                            // the VR caller's scan lands (gen dropped)
    await vrWaiter;
    expect(fromSnapshotWhenDone).toBe(false);
    expect(namesWhenDone).toEqual(['Old.mp4']);        // not Old + Deleted from the snapshot
    scans[1].resolve(REAL);
    await show;
  });

  it('2e (holds): a non-forced ensureScanned waiting on a revalidation that throws scans for itself', async () => {
    const lib = makeLib({ snapshot: SNAP, stub: ['_registerWithBackend'] });
    const show = lib._scanDirectory('C:\\Lib', {});
    await flush();
    const waiter = lib.ensureScanned();
    await flush();
    expect(window.funsync.scanDirectory).toHaveBeenCalledTimes(1);
    scans[0].reject(new Error('EIO'));
    await show;
    await flush();
    expect(window.funsync.scanDirectory).toHaveBeenCalledTimes(2);
    scans[1].resolve(REAL);
    await waiter;
    expect(lib._videosFromSnapshot).toBe(false);
    expect(lib._videos.map((v) => v.name)).toEqual(['Old.mp4']);
  });

  it('2b: a non-forced ensureScanned() continuing in the microtask gap after the paint (before _revalidation is set) does not start a duplicate scan', async () => {
    const lib = makeLib({ snapshot: SNAP, stub: ['_registerWithBackend'] });
    let seenRevalidation = 'unset';
    let dup = null;
    lib._applyFilters = vi.fn(() => {
      // Any promise continuation that lands here (between _paintFromSnapshot
      // returning true and `this._revalidation = scan`) sees the gap.
      queueMicrotask(() => { seenRevalidation = lib._revalidation; dup = lib.ensureScanned(); });
    });
    const show = lib._scanDirectory('C:\\Lib', {});
    await flush();
    expect(seenRevalidation).toBeInstanceOf(Promise);
    expect(window.funsync.scanDirectory).toHaveBeenCalledTimes(1);
    for (const s of scans) s.resolve(REAL);
    await show; await dup; await flush();
    for (const s of scans) s.resolve(REAL);
    await flush();
  });
});

describe('Q1 display-only', () => {
  let fetchSpy;
  beforeEach(() => { fetchSpy = vi.fn(() => Promise.resolve({ ok: true })); globalThis.fetch = fetchSpy; });
  afterEach(() => { delete globalThis.fetch; });

  it('_registerWithBackend (app.js:5520 on an association edit, 5786 on backend restart, library.js bulk assign) never POSTs snapshot videos', async () => {
    const lib = makeLib({ snapshot: SNAP });
    const show = lib._scanDirectory('C:\\Lib', {});
    await flush();
    expect(lib._videosFromSnapshot).toBe(true);
    // What app.js scheduleVideos does 400 ms after `library.associations` changes:
    if (lib._videos?.length) lib._registerWithBackend();
    await flush();
    const posted = fetchSpy.mock.calls.map(([, init]) => JSON.parse(init.body).videos.map((v) => v.name));
    expect(posted).toEqual([]);
    scans[0].resolve(REAL);
    await show;
  });

  it('after a FAILED revalidation the snapshot still never reaches the backend', async () => {
    const lib = makeLib({ snapshot: SNAP });
    const show = lib._scanDirectory('C:\\Lib', {});
    await flush();
    scans[0].reject(new Error('EIO'));
    await show;
    expect(lib._videosFromSnapshot).toBe(true);
    expect(lib._revalidation).toBeNull();
    expect(lib._isProvablyGone('C:\\Lib\\Deleted.mp4')).toBe(false);
    if (lib._videos?.length) lib._registerWithBackend();   // backend restart, app.js:5786
    await flush();
    const posted = fetchSpy.mock.calls.map(([, init]) => JSON.parse(init.body).videos.map((v) => v.name));
    expect(posted).toEqual([]);
  });
});

describe('Q3 snapshot store', () => {
  let tmp;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-adv-snap-')); });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const quiet = { info() {}, warn() {} };

  it('a write issued after clear() started, and reported written, is on disk afterwards', async () => {
    const store = createLibrarySnapshotStore({ dir: tmp, log: quiet });
    await store.write({ key: 'k', videos: [{ path: '/old.mp4' }] });
    const realRm = fs.promises.rm.bind(fs.promises);
    vi.spyOn(fs.promises, 'rm').mockImplementation(async (...a) => {
      await new Promise((r) => setTimeout(r, 50));    // a slow delete (AV scanner, NAS userData)
      return realRm(...a);
    });
    const cleared = store.clear();
    const wrote = store.write({ key: 'k', videos: [{ path: '/new.mp4' }] });
    expect(await wrote).toBe(true);
    await cleared;
    const got = await store.read('k');
    expect(got?.videos.map((v) => v.path)).toEqual(['/new.mp4']);
  });

  it('(holds) a write queued before clear() is dropped and the file stays gone', async () => {
    const store = createLibrarySnapshotStore({ dir: tmp, log: quiet });
    await store.write({ key: 'k', videos: [{ path: '/a.mp4' }] });
    const w = store.write({ key: 'k', videos: [{ path: '/b.mp4' }] });
    await store.clear();
    expect(await w).toBe(false);
    expect(fs.existsSync(store.file)).toBe(false);
    expect(fs.readdirSync(tmp)).toEqual([]);
  });
});
