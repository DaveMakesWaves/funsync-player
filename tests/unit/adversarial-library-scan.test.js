/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Adversarial QA of the library-scan speed work (perf/instant-library-discovery):
//
//  - walkSource's two-phase parallel walk must return exactly what the OLD
//    sequential walk (main, c97a621) returned, whatever order listings finish
//    in, at any `concurrency`, and must REJECT (never hang) on input the old
//    walk rejected on.
//  - mapLimit must honour its contract for degenerate limits and stop pulling
//    work once it has rejected.
//  - The fuzzy inverted index and the bucketed variant pass must pair exactly
//    like the old all-pairs loops. Checked against a self-contained brute-force
//    oracle of the old algorithm over many seeded name sets built to sit on
//    the FUZZY_MIN threshold (n around 33/34/40/67/80).
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require_ = createRequire(import.meta.url);
const { scanLibrary, walkSource, mapLimit } = require_('../../electron/library-scan.js');

const quietLog = { info() {}, warn() {} };

// ── helpers ─────────────────────────────────────────────────────────────────

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];
const shuffle = (rnd, arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const SKIP_NAMES_MIXED = ['$RECYCLE.BIN', '$Recycle.Bin', 'System Volume Information', 'SYSTEM VOLUME INFORMATION'];

/** Random deep+wide tree: Map(absDir -> [{name, dir}]) */
function randomTree(rnd, root) {
  const dirs = new Map([[root, []]]);
  const fail = new Map(); // absDir -> error
  const skipDirs = new Set();
  let count = 0;
  const grow = (abs, depth) => {
    const nFiles = Math.floor(rnd() * 4);
    for (let i = 0; i < nFiles; i++) dirs.get(abs).push({ name: `f${count++}.${pick(rnd, ['mp4', 'funscript', 'srt'])}`, dir: false });
    if (depth >= 4) return;
    const nDirs = Math.floor(rnd() * (depth === 0 ? 6 : 4));
    for (let i = 0; i < nDirs; i++) {
      const r = rnd();
      const name = r < 0.08 ? pick(rnd, SKIP_NAMES_MIXED) + (dirs.get(abs).some((e) => e.dir && SKIP_NAMES_MIXED.includes(e.name)) ? `x${count++}` : '') : `d${count++}`;
      const sub = path.join(abs, name);
      if (dirs.has(sub)) continue;
      dirs.set(sub, []);
      dirs.get(abs).push({ name, dir: true });
      if (SKIP_NAMES_MIXED.includes(name)) skipDirs.add(sub);
      const f = rnd();
      if (f < 0.1) { const e = new Error(`EPERM: ${sub}`); e.code = 'EPERM'; fail.set(sub, e); }
      else if (f < 0.13) { const e = new Error(`no code here ${count}`); fail.set(sub, e); }
      else if (f < 0.15) { const e = new Error(`EACCES: ${sub}`); e.code = 'EACCES'; fail.set(sub, e); }
      grow(sub, depth + 1);
    }
    // Shuffle so directories and files interleave.
    dirs.set(abs, shuffle(rnd, dirs.get(abs)));
  };
  grow(root, 0);
  return { dirs, fail, skipDirs };
}

const mkDirent = (parent, e) => ({
  name: e.name, parentPath: parent,
  isDirectory: () => e.dir, isFile: () => !e.dir,
});

/** Async readdir with adversarial, seed-driven completion order (no timers). */
function jitterReaddir(tree, rnd, { reads, inFlight } = {}) {
  return async (dir) => {
    reads?.push(dir);
    if (inFlight) { inFlight.now++; inFlight.peak = Math.max(inFlight.peak, inFlight.now); }
    try {
      const mode = rnd();
      if (mode < 0.4) {
        const ticks = Math.floor(rnd() * 25);
        for (let i = 0; i < ticks; i++) await Promise.resolve();
      } else if (mode < 0.8) {
        const hops = 1 + Math.floor(rnd() * 3);
        for (let i = 0; i < hops; i++) await new Promise((r) => setImmediate(r));
      }
      if (tree.fail.has(dir)) throw tree.fail.get(dir);
      if (!tree.dirs.has(dir)) { const e = new Error(`ENOENT ${dir}`); e.code = 'ENOENT'; throw e; }
      return tree.dirs.get(dir).map((e) => mkDirent(dir, e));
    } finally {
      if (inFlight) inFlight.now--;
    }
  };
}

/** The OLD walkSource, verbatim from main (c97a621). */
const OLD_SKIP = new Set(['$recycle.bin', 'system volume information']);
async function oldWalkSource(root, { readdir }) {
  const opts = { withFileTypes: true };
  const entries = [];
  const skipped = [];
  const stack = [[root, await readdir(root, opts)]];
  while (stack.length > 0) {
    const [dir, dirents] = stack.pop();
    for (const dirent of dirents) {
      entries.push(dirent);
      if (!dirent.isDirectory()) continue;
      if (OLD_SKIP.has(dirent.name.toLowerCase())) continue;
      const sub = path.join(dir, dirent.name);
      try {
        stack.push([sub, await readdir(sub, opts)]);
      } catch (err) {
        skipped.push({ path: sub, code: err.code || err.message });
      }
    }
  }
  return { entries, skipped };
}

const order = (entries) => entries.map((e) => `${e.parentPath}|${e.name}`);
const withTimeout = (p, ms) => Promise.race([
  p.then((v) => ({ settled: 'resolved', v }), (e) => ({ settled: 'rejected', e })),
  new Promise((r) => setTimeout(() => r({ settled: 'HUNG' }), ms)),
]);

// ── 1. walkSource ───────────────────────────────────────────────────────────

describe('adversarial walkSource: order is independent of listing completion', () => {
  it('matches the old sequential walk over 60 random trees x 9 concurrency values', async () => {
    const root = path.resolve('/adv-walk');
    let compared = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const tree = randomTree(mulberry32(seed), root);
      const ref = await oldWalkSource(root, { readdir: jitterReaddir(tree, mulberry32(seed * 7)) });
      for (const concurrency of [1, 2, 3, 5, 32, 0, NaN, Infinity, -4]) {
        const reads = [];
        const got = await walkSource(root, { readdir: jitterReaddir(tree, mulberry32(seed * 31 + compared), { reads }), concurrency });
        expect(order(got.entries)).toEqual(order(ref.entries));
        expect(got.skipped).toEqual(ref.skipped);
        // Skip-named folders are never even listed.
        for (const d of tree.skipDirs) expect(reads.includes(d)).toBe(false);
        // Every listing happens exactly once.
        expect(new Set(reads).size).toBe(reads.length);
        compared++;
      }
    }
    expect(compared).toBe(540);
  });

  it('concurrency: Infinity keeps every ready listing in flight (not silently serial)', async () => {
    const root = path.resolve('/adv-inf');
    const tree = { dirs: new Map([[root, []]]), fail: new Map() };
    for (let i = 0; i < 20; i++) {
      tree.dirs.get(root).push({ name: `d${i}`, dir: true });
      tree.dirs.set(path.join(root, `d${i}`), [{ name: `v${i}.mp4`, dir: false }]);
    }
    const inFlight = { now: 0, peak: 0 };
    const slow = async (dir) => {
      inFlight.now++; inFlight.peak = Math.max(inFlight.peak, inFlight.now);
      await new Promise((r) => setImmediate(r));
      inFlight.now--;
      return tree.dirs.get(dir).map((e) => mkDirent(dir, e));
    };
    // The root listing is awaited alone; then all 20 subfolders are ready.
    await walkSource(root, { readdir: slow, concurrency: Infinity });
    // `Infinity | 0` is 0, so the limit collapses to 1 and the walk runs serially.
    expect(inFlight.peak).toBe(20);
  });
});

