/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// The library snapshot: the last full scan, painted at launch while the real
// scan runs (electron/library-snapshot.js + renderer/js/library-snapshot.js).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { snapshotKey, buildSnapshotPayload, readSnapshotPayload } from '../../renderer/js/library-snapshot.js';

const require_ = createRequire(import.meta.url);
const { createLibrarySnapshotStore, SNAPSHOT_VERSION, FILE_NAME } = require_('../../electron/library-snapshot.js');

const quietLog = { info() {}, warn() {} };
let tmp;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-snap-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const video = (p, extra = {}) => ({ name: path.basename(p), path: p, hasFunscript: false, variants: [], ...extra });

describe('snapshot store (main process)', () => {
  it('round-trips a snapshot under its key', async () => {
    const store = createLibrarySnapshotStore({ dir: tmp, log: quietLog });
    expect(await store.write({ key: 'k1', videos: [video('/a.mp4')], allFunscripts: [] })).toBe(true);
    const got = await store.read('k1');
    expect(got.version).toBe(SNAPSHOT_VERSION);
    expect(got.videos.map((v) => v.path)).toEqual(['/a.mp4']);
    expect(typeof got.savedAt).toBe('number');
  });

  it('answers null for another key, an older version, a corrupt or missing file', async () => {
    const store = createLibrarySnapshotStore({ dir: tmp, log: quietLog });
    expect(await store.read('k1')).toBeNull(); // missing
    await store.write({ key: 'k1', videos: [video('/a.mp4')] });
    expect(await store.read('other')).toBeNull();
    expect(await store.read('')).toBeNull();

    const file = path.join(tmp, FILE_NAME);
    const [headerLine, body] = fs.readFileSync(file, 'utf8').split('\n');
    const header = JSON.parse(headerLine);
    fs.writeFileSync(file, `${JSON.stringify({ ...header, version: SNAPSHOT_VERSION - 1 })}\n${body}`);
    expect(await store.read('k1')).toBeNull();
    // The version-1 format: one JSON object, no header line.
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(body), version: 1 }));
    expect(await store.read('k1')).toBeNull();
    expect(await store.readRaw('k1')).toBeNull();

    fs.writeFileSync(file, '{"key":"k1","videos":[{"pa');
    expect(await store.read('k1')).toBeNull();
  });

  it('refuses a malformed payload without touching the stored one', async () => {
    const store = createLibrarySnapshotStore({ dir: tmp, log: quietLog });
    await store.write({ key: 'k1', videos: [video('/a.mp4')] });
    expect(await store.write(null)).toBe(false);
    expect(await store.write({ key: 'k1', videos: 'nope' })).toBe(false);
    expect((await store.read('k1')).videos).toHaveLength(1);
  });

  it('writes only the newest of a burst, and leaves no temp files', async () => {
    const store = createLibrarySnapshotStore({ dir: tmp, log: quietLog });
    const writes = [1, 2, 3, 4].map((n) => store.write({ key: 'k', videos: [video(`/v${n}.mp4`)] }));
    const results = await Promise.all(writes);
    // The first may already be running; the last always lands.
    expect(results[3]).toBe(true);
    expect((await store.read('k')).videos[0].path).toBe('/v4.mp4');
    expect(fs.readdirSync(tmp)).toEqual([FILE_NAME]);
  });

  // The main process must not parse or build a snapshot body: tens of MB on a
  // large library, and JSON.parse plus the IPC clone ran on the main thread
  // (~250 ms for a real 12.8 MB file, seconds near the cap), freezing the app.
  it('readRaw checks the key from the header alone and returns the body as text', async () => {
    const store = createLibrarySnapshotStore({ dir: tmp, log: quietLog });
    const json = JSON.stringify({ key: 'k1', videos: [video('/a.mp4')] });
    expect(await store.write({ key: 'k1', json })).toBe(true);
    expect(await store.readRaw('k1')).toBe(json);
    expect(await store.readRaw('other')).toBeNull();
    // A body main cannot parse still passes main (the renderer rejects it):
    // proof the body is not parsed there.
    expect(await store.write({ key: 'k1', json: '{"key":"k1","videos":[{"pa' })).toBe(true);
    expect(await store.readRaw('k1')).toBe('{"key":"k1","videos":[{"pa');
    expect(readSnapshotPayload(await store.readRaw('k1'), 'k1')).toBeNull();
  });

  it('the renderer reads the text body readRaw returns', async () => {
    const store = createLibrarySnapshotStore({ dir: tmp, log: quietLog });
    await store.write({ key: 'k1', videos: [video('/a.mp4'), video('/b.mp4')] });
    const got = readSnapshotPayload(await store.readRaw('k1'), 'k1');
    expect(got.videos.map((v) => v.path)).toEqual(['/a.mp4', '/b.mp4']);
  });

  it('clear() removes the file', async () => {
    const store = createLibrarySnapshotStore({ dir: tmp, log: quietLog });
    await store.write({ key: 'k', videos: [video('/a.mp4')] });
    await store.clear();
    expect(fs.existsSync(path.join(tmp, FILE_NAME))).toBe(false);
    expect(await store.read('k')).toBeNull();
  });
});

