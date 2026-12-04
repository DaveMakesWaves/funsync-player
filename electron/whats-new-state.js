// What's new after an update: which version's news this install has seen
// (notes/features/SCOPE-whats-new.md).
//
// userData/whats-new.json (portable: data/), e.g.
//   { "lastSeen": "0.12.0", "changed": [] }
//
// Its own file, not config.json: a restore replaces the whole config.json, so
// a version kept there would go back with it and old news would show again.
// It holds no user data, so it is in no backup or export.
//
// `changed` holds the ids of the one-time migrations (store.js MIGRATIONS)
// that changed something on the way to a version not seen yet. The store
// reports them only in the launch that ran them, and the dialog may wait for
// a later one.
//
// Nothing here may stop the app from starting: a failed read or write is
// logged, and at worst the dialog shows once more.

const fsp = require('fs').promises;
const path = require('path');
const { atomicWriteFile } = require('./data-backup');

const FILE_NAME = 'whats-new.json';

/**
 * "0.12.0", "v0.12.0" or "0.12.0-experimental.1" as [0, 12, 0]; null for
 * anything else. Only X.Y.Z counts: a pre-release shows its version's news,
 * and the final release does not show it again.
 * Twin of renderer/js/whats-new.js parseVersion (change one, change both).
 */
function parseVersion(value) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(typeof value === 'string' ? value.trim() : '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** < 0, 0 or > 0 as `a` is older than, the same as or newer than `b` (both parsed). */
function compareParsed(a, b) {
  return (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
}

function createWhatsNewState({
  log = console,
  readFile = (file) => fsp.readFile(file, 'utf8'),
  writeFile = atomicWriteFile,
} = {}) {
  let file = null;
  let version = '';
  let lastSeen = null; // "X.Y.Z", null = not known
  let pending = false; // this version is newer than the last one seen
  let changed = [];

  /** What the file says; anything missing or damaged reads as "not known". */
  async function read() {
    const unknown = { lastSeen: null, changed: [] };
    let raw;
    try {
      raw = await readFile(file);
    } catch (err) {
      if (err?.code !== 'ENOENT') log.warn(`[WhatsNew] could not read ${FILE_NAME}: ${err?.message || err}`);
      return unknown;
    }
    try {
      const data = JSON.parse(raw);
      const seen = parseVersion(data?.lastSeen);
      return {
        lastSeen: seen ? seen.join('.') : null,
        changed: Array.isArray(data?.changed) ? data.changed.filter((id) => typeof id === 'string') : [],
      };
    } catch (err) {
      log.warn(`[WhatsNew] ${FILE_NAME} is damaged, last version seen not known: ${err?.message || err}`);
      return unknown;
    }
  }

  async function write() {
    try {
      await writeFile(file, JSON.stringify({ lastSeen, changed }, null, 2));
      return true;
    } catch (err) {
      log.warn(`[WhatsNew] could not save ${FILE_NAME}: ${err?.message || err}`);
      return false;
    }
  }

  /** This version is seen. Never lowers the version already saved. */
  function setSeen() {
    const now = parseVersion(version);
    const before = parseVersion(lastSeen);
    if (now && (!before || compareParsed(now, before) > 0)) lastSeen = now.join('.');
    pending = false;
    changed = [];
  }

  return {
    /**
     * Once per launch, after the store's migrations and before the window.
     * @param {{userDataDir: string, version: string, fresh?: boolean, appliedMigrations?: string[]}} opts
     *   fresh: data-backup verifyAndRecover()'s "no config.json and no backup
     *   history", i.e. a new install. A LOST config is not one.
     */
    async init({ userDataDir, version: appVersion, fresh = false, appliedMigrations = [] }) {
      file = path.join(userDataDir, FILE_NAME);
      version = appVersion;
      const now = parseVersion(version);
      ({ lastSeen, changed } = await read());
      if (!now) {
        log.warn(`[WhatsNew] app version "${version}" not understood: nothing to show`);
        return;
      }
      const before = parseVersion(lastSeen);
      const newer = !before || compareParsed(now, before) > 0;
      if (!newer) return; // the same version, or an older one
      if (fresh) {
        setSeen();
        await write();
        return;
      }
      pending = true;
      const all = [...new Set([...changed, ...appliedMigrations])];
      if (all.length !== changed.length) {
        changed = all;
        await write();
      }
    },

    /** For the page. Can be asked again, so a reload does not lose it. */
    get() {
      return { version, lastSeen, pending, changed: pending ? [...changed] : [] };
    },

    /**
     * The page showed this version's news, or has none to show. The version
     * is main's own, never the page's. False when it could not be saved; it
     * is still seen for the rest of this launch.
     */
    async markSeen() {
      if (!pending) return true;
      setSeen();
      return write();
    },
  };
}

module.exports = { createWhatsNewState, parseVersion, compareParsed };
