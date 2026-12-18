/**
 * jsdom on purpose: drag-drop.js and library.js import modules that branch on
 * `typeof window` (notes/CLAUDE.md "Test environments").
 */
// macOS `._` metadata files (PR #5) through the other ways in: a drop, the
// Open dialog, the VR panel's "every video in this folder" listing, and the
// library's "is this file provably gone?" guard. Never loaded, never deleted.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DragDrop } from '../../renderer/js/drag-drop.js';
import { liftMainHandler } from './helpers/main-handlers.js';

const { Library } = await import('../../renderer/components/library.js');
const require_ = createRequire(import.meta.url);
const electronDir = path.resolve(path.dirname(require_.resolve('../../electron/apple-double.js')));
const mainRequire = (id) => require_(id.startsWith('./') ? path.join(electronDir, id) : id);

describe('drops and the Open dialog leave `._` files out', () => {
  let onVideo; let onFunscript; let onSubtitle; let onUnsupported; let dd; let savedFunsync;
  beforeEach(() => {
    document.body.innerHTML = '';
    onVideo = vi.fn(); onFunscript = vi.fn(); onSubtitle = vi.fn(); onUnsupported = vi.fn();
    dd = new DragDrop({ dropZoneElement: null, onVideoFile: onVideo, onFunscriptFile: onFunscript, onSubtitleFile: onSubtitle, onUnsupported });
    savedFunsync = window.funsync;
  });
  afterEach(() => { window.funsync = savedFunsync; });

  const drop = (names) => dd._onDrop({
    dataTransfer: { files: names.map((n) => new File(['x'], n)), types: ['Files'] },
    preventDefault: vi.fn(),
  });

  it('a folder dragged from a Mac drive: only the real video and script load', () => {
    drop(['._Video.mp4', '._Video.funscript', 'Video.mp4', 'Video.funscript', '._Video.srt']);
    expect(onVideo).toHaveBeenCalledTimes(1);
    expect(onVideo.mock.calls[0][0].name).toBe('Video.mp4');
    expect(onFunscript).toHaveBeenCalledTimes(1);
    expect(onFunscript.mock.calls[0][0].name).toBe('Video.funscript');
    expect(onSubtitle).not.toHaveBeenCalled();
    expect(onUnsupported).not.toHaveBeenCalled();   // quiet when something real came with them
  });

  it('a name with `._` in the middle is an ordinary file', () => {
    drop(['foo._bar.mp4']);
    expect(onVideo).toHaveBeenCalledTimes(1);
    expect(onVideo.mock.calls[0][0].name).toBe('foo._bar.mp4');
  });

  it('only `._` files: nothing loads and the user is told why', () => {
    drop(['._Video.mp4']);
    expect(onVideo).not.toHaveBeenCalled();
    expect(onUnsupported).toHaveBeenCalledTimes(1);
    expect(onUnsupported.mock.calls[0][0]).toContain('._Video.mp4');
    expect(onUnsupported.mock.calls[0][0]).toMatch(/macOS/);
  });

  it('several `._` files alone: one message, in the plural', () => {
    drop(['._A.mp4', '._A.funscript']);
    expect(onVideo).not.toHaveBeenCalled();
    expect(onFunscript).not.toHaveBeenCalled();
    expect(onUnsupported).toHaveBeenCalledTimes(1);
    expect(onUnsupported.mock.calls[0][0]).toMatch(/These are macOS metadata files/);
  });

  it('the Open dialog: a multi-pick with `._` files loads only the real ones', async () => {
    window.funsync = { ...(savedFunsync || {}), openFileDialog: vi.fn(async () => [
      { name: '._Clip.mp4', path: 'E:\\Mac\\._Clip.mp4' },
      { name: 'Clip.mp4', path: 'E:\\Mac\\Clip.mp4' },
      { name: '._Clip.funscript', path: 'E:\\Mac\\._Clip.funscript', textContent: '\u0000\u0005' },
      { name: 'Clip.funscript', path: 'E:\\Mac\\Clip.funscript', textContent: '{"actions":[]}' },
    ]) };
    await dd._openNativeDialog();
    expect(onVideo).toHaveBeenCalledTimes(1);
    expect(onVideo.mock.calls[0][0].path).toBe('E:\\Mac\\Clip.mp4');
    expect(onFunscript).toHaveBeenCalledTimes(1);
    expect(onFunscript.mock.calls[0][0].path).toBe('E:\\Mac\\Clip.funscript');
  });
});

describe("main's enumerate-folder-videos (VR panel: every video in this folder)", () => {
  let tmp;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-enum-')); });
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  it('lists the real videos only and leaves the `._` files on disk', async () => {
    for (const n of ['A.mp4', '._A.mp4', 'B.mkv', '._B.mkv', 'foo._bar.mp4', 'A.funscript']) fs.writeFileSync(path.join(tmp, n), 'x');
    const handler = liftMainHandler('enumerate-folder-videos', { fs, path, require: mainRequire, log: { warn: vi.fn() } });
    const out = await handler({}, tmp);
    expect(out.map((p) => path.basename(p)).sort()).toEqual(['A.mp4', 'B.mkv', 'foo._bar.mp4']);
    expect(fs.existsSync(path.join(tmp, '._A.mp4'))).toBe(true);
  });
});

describe('the library never reads a `._` file missing from the scan as deleted', () => {
  const lib = {
    _scannedSourceRoots: ['E:\\Mac'],
    _isUnderUnavailableSource: () => false,
  };
  const gone = (p) => Library.prototype._isProvablyGone.call(lib, p);

  it('a real file under a scanned source, missing from the scan, is provably gone', () => {
    expect(gone('E:\\Mac\\Deleted.mp4')).toBe(true);
  });

  it('a `._` file is not: the scan leaves it out on purpose', () => {
    expect(gone('E:\\Mac\\._Video.mp4')).toBe(false);
    expect(gone('E:\\Mac\\Sub\\._Video.funscript')).toBe(false);
  });
});