describe('snapshotKey', () => {
  const A = { path: 'D:/Videos', name: 'Videos' };
  const B = { path: 'E:/More', name: 'More' };

  it('ignores source order', () => {
    expect(snapshotKey({ sources: [A, B] })).toBe(snapshotKey({ sources: [B, A] }));
  });

  it('changes with the sources, their names and the one-video-folder setting', () => {
    const base = snapshotKey({ sources: [A, B] });
    expect(snapshotKey({ sources: [A] })).not.toBe(base);
    expect(snapshotKey({ sources: [A, { ...B, name: 'Renamed' }] })).not.toBe(base);
    expect(snapshotKey({ sources: [A, B], folderScriptsAsVariants: true })).not.toBe(base);
  });

  it('is empty with no active source, so nothing is ever painted for none', () => {
    expect(snapshotKey({ sources: [] })).toBe('');
    expect(snapshotKey({ sources: [{ path: '' }, null] })).toBe('');
  });
});

describe('snapshot payload', () => {
  it('stores files only (saved streams come from settings) and drops non-JSON fields', () => {
    const payload = buildSnapshotPayload({
      key: 'k',
      videos: [
        video('/a.mp4', { _multiAxis: { axes: { roll: '/a.roll.funscript' } }, cb: () => 1 }),
        { name: 'stream', path: 'stream:abc', _stream: true },
      ],
      allFunscripts: [{ name: 'a.funscript', path: '/a.funscript' }],
    });
    expect(payload.videos.map((v) => v.path)).toEqual(['/a.mp4']);
    expect(payload.videos[0]._multiAxis.axes.roll).toBe('/a.roll.funscript');
    expect('cb' in payload.videos[0]).toBe(false);
    expect(payload.unmatchedFunscripts).toEqual([]);
  });

  it('is null with no key or no files', () => {
    expect(buildSnapshotPayload({ key: '', videos: [video('/a.mp4')] })).toBeNull();
    expect(buildSnapshotPayload({ key: 'k', videos: [] })).toBeNull();
  });

  it('reads back only a well-formed snapshot for the same key', () => {
    const stored = { key: 'k', videos: [video('/a.mp4'), { name: 'bad' }, null], allFunscripts: [{ path: '/x' }, 7] };
    const got = readSnapshotPayload(stored, 'k');
    expect(got.videos.map((v) => v.path)).toEqual(['/a.mp4']);
    expect(got.allFunscripts).toEqual([{ path: '/x' }]);
    expect(readSnapshotPayload(stored, 'other')).toBeNull();
    expect(readSnapshotPayload({ key: 'k', videos: [] }, 'k')).toBeNull();
    expect(readSnapshotPayload(null, 'k')).toBeNull();
  });
});
