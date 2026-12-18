/**
 * jsdom: the dialog part builds DOM, and i18n.js branches on `typeof window`.
 */
// Likely pairs (pallokala2, forum #508; Dave 2026-12-10: pair without touching
// files, a separate per-pair "Rename script to match" with a confirm and Undo).
//   - the matcher (renderer/js/likely-pairs.js): the length, the name, one-to-one
//   - the dialog (renderer/components/likely-pairs-modal.js) with fakes for the
//     library and main: what it lists, pairs, renames and undoes
//   - main's rename (electron/main.js rename-script-to-match) on real files
//   - the library's one-write pairing and its exact Undo
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { scriptLengthMs, lengthsMatch, findLikelyPairs, matchingScriptName } from '../../renderer/js/likely-pairs.js';
import { LikelyPairsModal } from '../../renderer/components/likely-pairs-modal.js';
import { liftMainHandler } from './helpers/main-handlers.js';

const { Library } = await import('../../renderer/components/library.js');
const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
beforeEach(() => { _setBundlesForTests('en', EN, EN); document.body.innerHTML = '<div id="app"></div><div id="toast-container"></div>'; });
afterEach(() => { document.querySelectorAll('.modal-overlay').forEach((o) => o.remove()); });

const acts = (endMs) => [{ at: 0, pos: 0 }, { at: Math.round(endMs / 2), pos: 100 }, { at: endMs, pos: 0 }];

describe('the matcher', () => {
  it('a script\u2019s length is its last point', () => {
    expect(scriptLengthMs(acts(600000))).toBe(600000);
    expect(scriptLengthMs([])).toBeNull();
    expect(scriptLengthMs(null)).toBeNull();
  });

  it('lengths match: the script may stop up to 10 s (or 3 %) before the end, never well after', () => {
    expect(lengthsMatch(600, 600000)).toBe(true);
    expect(lengthsMatch(600, 591000)).toBe(true);      // 9 s early (credits)
    expect(lengthsMatch(600, 585000)).toBe(true);      // 15 s early: within 3 % of 600 s (18 s)
    expect(lengthsMatch(600, 580000)).toBe(false);     // 20 s early: past both 10 s and 3 %
    expect(lengthsMatch(3600, 3500000)).toBe(true);    // 100 s early on an hour: within 3 %
    expect(lengthsMatch(600, 603000)).toBe(true);      // a point on the very end
    expect(lengthsMatch(600, 605000)).toBe(false);     // 5 s past the video
    expect(lengthsMatch(0, 600000)).toBe(false);       // length unknown
  });

  it('pairs by length with a loosely similar name, and by a strong name alone; each used once', () => {
    const videos = [
      { path: 'v1', name: 'Nurse Brandy Double Feature.mp4', duration: 900 },
      { path: 'v2', name: 'Unrelated Holiday Clip.mp4', duration: 300 },
      { path: 'v3', name: 'Morning Session Part 2.mp4', duration: 1200 },
    ];
    const scripts = [
      { path: 's1', name: 'Brandy Renee - Double Feature (Nurse).funscript', lengthMs: 895000 },
      { path: 's2', name: 'Morning Session Part 2 v2.funscript', lengthMs: null },
      { path: 's3', name: 'Completely Different Thing.funscript', lengthMs: 300000 },
    ];
    const pairs = findLikelyPairs(videos, scripts);
    const by = Object.fromEntries(pairs.map((p) => [p.video.path, p]));
    expect(by.v1.script.path).toBe('s1');
    expect(by.v1.lengthMatch).toBe(true);
    expect(by.v3.script.path).toBe('s2');               // name alone, length unknown
    expect(by.v2).toBeUndefined();                       // same length, nothing in common: no
    expect(new Set(pairs.map((p) => p.script.path)).size).toBe(pairs.length);
  });

  it('the matching name: the video\u2019s own, null when it already has it', () => {
    expect(matchingScriptName('Clip One.mp4', 'Scripter Title.funscript')).toBe('Clip One.funscript');
    expect(matchingScriptName('Clip One.mp4', 'clip one.funscript')).toBeNull();
    expect(matchingScriptName('Clip.With.Dots.mkv', 'x.funscript')).toBe('Clip.With.Dots.funscript');
  });
});

