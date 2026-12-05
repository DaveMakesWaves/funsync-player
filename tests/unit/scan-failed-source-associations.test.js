// jsdom on purpose (no node docblock): library.js imports i18n.js, which
// branches on `typeof window`. See notes/CLAUDE.md "Test environments".
//
// A scan with a failed source showed its "Source unavailable" toast with
// `await import('../js/toast.js')`, between replacing `_videos` and applying
// the manual associations. Anything that ran in that await (a search, a sort,
// a render) saw the new list with every hand-made pairing missing. While a
// scan hides the grid nobody sees it, but a library that stays usable during a
// rescan can draw it. The fix shows the toast without awaiting it; these tests
// pin both halves: no gap, and the toast still appears.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../renderer/js/toast.js', () => ({ showToast: vi.fn() }));

const { showToast } = await import('../../renderer/js/toast.js');
const { Library } = await import('../../renderer/components/library.js');

const ONLINE = 'D:\\Videos\\online';
const OFFLINE = 'E:\\Offline';

/** A Library with real methods and only the collaborators ensureScanned needs. */
function scannedLibrary(scanResult) {
  const lib = Object.create(Library.prototype);
  lib._settings = {
    get: (k) => (k === 'library.sources'
      ? [{ id: 's1', name: 'online', path: ONLINE, enabled: true }, { id: 's2', name: 'Offline', path: OFFLINE, enabled: true }]
      : undefined),
  };
  lib._unavailablePaths = new Set();
  lib._durationCache = new Map();
  lib._hydrateSpeedStatsCache = vi.fn();
  lib._hydrateDurationCache = vi.fn();
  lib._registerWithBackend = vi.fn();
  window.funsync = { scanDirectory: vi.fn().mockResolvedValue(scanResult) };
  return lib;
}

const scanWithFailedSource = () => ({
  videos: [{ name: 'Clip.mp4', path: `${ONLINE}\\Clip.mp4`, variants: [] }],
  unmatchedFunscripts: [],
  allFunscripts: [],
  failedPaths: [OFFLINE],
  skippedPaths: [],
});

/**
 * Records, for each new list put in `_videos`, whether the manual associations
 * had been applied by the time anything else could run: a microtask queued at
 * the swap runs at the first await after it, before any await's continuation.
 */
function probeSwapToAssociations(lib) {
  const seen = [];
  let applied = false;
  let videos;
  lib._applyManualAssociations = vi.fn(() => { applied = true; });
  Object.defineProperty(lib, '_videos', {
    configurable: true,
    get: () => videos,
    set(v) {
      videos = v;
      applied = false;
      queueMicrotask(() => seen.push(applied));
    },
  });
  return seen;
}

beforeEach(() => {
  showToast.mockClear();
});

describe('a scan with a failed source applies manual associations with the new list', () => {
  it('leaves no moment where the new list is in place without its associations', async () => {
    const lib = scannedLibrary(scanWithFailedSource());
    const seen = probeSwapToAssociations(lib);

    await lib.ensureScanned({ forceRescan: true });

    expect(lib._applyManualAssociations).toHaveBeenCalledTimes(1);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen, 'a swap of _videos was observable before _applyManualAssociations ran').not.toContain(false);
  });

  it('holds when every source scanned too', async () => {
    const lib = scannedLibrary({ ...scanWithFailedSource(), failedPaths: [] });
    const seen = probeSwapToAssociations(lib);

    await lib.ensureScanned({ forceRescan: true });

    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain(false);
  });

  it('still shows the "Source unavailable" toast, naming the failed source', async () => {
    const lib = scannedLibrary(scanWithFailedSource());

    await lib.ensureScanned({ forceRescan: true });

    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
    const [message, type, ms] = showToast.mock.calls[0];
    expect(message).toContain('Offline');
    expect(type).toBe('warn');
    expect(ms).toBe(5000);
    expect(lib._failedScanPaths).toEqual(new Set([OFFLINE]));
  });

  it('shows no toast when every source scanned', async () => {
    const lib = scannedLibrary({ ...scanWithFailedSource(), failedPaths: [] });

    await lib.ensureScanned({ forceRescan: true });
    await new Promise((r) => setTimeout(r, 0));

    expect(showToast).not.toHaveBeenCalled();
  });
});
