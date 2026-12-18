/**
 * @vitest-environment node
 * No DOM required: a pure helper plus text checks of the files that use it.
 * See notes/CLAUDE.md "Test environments" before changing this or adding DOM here.
 */
// The start-up requests that go straight to the backend wait until it listens
// (2026-12-08, the Electron 41 -> 45 update). Since Electron 45 a connection to
// 127.0.0.1 before uvicorn listens is refused at once; on 41 Windows' loopback
// retry held it about a second, until the backend came up. Refused, the library
// register fell into its 2 s retry, the backend's speed pass started late, and
// the start-up speed-stats poll missed one round: speed badges 2.3 s later on
// every start (measured: 3.7-4.0 s against 1.3-1.4 s on 41, same code).
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterBackendReady } from '../../renderer/js/after-backend-ready.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

describe('afterBackendReady', () => {
  it('runs at once where main gives no answer (tests, an older preload)', () => {
    const fn = vi.fn();
    afterBackendReady(fn, {});
    expect(fn).toHaveBeenCalledTimes(1);
    afterBackendReady(fn, undefined);
    expect(fn).toHaveBeenCalledTimes(2);
    afterBackendReady(fn, { backendReady: () => undefined });
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('waits for the backend, then runs once', async () => {
    let open;
    const ready = new Promise((r) => { open = r; });
    const fn = vi.fn();
    afterBackendReady(fn, { backendReady: () => ready });
    await Promise.resolve();
    expect(fn).not.toHaveBeenCalled();
    open(true);
    await ready; await Promise.resolve();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(); // never handed the IPC answer (attempt(tryNo) must start at 0)
  });

  it('still runs when the wait fails or throws: every caller retries by itself', async () => {
    const fn = vi.fn();
    const failed = Promise.reject(new Error('ipc gone'));
    afterBackendReady(fn, { backendReady: () => failed });
    await failed.catch(() => {}); await Promise.resolve();
    expect(fn).toHaveBeenCalledTimes(1);
    afterBackendReady(fn, { backendReady: () => { throw new Error('no handler'); } });
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('wiring', () => {
  it('main answers backend-ready from the promise its own backend calls wait for', () => {
    const main = read('electron/main.js');
    const h = main.slice(main.indexOf("ipcMain.handle('backend-ready'"));
    expect(h.length).toBeGreaterThan(0);
    expect(h.slice(0, 300)).toMatch(/await _backendReadyPromise/);
  });

  it('the preload exposes it', () => {
    expect(read('electron/preload.js')).toMatch(/backendReady: \(\) => ipcRenderer\.invoke\('backend-ready'\)/);
  });

  it('the three registers and the observer socket make their first try through it', () => {
    const app = read('renderer/js/app.js');
    const lib = read('renderer/components/library.js');
    expect(app).toMatch(/import \{ afterBackendReady \} from '\.\/after-backend-ready\.js';/);
    expect(lib).toMatch(/import \{ afterBackendReady \} from '\.\.\/js\/after-backend-ready\.js';/);
    // no register starts with a bare attempt(0) any more
    expect(app).not.toMatch(/\n {4}attempt\(0\);/);
    expect(lib).not.toMatch(/\n {4}attempt\(0\);/);
    expect(app.match(/afterBackendReady\(\(\) => attempt\(0\)\)/g)).toHaveLength(2);
    expect(lib.match(/afterBackendReady\(\(\) => attempt\(0\)\)/g)).toHaveLength(1);
    expect(app).toMatch(/afterBackendReady\(\(\) => \{\s+this\.remoteBridge\?\.connect\(\);/);
  });
});