describe('the dialog', () => {
  const VIDEOS = [
    { path: 'C:\\Lib\\Nurse Brandy Double Feature.mp4', name: 'Nurse Brandy Double Feature.mp4', duration: 900, hasFunscript: false },
    { path: 'C:\\Lib\\Paired Already.mp4', name: 'Paired Already.mp4', duration: 900, hasFunscript: true },
  ];
  const SCRIPTS = [{ path: 'C:\\Lib\\Scripts\\Brandy Renee - Double Feature (Nurse).funscript', name: 'Brandy Renee - Double Feature (Nurse).funscript' }];
  function open(over = {}) {
    const deps = {
      getVideos: () => VIDEOS,
      getScripts: () => SCRIPTS,
      readScript: vi.fn(async () => JSON.stringify({ actions: acts(895000) })),
      applyPairs: vi.fn(() => 'token'),
      undoPairs: vi.fn(),
      renameScript: vi.fn(async (p, name) => ({ ok: true, path: path.win32.join(path.win32.dirname(p), name) })),
      onChanged: vi.fn(),
      ...over,
    };
    const modal = new LikelyPairsModal(deps);
    const shown = modal.show();
    return { modal, deps, shown };
  }
  const rows = () => [...document.querySelectorAll('.likely-pairs__item')];

  it('lists the likely pair (unpaired videos only) with why, ticked; Pair pairs it and offers Undo', async () => {
    const { deps, shown } = open();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const row = rows()[0];
    expect(row.querySelector('.likely-pairs__video').textContent).toBe('Nurse Brandy Double Feature.mp4');
    expect(row.querySelector('.likely-pairs__why').textContent).toContain('Same length');
    expect(row.querySelector('.likely-pairs__check').checked).toBe(true);
    const pairBtn = document.querySelector('.likely-pairs__pair');
    expect(pairBtn.textContent).toBe('Pair 1 video');
    pairBtn.click();
    expect(deps.applyPairs).toHaveBeenCalledWith([{ videoPath: VIDEOS[0].path, scriptPath: SCRIPTS[0].path }]);
    expect(await shown).toBe(1);
    const toast = document.querySelector('.toast');
    expect(toast.textContent).toContain('Paired 1 video with its script');
    toast.querySelector('button.toast__action, .toast__undo, button:not(.toast__close)').click();
    expect(deps.undoPairs).toHaveBeenCalledWith('token');
  });

  it('a video with no length yet takes the backend\u2019s probed one (a new video, its card never shown)', async () => {
    const fresh = [{ ...VIDEOS[0], duration: null }];
    const getDurations = vi.fn(async () => ({ [VIDEOS[0].path]: 900 }));
    open({ getVideos: () => fresh, getDurations });
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(getDurations).toHaveBeenCalledTimes(1);
    expect(rows()[0].querySelector('.likely-pairs__why').textContent).toContain('Same length');
    expect(fresh[0].duration).toBeNull();                       // the library's own object is left alone
    document.querySelector('.modal-overlay .modal-close-btn')?.click();
  });

  it('every length known: the backend is not asked', async () => {
    const getDurations = vi.fn(async () => ({}));
    open({ getDurations });
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(getDurations).not.toHaveBeenCalled();
    document.querySelector('.modal-overlay .modal-close-btn')?.click();
  });

  it('unticking leaves nothing to pair', async () => {
    open();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const box = rows()[0].querySelector('.likely-pairs__check');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(document.querySelector('.likely-pairs__pair').disabled).toBe(true);
  });

  it('Rename asks first; Cancel renames nothing', async () => {
    const { deps } = open();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].querySelector('.likely-pairs__rename').click();
    await vi.waitFor(() => expect(document.querySelectorAll('.modal-overlay').length).toBe(2));
    const confirmText = [...document.querySelectorAll('.modal-message')].pop().textContent;
    expect(confirmText).toContain('becomes "Nurse Brandy Double Feature.funscript", in the same folder');
    [...document.querySelectorAll('.modal-btn--secondary')].pop().click();
    await new Promise((r) => setTimeout(r, 10));
    expect(deps.renameScript).not.toHaveBeenCalled();
  });

  it('Rename confirmed: renamed in its folder, paired to the new name, Undo renames it back', async () => {
    const { deps } = open();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].querySelector('.likely-pairs__rename').click();
    await vi.waitFor(() => expect(document.querySelectorAll('.modal-overlay').length).toBe(2));
    expect([...document.querySelectorAll('.modal-btn--danger')].pop().textContent).toBe('Rename');
    [...document.querySelectorAll('.modal-btn--danger')].pop().click();
    await vi.waitFor(() => expect(deps.renameScript).toHaveBeenCalledWith(SCRIPTS[0].path, 'Nurse Brandy Double Feature.funscript'));
    await vi.waitFor(() => expect(deps.applyPairs).toHaveBeenCalledWith([{ videoPath: VIDEOS[0].path, scriptPath: 'C:\\Lib\\Scripts\\Nurse Brandy Double Feature.funscript' }]));
    expect(rows()[0].querySelector('.likely-pairs__side').textContent).toBe('Renamed');
    expect(deps.onChanged).toHaveBeenCalled();
    const toast = [...document.querySelectorAll('.toast')].find((x) => x.textContent.includes('Renamed to'));
    toast.querySelector('button:not(.toast__close)').click();
    await vi.waitFor(() => expect(deps.renameScript).toHaveBeenLastCalledWith('C:\\Lib\\Scripts\\Nurse Brandy Double Feature.funscript', SCRIPTS[0].name));
    expect(deps.undoPairs).toHaveBeenCalled();
  });

  // Test run 2026-12-18 T4: after a Rename the row kept the old script name;
  // after its Undo the open dialog still said Renamed, unticked, Pair off.
  it('Rename shows the new name; its Undo offers the row again under the old one, ticked, Pair on', async () => {
    const { deps } = open();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].querySelector('.likely-pairs__rename').click();
    await vi.waitFor(() => expect(document.querySelectorAll('.modal-overlay').length).toBe(2));
    [...document.querySelectorAll('.modal-btn--danger')].pop().click();
    await vi.waitFor(() => expect(rows()[0].querySelector('.likely-pairs__side').textContent).toBe('Renamed'));
    expect(rows()[0].querySelector('.likely-pairs__script').textContent).toBe('Nurse Brandy Double Feature.funscript');
    expect(document.querySelector('.likely-pairs__pair').disabled).toBe(true);
    const toast = [...document.querySelectorAll('.toast')].find((x) => x.textContent.includes('Renamed to'));
    toast.querySelector('button:not(.toast__close)').click();
    await vi.waitFor(() => expect(rows()[0].querySelector('.likely-pairs__rename')).not.toBeNull());
    const row = rows()[0];
    expect(row.querySelector('.likely-pairs__script').textContent).toBe(SCRIPTS[0].name);
    expect(row.querySelector('.likely-pairs__check').checked).toBe(true);
    expect(row.querySelector('.likely-pairs__check').disabled).toBe(false);
    const pairBtn = document.querySelector('.likely-pairs__pair');
    expect(pairBtn.disabled).toBe(false);
    pairBtn.click();
    expect(deps.applyPairs).toHaveBeenLastCalledWith([{ videoPath: VIDEOS[0].path, scriptPath: SCRIPTS[0].path }]);
  });

  it('a name already taken is said, nothing paired', async () => {
    const { deps } = open({ renameScript: vi.fn(async () => ({ ok: false, code: 'exists' })) });
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].querySelector('.likely-pairs__rename').click();
    await vi.waitFor(() => expect(document.querySelectorAll('.modal-overlay').length).toBe(2));
    [...document.querySelectorAll('.modal-btn--danger')].pop().click();
    await vi.waitFor(() => expect([...document.querySelectorAll('.toast')].some((x) => x.textContent.includes('already in that folder'))).toBe(true));
    expect(deps.applyPairs).not.toHaveBeenCalled();
  });

  it('nothing likely: says so', async () => {
    open({ getScripts: () => [{ path: 'x', name: 'Totally Else.funscript' }], readScript: async () => JSON.stringify({ actions: acts(10000) }) });
    await vi.waitFor(() => expect(document.querySelector('.likely-pairs__status')?.textContent).toContain('No likely pairs found'));
  });
});