describe('adversarial walkSource: malformed listings reject, never hang', () => {
  const root = path.resolve('/adv-bad');
  const okDirent = (parent, name, dir) => mkDirent(parent, { name, dir });
  const sub = path.join(root, 'sub');

  const cases = {
    'a SUBFOLDER listing resolves null': async (dir) => (dir === root ? [okDirent(root, 'sub', true)] : null),
    'a SUBFOLDER dirent isDirectory() throws': async (dir) => (dir === root
      ? [okDirent(root, 'sub', true)]
      : [{ name: 'x', parentPath: dir, isFile: () => false, isDirectory: () => { throw new Error('dirent boom'); } }]),
    'a SUBFOLDER dirent has a non-string name': async (dir) => (dir === root
      ? [okDirent(root, 'sub', true)]
      : [{ name: 42, parentPath: dir, isFile: () => false, isDirectory: () => true }]),
  };

  for (const [label, readdir] of Object.entries(cases)) {
    it(`old walk rejects when ${label}`, async () => {
      const r = await withTimeout(oldWalkSource(root, { readdir }), 300);
      expect(r.settled).toBe('rejected');
    });
    it(`new walk rejects (does not hang) when ${label}`, async () => {
      // Swallow the internal unhandled rejection the hang leaves behind, so a
      // failure here is reported as THIS test, not as a stray process error.
      const swallow = () => {};
      process.on('unhandledRejection', swallow);
      try {
        const r = await withTimeout(walkSource(root, { readdir }), 300);
        expect(r.settled).toBe('rejected');
      } finally {
        await new Promise((res) => setTimeout(res, 10));
        process.off('unhandledRejection', swallow);
      }
    });
  }

  it('a ROOT dirent whose isDirectory() throws rejects (phase-1 seed runs in the executor)', async () => {
    const readdir = async () => [{ name: 'x', parentPath: root, isFile: () => false, isDirectory: () => { throw new Error('root boom'); } }];
    const r = await withTimeout(walkSource(root, { readdir }), 300);
    expect(r.settled).toBe('rejected');
    expect(r.e.message).toBe('root boom');
  });

  it('a synchronous throw from readdir for a subfolder is a skip, like the old walk', async () => {
    const readdir = (dir) => {
      if (dir === root) return Promise.resolve([okDirent(root, 'sub', true)]);
      const e = new Error('sync'); e.code = 'ESYNC'; throw e;
    };
    const got = await walkSource(root, { readdir });
    const ref = await oldWalkSource(root, { readdir });
    expect(got.skipped).toEqual([{ path: sub, code: 'ESYNC' }]);
    expect(got.skipped).toEqual(ref.skipped);
  });
});

