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
/** Bump when the stored shape changes; an older file is then ignored. */
const SNAPSHOT_VERSION = 1;
/**
 * A sanity cap, not a quota. ~100k videos with long paths stays well under
 * this; anything bigger is far more likely a corrupt file than a library.
 */
const MAX_BYTES = 256 * 1024 * 1024;

/**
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
   * The stored snapshot when its key matches `key`, else null. Never throws:
   * a missing, unreadable or corrupt file is simply "no snapshot".
   * @param {string} key
   * @returns {Promise<object|null>}
   */
  async function read(key) {
    if (typeof key !== 'string' || key.length === 0) return null;
    try {
      const st = await fs.promises.stat(file);
      if (st.size > MAX_BYTES) {
        log.warn(`[LibrarySnapshot] ignoring oversized snapshot (${st.size} bytes)`);
        return null;
      }
      const data = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (!data || data.version !== SNAPSHOT_VERSION || data.key !== key) return null;
      if (!Array.isArray(data.videos)) return null;
      return data;
    } catch (err) {
      if (err && err.code !== 'ENOENT') log.warn(`[LibrarySnapshot] read failed: ${err.message}`);
      return null;
    }
  }

  async function writeNow(payload) {
    const body = JSON.stringify({ ...payload, version: SNAPSHOT_VERSION, savedAt: Date.now() });
    if (Buffer.byteLength(body) > MAX_BYTES) {
      log.warn('[LibrarySnapshot] snapshot too large to store; skipped');
      return false;
    }
    // Temp file + rename: a crash mid-write leaves the previous snapshot (or
    // none), never a truncated file that parses as garbage.
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(tmp, body, 'utf8');
    try {
      await fs.promises.rename(tmp, file);
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
    return true;
  }

  /**
   * Store `payload` ({ key, videos, unmatchedFunscripts, unmatchedSubtitles,
   * allFunscripts }). Resolves true when written. Never throws.
   * @returns {Promise<boolean>}
   */
  function write(payload) {
    if (!payload || typeof payload.key !== 'string' || !Array.isArray(payload.videos)) {
      return Promise.resolve(false);
    }
    pending = payload;
    const run = chain.then(async () => {
      if (pending !== payload) return false; // a newer save superseded this one
      pending = null;
      try {
        return await writeNow(payload);
      } catch (err) {
        log.warn(`[LibrarySnapshot] write failed: ${err.message}`);
        return false;
      }
    });
    chain = run.catch(() => false);
    return run;
  }

  /** Delete the snapshot. Never throws. */
  async function clear() {
    pending = null;
    await chain;
    await fs.promises.rm(file, { force: true }).catch(() => {});
  }

  return { read, write, clear, file };
}

module.exports = { createLibrarySnapshotStore, SNAPSHOT_VERSION, FILE_NAME };
