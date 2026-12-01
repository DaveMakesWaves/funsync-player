'use strict';

// The library's last scan result, kept on disk so the Library view can paint
// at launch without waiting for a scan (stale-while-revalidate).
//
// Why: the Library showed a loading state until the full scan finished, and
// on a big or networked library that took minutes, while Playlists (which
// store their paths) showed at once. Now the renderer paints this snapshot
// immediately and the real scan replaces it when it finishes.
//
// What it is NOT: evidence of anything. The renderer treats a snapshot as
// display-only. No association pass, re-home, prune or backend registration
// ever runs on it. Those still run on the real scan's result only, so a stale
// snapshot can at worst show a removed video for the length of one scan,
// never delete or move a user's data.
//
// A regenerable cache: deleting the file costs one cold launch, nothing else.
// It lives in userData (so portable mode keeps it next to the exe) and is not
// part of data export or backup.

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'library-snapshot.json';
/**
 * Bump when the stored shape changes; an older file is then ignored.
 * 2: a one-line header ({version, key, savedAt}), a newline, then the body.
 */
const SNAPSHOT_VERSION = 2;
/**
 * A sanity cap, not a quota. ~100k videos is ~56 MB (555 bytes a video on a
 * real 23k-video library); anything bigger is far more likely a corrupt file
 * than a library.
 */
const MAX_BYTES = 256 * 1024 * 1024;

/**
 * The main process never parses or builds the body. A snapshot is tens of MB
 * on a large library, and JSON.parse plus the IPC clone of the parsed object
 * ran on the main thread: ~250 ms for 12.8 MB, seconds near the cap, with the
 * whole app frozen. The key and version sit in a one-line header, so `readRaw`
 * checks them and hands the body to the renderer as a string (a cheap copy),
 * and the renderer parses it off the main thread. `write` takes the body the
 * renderer already serialized. JSON.stringify never emits a raw newline, so
 * the first one ends the header.
 *
 * @param {object} opts
 * @param {string} opts.dir  folder that holds the snapshot file (userData)
 * @param {object} [opts.log]  logger with info/warn
 */
function createLibrarySnapshotStore({ dir, log = console }) {
  const file = path.join(dir, FILE_NAME);
  // Writes are chained so two saves can never interleave on the temp file,
  // and only the newest pending payload is written (older ones are skipped).
  let chain = Promise.resolve();
  let pending = null;

  /**
   * The stored body (JSON text) when the header's key matches `key`, else
   * null. Never parses the body. Never throws: a missing, unreadable or
   * corrupt file is simply "no snapshot".
   * @param {string} key
   * @returns {Promise<string|null>}
   */
  async function readParts(key) {
    if (typeof key !== 'string' || key.length === 0) return null;
    try {
      const st = await fs.promises.stat(file);
      if (st.size > MAX_BYTES) {
        log.warn(`[LibrarySnapshot] ignoring oversized snapshot (${st.size} bytes)`);
        return null;
      }
      const text = await fs.promises.readFile(file, 'utf8');
      const nl = text.indexOf('\n');
      if (nl <= 0) return null; // no header: an older format, or garbage
      const header = JSON.parse(text.slice(0, nl));
      if (!header || header.version !== SNAPSHOT_VERSION || header.key !== key) return null;
      return { header, body: text.slice(nl + 1) };
    } catch (err) {
      if (err && err.code !== 'ENOENT') log.warn(`[LibrarySnapshot] read failed: ${err.message}`);
      return null;
    }
  }

  async function readRaw(key) {
    const parts = await readParts(key);
    return parts ? parts.body : null;
  }

  /**
   * The stored snapshot, parsed (for tests and tools; the app reads `readRaw`).
   * @param {string} key
   * @returns {Promise<object|null>}
   */
  async function read(key) {
    const parts = await readParts(key);
    if (!parts) return null;
    try {
      const data = JSON.parse(parts.body);
      if (!data || data.key !== key || !Array.isArray(data.videos)) return null;
      return { ...data, version: parts.header.version, savedAt: parts.header.savedAt };
    } catch {
      return null;
    }
  }

  async function writeNow(key, json) {
    const header = JSON.stringify({ version: SNAPSHOT_VERSION, key, savedAt: Date.now() });
    if (header.length + 1 + Buffer.byteLength(json) > MAX_BYTES) {
      log.warn('[LibrarySnapshot] snapshot too large to store; skipped');
      return false;
    }
    // Temp file + rename: a crash mid-write leaves the previous snapshot (or
    // none), never a truncated file that parses as garbage.
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(tmp, `${header}\n${json}`, 'utf8');
    try {
      await fs.promises.rename(tmp, file);
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
    return true;
  }

  /**
   * Store a snapshot. Two shapes:
   *  - `{ key, json }`: the body, already serialized by the renderer (the app);
   *  - `{ key, videos, ... }`: an object, serialized here (tests and tools).
   * Resolves true when written. Never throws.
   * @returns {Promise<boolean>}
   */
  function write(payload) {
    if (!payload || typeof payload.key !== 'string' || payload.key.length === 0) {
      return Promise.resolve(false);
    }
    const isRaw = typeof payload.json === 'string';
    if (!isRaw && !Array.isArray(payload.videos)) return Promise.resolve(false);
    pending = payload;
    const run = chain.then(async () => {
      if (pending !== payload) return false; // a newer save superseded this one
      pending = null;
      try {
        return await writeNow(payload.key, isRaw ? payload.json : JSON.stringify(payload));
      } catch (err) {
        log.warn(`[LibrarySnapshot] write failed: ${err.message}`);
        return false;
      }
    });
    chain = run.catch(() => false);
    return run;
  }

  /**
   * Delete the snapshot. Never throws. The delete is a step on the write
   * chain: a save queued before it is dropped (`pending` is cleared), and one
   * issued after it runs after the delete, so a save reported written is
   * never deleted by a slow `rm` still in flight.
   */
  function clear() {
    pending = null;
    const run = chain.then(() => fs.promises.rm(file, { force: true }).catch(() => {}));
    chain = run.catch(() => {});
    return run;
  }

  return { read, readRaw, write, clear, file };
}

module.exports = { createLibrarySnapshotStore, SNAPSHOT_VERSION, FILE_NAME };
