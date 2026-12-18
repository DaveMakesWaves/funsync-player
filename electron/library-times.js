// When FunSync first saw each library video, and when anything about it last
// changed (Xai, Discord #feature-requests, 2026-12-04; Dave 2026-12-10:
// "Added to library" and "Last updated", both).
//
// "Recently Added" used to sort by the video FILE's modified date, which a
// copy keeps from wherever the file came from, so a video added today with an
// old date sorted as old. This store records, from this update on:
//   firstSeen  the first library scan that listed the video. Videos already
//              in the library when recording began get 0 (unknown: the sort
//              then uses the file's date), and so do the videos of a source
//              that was set up then but offline, when it first scans. A
//              source added later is new: its videos are added now.
//   editedAt   when FunSync's own data about the video last changed: the
//              renderer sends a short signature of it (tags, categories, its
//              pairing, variants...; renderer/js/library-times.js); a new
//              signature is an edit now. The first signature is no edit.
// and answers, per video, the newest modified time of its scripts, so "Last
// updated" can be the newest of the video file, its scripts and its edits.
//
// Kept in `library-times.json` in the data folder (portable: data/), not in
// config.json: no setting, no migration, not in backups (nothing is lost when
// it goes; dates are then unknown until recorded again). Keyed by a hash of
// the path (folded on Windows), so the file is small and names no file.
// Entries are never removed (absence is never destructive: an offline drive's
// videos keep their dates). Never creates any folder but the data folder.

const crypto = require('crypto');
const path = require('path');

const FILE = 'library-times.json';
const VERSION = 1;
const MAX_SCRIPTS_PER_VIDEO = 8;

function keyOf(p, platform = process.platform) {
  let s = String(p || '').replace(/\\/g, '/');
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  if (platform === 'win32') s = s.toLowerCase();
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 20);
}

function rootKey(p, platform) { return keyOf(p, platform); }