// ── 2. mapLimit ─────────────────────────────────────────────────────────────

describe('adversarial mapLimit', () => {
  it('empty input resolves [] without calling task', async () => {
    let calls = 0;
    expect(await mapLimit([], 4, () => { calls++; })).toEqual([]);
    expect(calls).toBe(0);
  });

  it('keeps input order under adversarial completion order (limit 3, 40 items)', async () => {
    const rnd = mulberry32(99);
    const items = Array.from({ length: 40 }, (_, i) => i);
    const out = await mapLimit(items, 3, async (x) => {
      const hops = Math.floor(rnd() * 4);
      for (let i = 0; i < hops; i++) await new Promise((r) => setImmediate(r));
      return x * 3;
    });
    expect(out).toEqual(items.map((x) => x * 3));
  });

  for (const limit of [0, NaN, -1]) {
    it(`limit ${limit} still runs every task (treated as 1, like walkSource)`, async () => {
      const calls = [];
      const out = await mapLimit([1, 2, 3], limit, (x) => { calls.push(x); return x * 2; });
      expect(calls).toEqual([1, 2, 3]);
      expect(out).toEqual([2, 4, 6]);
    });
  }

  it('stops starting new tasks once the returned promise has rejected', async () => {
    const started = [];
    const p = mapLimit([0, 1, 2, 3, 4, 5], 2, async (x) => {
      started.push(x);
      if (x === 0) { await Promise.resolve(); throw new Error('fail-0'); }
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      return x;
    });
    await expect(p).rejects.toThrow('fail-0');
    await new Promise((r) => setTimeout(r, 30));
    // Items 0 and 1 were in flight when 0 failed; nothing after should start.
    expect(started).toEqual([0, 1]);
  });
});

// ── 3/4. Fuzzy index + variant buckets vs brute-force oracle of OLD scan ────

