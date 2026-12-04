/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// The library scan's speed work (library discovery took 10-20 minutes on a
// large or networked library):
//
//  - walkSource lists folders concurrently but must return EXACTLY the order
//    the sequential walk did, whatever order the listings complete in, since
//    first-match-wins pairing depends on it.
//  - The fuzzy pass reads candidates from a token index instead of scoring
//    every script. It must still find a match whose video's RAREST token is
//    the one the script lacks (the k >= 1 branch of `fuzzyCandidates`).
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require_ = createRequire(import.meta.url);
const { scanLibrary, walkSource, mapLimit } = require_('../../electron/library-scan.js');

const quietLog = { info() {}, warn() {} };

/** An in-memory folder tree served through an injected readdir. */
function fakeTree(spec) {
  // spec: { 'dir/sub': ['file.mp4', ...] } with '' as the root
  const root = path.resolve('/virtual-lib');
  const dirs = new Map([[root, []]]);
  const ensureDir = (rel) => {
    const abs = rel ? path.join(root, rel) : root;
    if (dirs.has(abs)) return abs;
    const parentRel = path.dirname(rel) === '.' ? '' : path.dirname(rel);
    const parent = ensureDir(parentRel);
    dirs.set(abs, []);
    dirs.get(parent).push({ name: path.basename(rel), dir: true });
    return abs;
  };
  for (const [rel, files] of Object.entries(spec)) {
    const abs = ensureDir(rel);
    for (const f of files) dirs.get(abs).push({ name: f, dir: false });
  }
  const dirent = (parent, e) => ({
    name: e.name, parentPath: parent,
    isDirectory: () => e.dir, isFile: () => !e.dir,
  });
  return { root, dirs, dirent };
}

function readdirFrom(tree, { delay = () => 0, onStart, onEnd, fail = new Set() } = {}) {
  return async (dir) => {
    onStart?.(dir);
    try {
      const ms = delay(dir);
      if (ms > 0) await new Promise((r) => setTimeout(r, ms));
      if (fail.has(dir)) {
        const err = new Error(`EPERM: scandir '${dir}'`);
        err.code = 'EPERM';
        throw err;
      }
      if (!tree.dirs.has(dir)) {
        const err = new Error(`ENOENT: '${dir}'`);
        err.code = 'ENOENT';
        throw err;
      }
      return tree.dirs.get(dir).map((e) => tree.dirent(dir, e));
    } finally {
      onEnd?.(dir);
    }
  };
}

const order = (entries) => entries.map((e) => `${e.parentPath}|${e.name}`);

const SPEC = {
  '': ['root.mp4', 'root.funscript'],
  A: ['a1.mp4', 'shared.funscript'],
  'A/A1': ['deep.mp4'],
  'A/A1/A2': ['deeper.mp4', 'shared.funscript'],
  B: ['b.mp4', 'shared.mp4'],
  'B/B1': ['x.mp4'],
  C: [],
  'C/C1': ['shared.funscript'],
  D: ['d.mp4'],
};

