/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// macOS `._` metadata files (PR #5, EricTheRed241). macOS leaves `._Name.ext`
// beside each file on exFAT / FAT32 / network drives. The library listed
// `._Video.mp4` as a video, and with the folder listed in NTFS order paired
// `Video.mp4` with `._Video.funscript` (name matching drops the punctuation),
// which then failed to load. They are now left out of every way in and never
// deleted. Both listing orders are run, because the bug only showed in one.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isAppleDoubleName as rendererTwin } from '../../renderer/js/apple-double.js';

const require_ = createRequire(import.meta.url);
const { isAppleDoubleName } = require_('../../electron/apple-double.js');
const { scanLibrary } = require_('../../electron/library-scan.js');

describe('isAppleDoubleName (main and renderer twins)', () => {
  const cases = [
    ['._Video.mp4', true],
    ['._Video.funscript', true],
    ['._x', true],
    ['D:\\Library\\Sub\\._Video.mp4', true],
    ['/Volumes/USB/._Video.funscript', true],
    ['Video.mp4', false],
    ['foo._bar.mp4', false],
    ['D:\\Library\\foo._bar.mp4', false],
    ['C:\\._folder\\Video.mp4', false],
    ['._', false],
    ['.hidden.mp4', false],
    ['', false],
    [null, false],
    [undefined, false],
    [42, false],
  ];
  for (const [input, want] of cases) {
    it(`${JSON.stringify(input)} -> ${want}`, () => {
      expect(isAppleDoubleName(input)).toBe(want);
      expect(rendererTwin(input)).toBe(want);
    });
  }
});

describe('scanLibrary leaves macOS `._` files out, in either listing order', () => {
  let tmp;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-appledouble-')); });
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  const write = (rel, body = 'x') => {
    const p = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
    return p;
  };
  const SCRIPT = '{"actions":[{"at":0,"pos":0},{"at":500,"pos":100}]}';
  const RESOURCE_FORK = '\u0000\u0005\u0016\u0007Mac OS X        ';

  function folder() {
    write('Video.mp4');
    write('Video.funscript', SCRIPT);
    write('._Video.mp4', RESOURCE_FORK);
    write('._Video.funscript', RESOURCE_FORK);
    write('._Video.srt', RESOURCE_FORK);
    write('Video.srt', '1\n00:00:00,000 --> 00:00:01,000\nhi\n');
    write('Sub/Clip.mp4');
    write('Sub/Clip.funscript', SCRIPT);
    write('Sub/Clip.twist.funscript', SCRIPT);
    write('Sub/._Clip.twist.funscript', RESOURCE_FORK);
    write('Sub/._Clip.mp4', RESOURCE_FORK);
    write('Sub/foo._bar.mp4');
    write('Sub/foo._bar.funscript', SCRIPT);
    write('Sub/._Orphan.funscript', RESOURCE_FORK);
  }

  // fs.promises.readdir with the folder's entries in a forced order: the bug
  // depended on whether `._Video.funscript` was listed before `Video.funscript`.
  const ordered = (dir) => vi.fn(async (d, opts) => {
    const list = await fs.promises.readdir(d, opts);
    const name = (e) => (typeof e === 'string' ? e : e.name);
    return list.slice().sort((a, b) => (dir === 'asc' ? 1 : -1) * (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0));
  });

  for (const order of ['asc', 'desc']) {
    it(`pairs each real video with its real script and lists no \`._\` file (${order})`, async () => {
      folder();
      const log = { info: vi.fn(), warn: vi.fn() };
      const res = await scanLibrary(tmp, {}, { log, readdir: ordered(order), withStats: false });

      const byName = Object.fromEntries(res.videos.map((v) => [path.basename(v.path), v]));
      expect(Object.keys(byName).sort()).toEqual(['Clip.mp4', 'Video.mp4', 'foo._bar.mp4']);
      expect(path.basename(byName['Video.mp4'].funscriptPath)).toBe('Video.funscript');
      expect(path.basename(byName['Video.mp4'].subtitlePath)).toBe('Video.srt');
      expect(path.basename(byName['Clip.mp4'].funscriptPath)).toBe('Clip.funscript');
      expect(path.basename(byName['foo._bar.mp4'].funscriptPath)).toBe('foo._bar.funscript');

      // Nowhere in the result: not as a video, a script, a variant, a companion
      // axis, an unmatched script or subtitle, or in the all-scripts list.
      const everyPath = JSON.stringify(res);
      expect(everyPath).not.toMatch(/[\\/]\._/);
      expect(res.unmatchedFunscripts.map((p) => path.basename(p.path || p))).not.toContain('._Orphan.funscript');

      // One log line says what was left out.
      expect(log.info.mock.calls.some(([m]) => /Left out 6 macOS metadata file/.test(m))).toBe(true);
    });
  }

  it('never deletes or changes the `._` files', async () => {
    folder();
    const before = fs.readFileSync(path.join(tmp, '._Video.funscript'));
    await scanLibrary(tmp, {}, { log: { info() {}, warn() {} }, withStats: false });
    expect(fs.existsSync(path.join(tmp, '._Video.mp4'))).toBe(true);
    expect(fs.readFileSync(path.join(tmp, '._Video.funscript'))).toEqual(before);
    expect(fs.existsSync(path.join(tmp, 'Sub', '._Clip.mp4'))).toBe(true);
  });

  it('still walks into a FOLDER whose name starts with `._`', async () => {
    write('._Folder/Inside.mp4');
    write('._Folder/Inside.funscript', SCRIPT);
    const res = await scanLibrary(tmp, {}, { log: { info() {}, warn() {} }, withStats: false });
    expect(res.videos.map((v) => path.basename(v.path))).toEqual(['Inside.mp4']);
    expect(path.basename(res.videos[0].funscriptPath)).toBe('Inside.funscript');
  });
});