const MP4 = '.mp4';
const normalizeName = (name) => name.toLowerCase().replace(/[_.\-]/g, ' ').replace(/\s+/g, ' ').trim();
const fuzzyTokenize = (s) => s.toLowerCase().replace(/[_.\-()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
const jaccardPct = (a, b) => {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return Math.round((inter / (a.size + b.size - inter)) * 100);
};
const sortVariants = (vs) => vs.sort((a, b) => {
  if (a.label === 'Default') return -1;
  if (b.label === 'Default') return 1;
  return a.label.localeCompare(b.label);
});

/**
 * Brute-force OLD pairing (main c97a621) restricted to names the generator
 * makes: .mp4 videos without parens or dots, .funscript scripts without dots
 * (optionally "Base (Label)"). No axis files, no subtitles. Full all-pairs
 * fuzzy loop, no canReachMin, no index.
 */
function oracleScan(files) {
  // files: [{dir, name}] in walk order
  const fsl = [];
  for (const f of files) {
    if (!f.name.toLowerCase().endsWith('.funscript')) continue;
    const nameNoExt = f.name.slice(0, -'.funscript'.length);
    const paren = nameNoExt.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    fsl.push({
      name: f.name, path: path.join(f.dir, f.name), dir: f.dir,
      videoBase: paren ? normalizeName(paren[1]) : normalizeName(nameNoExt),
      label: paren ? paren[2].trim() : null,
      tok: new Set(fuzzyTokenize(nameNoExt)), used: false,
    });
  }
  const local = new Map(); const global = new Map();
  for (const pass of [true, false]) {
    for (const s of fsl) {
      if (pass && s.label) continue;
      const lk = s.dir + '\0' + s.videoBase;
      if (!local.has(lk)) local.set(lk, s);
      if (!global.has(s.videoBase)) global.set(s.videoBase, s);
    }
  }
  const videos = [];
  for (const f of files) {
    if (!f.name.toLowerCase().endsWith(MP4)) continue;
    const base = normalizeName(f.name.slice(0, -MP4.length));
    const hit = local.get(f.dir + '\0' + base) || global.get(base) || null;
    if (hit) hit.used = true;
    let variants = [];
    for (const s of fsl) if (s.videoBase === base && s.dir === f.dir) { s.used = true; variants.push({ label: s.label || 'Default', path: s.path, name: s.name }); }
    if (variants.length === 0) for (const s of fsl) if (s.videoBase === base) { s.used = true; variants.push({ label: s.label || 'Default', path: s.path, name: s.name }); }
    sortVariants(variants);
    videos.push({ name: f.name, path: path.join(f.dir, f.name), funscriptPath: hit ? hit.path : null, fuzzy: false, variants });
  }
  for (const v of videos) {
    if (v.funscriptPath) continue;
    const vt = new Set(fuzzyTokenize(v.name.slice(0, -MP4.length)));
    let best = null; let bestScore = 0;
    for (const s of fsl) {
      if (s.used) continue;
      const sc = jaccardPct(vt, s.tok);
      if (sc > bestScore) { bestScore = sc; best = s; }
    }
    if (best && bestScore >= 98) {
      v.funscriptPath = best.path; v.fuzzy = true; best.used = true;
      const fv = []; const seen = new Set();
      for (const s of fsl) {
        if (jaccardPct(vt, s.tok) >= 98 && !seen.has(s.path)) { seen.add(s.path); fv.push({ label: s.label || 'Default', path: s.path, name: s.name }); }
      }
      if (fv.length > 1) v.variants = sortVariants(fv);
    }
  }
  return {
    videos: videos.map(({ path: p, funscriptPath, fuzzy, variants }) => ({ path: p, funscriptPath, fuzzy, variants })).sort((a, b) => (a.path < b.path ? -1 : 1)),
    unmatched: fsl.filter((s) => !s.used).map((s) => s.path).sort(),
  };
}

const SIZES = [1, 2, 3, 5, 12, 32, 33, 34, 35, 39, 40, 41, 66, 67, 68, 79, 80, 81, 90];

/** Seeded library of names engineered to sit on the 98 threshold. */
function nearThresholdLibrary(rnd, root) {
  const dirNames = ['', 'A', 'A/B', 'C'];
  const absDir = (d) => (d ? path.join(root, ...d.split('/')) : root);
  const placed = []; // {dir, name}
  const common = Array.from({ length: 30 }, (_, i) => `c${i}`);
  const seps = [' ', '_', '-', ' - ', '  '];
  const join = (toks) => toks.reduce((s, t, i) => (i === 0 ? t : s + pick(rnd, seps) + t), '');
  const groups = 3 + Math.floor(rnd() * 7);
  for (let g = 0; g < groups; g++) {
    const n = pick(rnd, SIZES);
    // Mix of common (shared across groups) and group-unique (rare) tokens.
    const toks = [];
    for (let j = 0; j < n; j++) toks.push(rnd() < 0.5 ? pick(rnd, common) + (rnd() < 0.5 ? `g${g % 3}` : '') : `u${g}x${j}`);
    if (rnd() < 0.15 && toks.length) toks.push(toks[0]); // duplicate token in the name
    const vDir = pick(rnd, dirNames);
    placed.push({ dir: absDir(vDir), name: `${join(toks)}${MP4}` });
    const set = [...new Set(toks)];
    const nScripts = Math.floor(rnd() * 4);
    for (let s = 0; s < nScripts; s++) {
      const maxDrop = Math.floor(set.length * 0.025) + 1;
      const drop = Math.floor(rnd() * (maxDrop + 1));
      // Drop the RAREST (group-unique) tokens first: the case the index must survive.
      const rare = set.filter((t) => t.startsWith('u'));
      const dropped = new Set(shuffle(rnd, rare).slice(0, drop));
      let st = set.filter((t) => !dropped.has(t));
      const extra = Math.floor(rnd() * 3);
      for (let e = 0; e < extra; e++) st.push(rnd() < 0.5 ? pick(rnd, common) : `e${g}y${s}y${e}`);
      st = rnd() < 0.2 ? st : shuffle(rnd, st);
      if (st.length === 0) st = ['lonely'];
      const label = rnd() < 0.25 ? ` (${pick(rnd, ['Soft', 'Hard', 'Alt', 'Default'])})` : '';
      placed.push({ dir: absDir(pick(rnd, dirNames)), name: `${join(st)}${label}.funscript` });
    }
  }
  // Decoys: many common tokens, fewer than any threshold allows.
  for (let i = 0; i < 3; i++) placed.push({ dir: absDir(pick(rnd, dirNames)), name: `${join(shuffle(rnd, common).slice(0, 20))}.funscript` });
  // Empty-token names.
  if (rnd() < 0.3) placed.push({ dir: absDir(pick(rnd, dirNames)), name: `_${MP4}` });
  if (rnd() < 0.3) placed.push({ dir: absDir(pick(rnd, dirNames)), name: '-.funscript' });

  // Build the fake tree; drop duplicate names within a folder.
  const dirs = new Map();
  for (const d of dirNames) dirs.set(absDir(d), []);
  dirs.get(root).push({ name: 'A', dir: true }, { name: 'C', dir: true });
  dirs.get(absDir('A')).push({ name: 'B', dir: true });
  for (const p of placed) {
    const list = dirs.get(p.dir);
    if (list.some((e) => e.name.toLowerCase() === p.name.toLowerCase())) continue;
    list.push({ name: p.name, dir: false });
  }
  for (const [k, v] of dirs) dirs.set(k, shuffle(rnd, v));
  return { dirs, fail: new Map() };
}

async function runReal(tree, root, readdir) {
  const r = await scanLibrary(root, { [root]: 'Lib' }, { log: quietLog, readdir, probeTransportStream: async () => true });
  return {
    videos: r.videos.map((v) => ({
      path: v.path, funscriptPath: v.funscriptPath, fuzzy: !!v._fuzzyMatched,
      variants: v.variants.map((x) => ({ label: x.label, path: x.path, name: x.name })),
    })).sort((a, b) => (a.path < b.path ? -1 : 1)),
    unmatched: r.unmatchedFunscripts.map((f) => f.path).sort(),
  };
}

describe('adversarial fuzzy index + variant buckets vs brute-force old scan', () => {
  it('pairs, fuzzy-matches, lists variants and leaves unmatched exactly like the old all-pairs scan (300 seeds)', async () => {
    const root = path.resolve('/adv-fuzz');
    let fuzzyPairs = 0; let kPositiveFuzzy = 0; let rareDropFuzzy = 0; let globalVariants = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const tree = nearThresholdLibrary(mulberry32(seed), root);
      const readdir = jitterReaddir(tree, mulberry32(seed + 1000));
      const walked = await oldWalkSource(root, { readdir: jitterReaddir(tree, mulberry32(seed)) });
      const files = walked.entries.filter((e) => e.isFile()).map((e) => ({ dir: e.parentPath, name: e.name }));
      const expected = oracleScan(files);
      const got = await runReal(tree, root, readdir);
      expect({ seed, ...got }).toEqual({ seed, ...expected });
      for (const v of expected.videos) {
        if (v.fuzzy) {
          fuzzyPairs++;
          const n = new Set(fuzzyTokenize(path.basename(v.path, MP4))).size;
          if (Math.floor(n * 0.03) >= 1) kPositiveFuzzy++;
          const st = new Set(fuzzyTokenize(path.basename(v.funscriptPath, '.funscript')));
          if ([...new Set(fuzzyTokenize(path.basename(v.path, MP4)))].some((t) => t.startsWith('u') && !st.has(t))) rareDropFuzzy++;
        }
        if (v.variants.some((x) => path.dirname(x.path) !== path.dirname(v.path))) globalVariants++;
      }
    }
    // The generator really exercised the risky branches.
    expect(fuzzyPairs).toBeGreaterThan(50);
    expect(kPositiveFuzzy).toBeGreaterThan(10);
    expect(rareDropFuzzy).toBeGreaterThan(5);
    expect(globalVariants).toBeGreaterThan(10);
  });

  it('k boundary: n=40 and n=80 videos match scripts lacking exactly their 1 / 2 rarest tokens', async () => {
    const root = path.resolve('/adv-k');
    const common40 = Array.from({ length: 39 }, (_, i) => `t${i}`);
    const common80 = Array.from({ length: 78 }, (_, i) => `s${i}`);
    const files = [
      { name: `${[...common40, 'rare40'].join(' ')}.mp4` }, // n=40, k=1, J=39/40 -> 98
      { name: `${common40.slice().reverse().join('_')}.funscript` },
      { name: `${[...common80, 'ra', 'rb'].join(' ')}.mp4` }, // n=80, k=2, J=78/80 -> 98
      { name: `${common80.join('-')}.funscript` },
      // n=33, k=0: lacking one token is 32/33 = 97, no match.
      { name: `${Array.from({ length: 32 }, (_, i) => `q${i}`).join(' ')} rq.mp4` },
      { name: `${Array.from({ length: 32 }, (_, i) => `q${i}`).join(' ')}.funscript` },
    ];
    const tree = { dirs: new Map([[root, files.map((f) => ({ name: f.name, dir: false }))]]), fail: new Map() };
    const got = await runReal(tree, root, jitterReaddir(tree, mulberry32(5)));
    const exp = oracleScan(files.map((f) => ({ dir: root, name: f.name })));
    expect(got).toEqual(exp);
    expect(got.videos.filter((v) => v.fuzzy).length).toBe(2);
    expect(got.unmatched).toEqual([path.join(root, files[5].name)]);
  });

  it('tie-break: the first of two equal-scoring scripts in walk order wins; the other is a variant', async () => {
    const root = path.resolve('/adv-tie');
    const toks = Array.from({ length: 40 }, (_, i) => `w${i}`);
    const video = `${toks.join(' ')}.mp4`;
    const first = `${toks.slice(1).join(' ')}.funscript`; // lacks w0  -> 98
    const second = `${toks.slice(0, 39).join(' ')}.funscript`; // lacks w39 -> 98
    const tree = { dirs: new Map([[root, [video, first, second].map((name) => ({ name, dir: false }))]]), fail: new Map() };
    const got = await runReal(tree, root, jitterReaddir(tree, mulberry32(1)));
    expect(got).toEqual(oracleScan([video, first, second].map((name) => ({ dir: root, name }))));
    expect(got.videos[0].funscriptPath).toBe(path.join(root, first));
    expect(got.videos[0].variants.map((v) => v.name).sort()).toEqual([first, second].sort());
    // Fuzzy variants are listed, not claimed: the old scan left `second` unmatched too.
    expect(got.unmatched).toEqual([path.join(root, second)]);
  });
});