describe("main's rename-script-to-match on real files", () => {
  let tmp;
  let handler;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'funsync-rename-'));
    fs.mkdirSync(path.join(tmp, 'Lib', 'Scripts'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'Lib', 'Scripts', 'Scripter Title.funscript'), '{"actions":[]}');
    fs.writeFileSync(path.join(tmp, 'Lib', 'Scripts', 'Taken.funscript'), 'other');
    const store = { getSetting: (k) => (k === 'library.sources' ? [{ path: path.join(tmp, 'Lib'), enabled: true }] : undefined) };
    handler = liftMainHandler('rename-script-to-match', { fs, path, store, log: { info: vi.fn(), warn: vi.fn() } });
  });
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
  const P = (...p) => path.join(tmp, 'Lib', 'Scripts', ...p);

  it('renames in its own folder and back', async () => {
    const res = await handler({}, P('Scripter Title.funscript'), 'Clip One.funscript');
    expect(res).toEqual({ ok: true, path: P('Clip One.funscript') });
    expect(fs.existsSync(P('Clip One.funscript'))).toBe(true);
    expect(fs.existsSync(P('Scripter Title.funscript'))).toBe(false);
    expect((await handler({}, P('Clip One.funscript'), 'Scripter Title.funscript')).ok).toBe(true);
  });

  it('never over another file', async () => {
    expect(await handler({}, P('Scripter Title.funscript'), 'Taken.funscript')).toEqual({ ok: false, code: 'exists' });
    expect(fs.readFileSync(P('Taken.funscript'), 'utf8')).toBe('other');
  });

  it('refuses a folder in the name, another type, a file outside the library, a missing file', async () => {
    expect((await handler({}, P('Scripter Title.funscript'), '..\\Escape.funscript')).code).toBe('invalid');
    expect((await handler({}, P('Scripter Title.funscript'), 'x/Escape.funscript')).code).toBe('invalid');
    expect((await handler({}, P('Scripter Title.funscript'), 'Clip.mp4')).code).toBe('invalid');
    const outside = path.join(tmp, 'Elsewhere.funscript');
    fs.writeFileSync(outside, '{}');
    expect((await handler({}, outside, 'Clip.funscript')).code).toBe('outsideLibrary');
    expect((await handler({}, P('Missing.funscript'), 'Clip.funscript')).code).toBe('notFound');
    expect(fs.existsSync(P('Scripter Title.funscript'))).toBe(true);
  });
});