function isRootOf(root, file, platform) {
  const fold = (s) => {
    let out = String(s || '').replace(/\\/g, '/');
    while (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
    return platform === 'win32' ? out.toLowerCase() : out;
  };
  const r = fold(root);
  const f = fold(file);
  return !!r && (f === r || f.startsWith(r + '/'));
}

/**
 * @param {object} o
 * @param {string} o.dir  the data folder (app.getPath('userData'))
 * @param {typeof import('fs')} [o.fs]
 * @param {() => number} [o.now]
 * @param {string} [o.platform]
 * @param {(paths: string[]) => Promise<Array<{dateAdded: number}>>} [o.statFiles]  library-scan.js statVideos
 * @param {{info?: Function, warn?: Function}|null} [o.log]
 */
function createLibraryTimes({ dir, fs = require('fs'), now = Date.now, platform = process.platform, statFiles = null, log = null } = {}) {
  if (typeof dir !== 'string' || !dir) throw new TypeError('createLibraryTimes: dir is required');
  const file = path.join(dir, FILE);
  let data = null;

  function load() {
    if (data) return data;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { raw = null; }
    if (raw && raw.v === VERSION && raw.entries && typeof raw.entries === 'object' && !Array.isArray(raw.entries)) {
      data = {
        v: VERSION,
        since: Number.isFinite(raw.since) ? raw.since : now(),
        baselineRoots: Array.isArray(raw.baselineRoots) ? raw.baselineRoots.filter((s) => typeof s === 'string') : [],
        doneRoots: Array.isArray(raw.doneRoots) ? raw.doneRoots.filter((s) => typeof s === 'string') : [],
        entries: raw.entries,
        fresh: false,
      };
    } else {
      // No file yet (or a damaged one): recording starts now. A damaged file
      // is replaced only by the next write, and only its dates are lost.
      data = { v: VERSION, since: now(), baselineRoots: null, doneRoots: [], entries: {}, fresh: true };
    }
    return data;
  }

  function save() {
    const out = {
      v: VERSION, since: data.since, baselineRoots: data.baselineRoots || [], doneRoots: data.doneRoots, entries: data.entries,
    };
    const tmp = `${file}.tmp-${process.pid}-${now()}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(out));
      fs.renameSync(tmp, file);
      data.fresh = false;
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* never written */ }
      if (log && typeof log.warn === 'function') log.warn(`[Library] Could not save the added / updated dates (${err && err.code ? err.code : 'error'})`);
    }
  }

  /**
   * Record a library scan and answer each video's dates.
   * @param {object} o
   * @param {Array<{path: string, sig?: string, scripts?: string[]}>} o.videos  every video the scan listed
   * @param {string[]} [o.configuredRoots]  the enabled sources' folders
   * @param {string[]} [o.scannedRoots]  those that scanned (not offline / failed)
   * @param {boolean} [o.full]  the library's whole scan (else only signatures are checked)
   * @returns {Promise<Object<string, {addedAt: number, editedAt: number, scriptsAt: number}>>} by path
   */
  async function note({ videos = [], configuredRoots = [], scannedRoots = [], full = true } = {}) {
    const d = load();
    const t = now();
    let changed = false;
    const configured = (Array.isArray(configuredRoots) ? configuredRoots : []).filter((r) => typeof r === 'string' && r);
    const scanned = new Set((Array.isArray(scannedRoots) ? scannedRoots : []).filter((r) => typeof r === 'string' && r).map((r) => rootKey(r, platform)));
    if (d.baselineRoots === null) {
      // The first scan since recording began: what is set up now was there before.
      d.baselineRoots = configured.map((r) => rootKey(r, platform));
      changed = true;
    }
    const baseline = new Set(d.baselineRoots);
    const done = new Set(d.doneRoots);
    const rootFor = (p) => configured.find((r) => isRootOf(r, p, platform)) || null;

    const out = {};
    const list = (Array.isArray(videos) ? videos : []).filter((v) => v && typeof v.path === 'string' && v.path);
    for (const v of list) {
      const k = keyOf(v.path, platform);
      let e = d.entries[k];
      if (!e || typeof e !== 'object') {
        if (!full) { out[v.path] = { addedAt: 0, editedAt: 0, scriptsAt: 0 }; continue; }
        const root = rootFor(v.path);
        const rk = root ? rootKey(root, platform) : null;
        // There before recording began, or on a source that was set up then
        // and is only now scanning: unknown (0). Else it is new now.
        const old = !rk || !done.has(rk) ? (!rk || baseline.has(rk) || d.fresh) : false;
        e = { a: old ? 0 : t };
        d.entries[k] = e;
        changed = true;
      }
      if (typeof v.sig === 'string' && v.sig) {
        if (typeof e.s !== 'string') { e.s = v.sig; changed = true; }
        else if (e.s !== v.sig) { e.s = v.sig; e.e = t; changed = true; }
      }
      out[v.path] = { addedAt: Number(e.a) || 0, editedAt: Number(e.e) || 0, scriptsAt: 0 };
    }
    if (full) {
      for (const r of configured) {
        const rk = rootKey(r, platform);
        if (scanned.has(rk) && !done.has(rk)) { done.add(rk); changed = true; }
      }
      d.doneRoots = [...done];
    }
    if (changed) save();

    // The newest modified time of each video's scripts (stat only, in order).
    if (typeof statFiles === 'function') {
      const want = [];
      for (const v of list) {
        for (const s of (Array.isArray(v.scripts) ? v.scripts : []).slice(0, MAX_SCRIPTS_PER_VIDEO)) {
          if (typeof s === 'string' && s) want.push([v.path, s]);
        }
      }
      if (want.length) {
        let stats = [];
        try { stats = await statFiles(want.map(([, s]) => s)); } catch { stats = []; }
        want.forEach(([p], i) => {
          const at = Number(stats?.[i]?.dateAdded) || 0;
          if (out[p] && at > out[p].scriptsAt) out[p].scriptsAt = at;
        });
      }
    }
    return out;
  }

  return { file, note, _peek: () => load() };
}

module.exports = { createLibraryTimes, keyOf, FILE };