describe('walkSource: concurrent listing, sequential order', () => {
  it('returns the same order at any concurrency, however listings complete', async () => {
    const tree = fakeTree(SPEC);
    const sequential = await walkSource(tree.root, { readdir: readdirFrom(tree), concurrency: 1 });
    // Reverse-alphabetical delays: later-named folders finish first.
    const delay = (dir) => 40 - dir.length;
    for (const concurrency of [2, 4, 32]) {
      const parallel = await walkSource(tree.root, { readdir: readdirFrom(tree, { delay }), concurrency });
      expect(order(parallel.entries)).toEqual(order(sequential.entries));
      expect(parallel.skipped).toEqual(sequential.skipped);
    }
  });

  it('keeps several listings in flight, never more than the limit', async () => {
    const spec = { '': [] };
    for (let i = 0; i < 20; i++) spec[`dir${i}`] = [`v${i}.mp4`];
    const tree = fakeTree(spec);
    let inFlight = 0;
    let peak = 0;
    const readdir = readdirFrom(tree, {
      delay: () => 5,
      onStart: () => { inFlight++; peak = Math.max(peak, inFlight); },
      onEnd: () => { inFlight--; },
    });
    const { entries } = await walkSource(tree.root, { readdir, concurrency: 6 });
    expect(entries.filter((e) => e.isFile())).toHaveLength(20);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
  });

  it('still skips an unreadable subfolder and throws only for the root', async () => {
    const tree = fakeTree(SPEC);
    const locked = path.join(tree.root, 'A', 'A1');
    const { entries, skipped } = await walkSource(tree.root, {
      readdir: readdirFrom(tree, { fail: new Set([locked]) }),
    });
    expect(skipped).toEqual([{ path: locked, code: 'EPERM' }]);
    // Nothing under the locked folder was listed, everything else was.
    expect(entries.some((e) => e.name === 'deep.mp4' || e.name === 'deeper.mp4')).toBe(false);
    expect(entries.some((e) => e.name === 'x.mp4')).toBe(true);

    await expect(walkSource(tree.root, {
      readdir: readdirFrom(tree, { fail: new Set([tree.root]) }),
    })).rejects.toMatchObject({ code: 'EPERM' });
  });

  it('pairs the same scripts however the listings complete (first match wins)', async () => {
    // "shared.funscript" sits in three folders and "shared.mp4" in a fourth,
    // so which script it gets depends on walk order alone.
    const tree = fakeTree(SPEC);
    const pairing = (readdir) => scanLibrary(tree.root, { [tree.root]: 'Lib' }, {
      log: quietLog, readdir, probeTransportStream: async () => true,
    }).then((r) => r.videos.map((v) => [v.name, v.funscriptPath, v.variants.map((x) => x.path)]));

    // Serialised: each listing waits for the previous one, as the old walk did.
    let chain = Promise.resolve();
    const serial = (dir, opts) => (chain = chain.then(() => readdirFrom(tree)(dir, opts)));
    const sequential = await pairing(serial);
    const jittered = await pairing(readdirFrom(tree, { delay: (dir) => (dir.length * 7) % 13 }));

    expect(jittered).toEqual(sequential);
    const shared = sequential.find(([name]) => name === 'shared.mp4');
    expect(shared[1]).toMatch(/shared\.funscript$/);
  });
});

describe('mapLimit', () => {
  it('keeps input order and respects the limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([30, 5, 20, 1, 10], 2, async (ms, i) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, ms));
      inFlight--;
      return i * 10;
    });
    expect(out).toEqual([0, 10, 20, 30, 40]);
    expect(peak).toBe(2);
  });

  it('turns a synchronous throw into a rejection', async () => {
    await expect(mapLimit([1], 4, () => { throw new Error('boom'); })).rejects.toThrow('boom');
  });
});

describe('fuzzy pairing through the token index', () => {
  it('matches when the script lacks the video\'s rarest token (k >= 1)', async () => {
    // 50 tokens; the script has 49 of them: Jaccard 49/50 = 98, the minimum.
    // The one missing token is unique to the video, so its posting list is
    // empty and the candidate has to come from the next-rarest token.
    const words = Array.from({ length: 49 }, (_, i) => `w${i}`);
    const videoName = `${[...words, 'uniquetoken'].join(' ')}.mp4`;
    const scriptName = `${[...words].reverse().join('_')}.funscript`;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-fuzzyidx-'));
    try {
      fs.writeFileSync(path.join(tmp, videoName), 'x');
      fs.writeFileSync(path.join(tmp, scriptName), '{"actions":[]}');
      // A decoy sharing most tokens but scoring below the minimum.
      fs.writeFileSync(path.join(tmp, `${words.slice(0, 40).join(' ')}.funscript`), '{}');
      const r = await scanLibrary(tmp, { [tmp]: 'T' }, { log: quietLog });
      const v = r.videos.find((x) => x.name === videoName);
      expect(v.funscriptPath).toBe(path.join(tmp, scriptName));
      expect(v._fuzzyMatched).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('does not fuzzy-pair a script that falls just below the minimum', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-fuzzyidx-'));
    try {
      fs.writeFileSync(path.join(tmp, 'alpha beta gamma.mp4'), 'x');
      fs.writeFileSync(path.join(tmp, 'alpha beta.funscript'), '{}');
      const r = await scanLibrary(tmp, { [tmp]: 'T' }, { log: quietLog });
      expect(r.videos[0].hasFunscript).toBe(false);
      expect(r.unmatchedFunscripts.map((f) => f.name)).toEqual(['alpha beta.funscript']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