describe("the library's one-write pairing", () => {
  it('pairs in one settings write, keeps other slots, and Undo puts each entry back exactly', () => {
    let assoc = { 'C:\\Lib\\B.mp4': { active: 'multi', single: null, multi: { main: 'm', axes: {} }, custom: null } };
    const writes = [];
    const lib = Object.create(Library.prototype);
    lib._settings = { get: (k) => (k === 'library.associations' ? assoc : undefined), set: (k, v) => { writes.push(k); assoc = v; } };
    lib._videos = [{ path: 'C:\\Lib\\A.mp4' }, { path: 'C:\\Lib\\B.mp4' }];
    lib._unmatchedFunscripts = [{ path: 'C:\\Lib\\a.funscript' }, { path: 'C:\\Lib\\b.funscript' }, { path: 'C:\\Lib\\other.funscript' }];
    lib._syncVideoStateForActive = vi.fn();
    lib._applyFilters = vi.fn();
    lib._registerWithBackend = vi.fn();
    lib.ensureScanned = vi.fn(async () => {});
    const token = lib.applyLikelyPairs([
      { videoPath: 'C:\\Lib\\A.mp4', scriptPath: 'C:\\Lib\\a.funscript' },
      { videoPath: 'C:\\Lib\\B.mp4', scriptPath: 'C:\\Lib\\b.funscript' },
    ]);
    expect(writes).toEqual(['library.associations']);
    expect(assoc['C:\\Lib\\A.mp4'].active).toBe('single');
    expect(assoc['C:\\Lib\\B.mp4'].multi).toEqual({ main: 'm', axes: {} });   // the other slot kept
    expect(lib._unmatchedFunscripts.map((s) => s.path)).toEqual(['C:\\Lib\\other.funscript']);
    lib.undoLikelyPairs(token);
    expect(assoc['C:\\Lib\\A.mp4']).toBeUndefined();
    expect(assoc['C:\\Lib\\B.mp4']).toEqual({ active: 'multi', single: null, multi: { main: 'm', axes: {} }, custom: null });
    expect(lib.ensureScanned).toHaveBeenCalledWith({ forceRescan: true });
  });
});
