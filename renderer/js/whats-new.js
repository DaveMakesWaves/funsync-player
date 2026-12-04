// What's new after an update: which news to show (pure; no DOM, no IPC).
// The entries are whats-new-entries.js; which version was seen last is main's
// (electron/whats-new-state.js). notes/features/SCOPE-whats-new.md

/** Highlights shown at once, over all the releases; newest first. */
export const MAX_HIGHLIGHTS = 8;

const RELEASES_URL = 'https://github.com/DaveMakesWaves/funsync-player/releases';

/**
 * "0.12.0", "v0.12.0" or "0.12.0-experimental.1" as [0, 12, 0]; null for
 * anything else. Only X.Y.Z counts.
 * Twin of electron/whats-new-state.js parseVersion (change one, change both).
 */
export function parseVersion(value) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(typeof value === 'string' ? value.trim() : '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** < 0, 0 or > 0 as `a` is older than, the same as or newer than `b` (both parsed). */
export function compareParsed(a, b) {
  return (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
}

/** Entries up to this version that have something to say, newest first. */
function usableEntries(entries, now) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => ({ entry, at: parseVersion(entry?.version) }))
    .filter(({ entry, at }) => at && !entry.quiet && compareParsed(at, now) <= 0)
    .sort((a, b) => compareParsed(b.at, a.at));
}

/** The chosen entries as one set of news, or null when nothing is left to show. */
function combine(chosen, { version, changed, platform }) {
  const here = (item) => !!item?.id && (!item.platforms || item.platforms.includes(platform));
  const ran = new Set(changed);
  const seenIds = new Set();
  const once = (item) => {
    if (seenIds.has(item.id)) return false;
    seenIds.add(item.id);
    return true;
  };

  const changes = [];
  const releases = [];
  let room = MAX_HIGHLIGHTS;
  let more = false;
  for (const { entry, at } of chosen) {
    // Every change is kept, whatever its release: they matter most.
    changes.push(...(entry.changed || [])
      .filter((item) => here(item) && (!item.migration || ran.has(item.migration)))
      .filter(once));
    const highlights = (entry.highlights || []).filter(here).filter(once);
    if (highlights.length > room) more = true;
    const shown = highlights.slice(0, room);
    room -= shown.length;
    if (shown.length) releases.push({ version: at.join('.'), highlights: shown });
  }
  if (!changes.length && !releases.length) return null;
  return {
    version: chosen[0].at.join('.'),
    changed: changes,
    releases,
    // One release that all fits links to its own notes, anything else to the
    // list. A pre-release too: its final version has no page yet.
    notes: !more && chosen.length === 1 && !String(version).includes('-')
      ? { all: false, url: `${RELEASES_URL}/tag/v${chosen[0].at.join('.')}` }
      : { all: true, url: RELEASES_URL },
  };
}

/**
 * The news to open after an update, or null for none.
 *
 * Last version seen known: every release after it, up to this one. Not known
 * (the first update to a build with What's new, or a lost file): only this
 * exact version's, never the whole history.
 * @param {{entries: object[], version: string, lastSeen?: string|null, changed?: string[], platform?: string}} opts
 *   changed: ids of the migrations that changed something on this install
 */
export function newsSince({ entries, version, lastSeen = null, changed = [], platform = '' }) {
  const now = parseVersion(version);
  if (!now) return null;
  const before = parseVersion(lastSeen);
  const chosen = usableEntries(entries, now)
    .filter(({ at }) => (before ? compareParsed(at, before) > 0 : compareParsed(at, now) === 0));
  return chosen.length ? combine(chosen, { version, changed, platform }) : null;
}

/**
 * The newest release's news, for Settings > Help, or null. Which migrations
 * ran is not kept once seen, so only changes that apply to everyone are listed.
 */
export function latestNews({ entries, version, platform = '' }) {
  const now = parseVersion(version);
  if (!now) return null;
  for (const one of usableEntries(entries, now)) {
    const news = combine([one], { version, changed: [], platform });
    if (news) return news;
  }
  return null;
}
