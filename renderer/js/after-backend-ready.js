// Run something once the backend has started.
//
// A few start-up requests go from the page straight to the backend
// (http://127.0.0.1:<port>): the library, groupings and tag registers, and the
// phone remote's observer socket. Since Electron 45 (Chromium 156) such a
// connection is refused AT ONCE while uvicorn is not listening yet; Electron 41
// waited out Windows' loopback retry, about a second, so the first attempt
// landed just as the backend came up. Refused, they fell into their 2 s retry
// and, for one, the start-up speed badges came a poll later (found 2026-12-08
// in the Electron 41 -> 45 update). Main knows when the backend is up
// (`backend-ready`, the same promise its own backend calls wait for).
//
// Where that answer is not available (tests, a preload without it) the
// function runs at once, as before. It also runs when the wait fails: every
// caller retries on its own.

/**
 * @param {() => void} fn
 * @param {{backendReady?: () => Promise<unknown>}} [api] window.funsync
 */
export function afterBackendReady(fn, api = globalThis.window?.funsync) {
  let ready = null;
  try { ready = typeof api?.backendReady === 'function' ? api.backendReady() : null; } catch { ready = null; }
  if (ready && typeof ready.then === 'function') {
    const run = () => { fn(); };
    ready.then(run, run);
    return;
  }
  fn();
}
