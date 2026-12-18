/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Where each file dialog opens (electron/dialog-folders.js). Electron 43
// opens a dialog that names no folder in Downloads every time, and Windows no
// longer brings back the folder used last (checked on Electron 45,
// 2026-12-08: Select Folder and Save As both opened in Downloads). FunSync
// remembers the last folder per kind of dialog in its own small file in the
// data folder, never in config.json, and never creates a folder.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { liftMainHandler } from './helpers/main-handlers.js';

const requireElectron = createRequire(path.resolve('electron/main.js'));
const { createDialogFolders, KINDS, FILE_NAME } = requireElectron('./dialog-folders');

let tmp;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-folders-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const mk = (...parts) => { const p = path.join(tmp, ...parts); fs.mkdirSync(p, { recursive: true }); return p; };

describe('createDialogFolders: remembering', () => {
  it('nothing remembered: an open dialog gets no folder, a save dialog the bare name', async () => {
    const f = createDialogFolders({ dir: mk('data') });
    await expect(f.openPath('media')).resolves.toBeUndefined();
    await expect(f.savePath('backup', 'funsync-backup.zip')).resolves.toBe('funsync-backup.zip');
    expect(fs.existsSync(path.join(tmp, 'data', FILE_NAME))).toBe(false);
  });

  it('a picked file: its folder next time, also after a restart (a new instance)', async () => {
    const data = mk('data');
    const videos = mk('Videos', 'Clips');
    createDialogFolders({ dir: data }).remember('media', path.join(videos, 'a.mp4'));
    const again = createDialogFolders({ dir: data });
    await expect(again.openPath('media')).resolves.toBe(videos);
  });

  it('a picked folder (Add Source Folder): its PARENT, so the next source starts beside it', async () => {
    const data = mk('data');
    const lib = mk('Drive', 'funsc');
    mk('Drive', 'other-source');
    const f = createDialogFolders({ dir: data });
    f.remember('source', lib);
    await expect(f.openPath('source')).resolves.toBe(path.join(tmp, 'Drive'));
  });

  it('each kind keeps its own folder', async () => {
    const f = createDialogFolders({ dir: mk('data') });
    const a = mk('A'); const b = mk('B');
    f.remember('media', path.join(a, 'x.mp4'));
    f.remember('subtitle', path.join(b, 'x.srt'));
    await expect(f.openPath('media')).resolves.toBe(a);
    await expect(f.openPath('subtitle')).resolves.toBe(b);
    await expect(f.openPath('image')).resolves.toBeUndefined();
  });

  it('a save dialog: the suggested name inside the remembered folder', async () => {
    const f = createDialogFolders({ dir: mk('data') });
    const exports = mk('Exports');
    f.remember('backup', path.join(exports, 'old.zip'));
    await expect(f.savePath('backup', 'funsync-backup.zip')).resolves.toBe(path.join(exports, 'funsync-backup.zip'));
  });

  it('a save dialog keeps a suggested path that already says where (absolute) or has folders in it', async () => {
    const f = createDialogFolders({ dir: mk('data') });
    f.remember('report', path.join(mk('R'), 'r.txt'));
    const absolute = path.join(tmp, 'Elsewhere', 'report.txt');
    await expect(f.savePath('report', absolute)).resolves.toBe(absolute);
    const nested = path.join('sub', 'report.txt');
    await expect(f.savePath('report', nested)).resolves.toBe(nested);
    await expect(f.savePath('report', '')).resolves.toBe('');
  });

  it('the file holds only the folders, versioned, and nothing else', () => {
    const data = mk('data');
    const f = createDialogFolders({ dir: data });
    f.remember('script', path.join(mk('S'), 'a.funscript'));
    const stored = JSON.parse(fs.readFileSync(path.join(data, FILE_NAME), 'utf8'));
    expect(stored).toEqual({ version: 1, folders: { script: path.join(tmp, 'S') } });
    expect(fs.readdirSync(data)).toEqual([FILE_NAME]); // no .tmp left behind
  });
});

describe('createDialogFolders: absence is never destructive', () => {
  it('a remembered folder that is gone: its nearest parent that is there', async () => {
    const data = mk('data');
    const deep = mk('Ext', 'Pack', 'Deep');
    const f = createDialogFolders({ dir: data });
    f.remember('script', path.join(deep, 'a.funscript'));
    fs.rmSync(path.join(tmp, 'Ext', 'Pack'), { recursive: true });
    await expect(f.openPath('script')).resolves.toBe(path.join(tmp, 'Ext'));
  });

  it('never creates a remembered folder that is gone', async () => {
    const data = mk('data');
    const gone = mk('Gone');
    const f = createDialogFolders({ dir: data });
    f.remember('image', path.join(gone, 'p.jpg'));
    fs.rmSync(gone, { recursive: true });
    await f.openPath('image');
    await f.savePath('image', 'x.jpg');
    expect(fs.existsSync(gone)).toBe(false);
  });

  it('a damaged file: every dialog opens as Electron chooses, and the next pick writes a good one', async () => {
    const data = mk('data');
    fs.writeFileSync(path.join(data, FILE_NAME), '{ not json');
    const f = createDialogFolders({ dir: data });
    await expect(f.openPath('media')).resolves.toBeUndefined();
    const v = mk('V');
    f.remember('media', path.join(v, 'a.mp4'));
    expect(JSON.parse(fs.readFileSync(path.join(data, FILE_NAME), 'utf8')).folders.media).toBe(v);
  });

  it('stored values that are not plain absolute paths, or unknown kinds, are ignored', async () => {
    const data = mk('data');
    const good = mk('Good');
    fs.writeFileSync(path.join(data, FILE_NAME), JSON.stringify({
      version: 1,
      folders: { media: 'relative/folder', source: 42, image: 'C:\0bad', script: good, unknownKind: good },
    }));
    const f = createDialogFolders({ dir: data });
    await expect(f.openPath('media')).resolves.toBeUndefined();
    await expect(f.openPath('source')).resolves.toBeUndefined();
    await expect(f.openPath('image')).resolves.toBeUndefined();
    await expect(f.openPath('script')).resolves.toBe(good);
    await expect(f.openPath('unknownKind')).resolves.toBeUndefined();
  });

  it('remember ignores an unknown kind and anything but a plain absolute path', () => {
    const data = mk('data');
    const f = createDialogFolders({ dir: data });
    f.remember('nope', path.join(tmp, 'a.mp4'));
    f.remember('media', 'relative.mp4');
    f.remember('media', '');
    f.remember('media', null);
    f.remember('media', { path: tmp });
    expect(fs.existsSync(path.join(data, FILE_NAME))).toBe(false);
  });

  it('a failed write never throws, leaves no .tmp, and logs no path', () => {
    const data = mk('data');
    const warn = vi.fn();
    const fsApi = {
      readFileSync: fs.readFileSync,
      writeFileSync: fs.writeFileSync,
      renameSync: () => { const e = new Error('EPERM: operation not permitted, rename'); e.code = 'EPERM'; throw e; },
      unlinkSync: fs.unlinkSync,
    };
    const f = createDialogFolders({ dir: data, fsApi, log: { warn } });
    const secretFolder = mk('Private Stuff');
    expect(() => f.remember('media', path.join(secretFolder, 'clip.mp4'))).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain('Private Stuff');
    expect(fs.readdirSync(data)).toEqual([]);
  });

  it('the kinds are the eight dialog kinds main.js uses', () => {
    expect([...KINDS].sort()).toEqual(['backup', 'image', 'media', 'report', 'script', 'script-save', 'source', 'subtitle']);
  });
});

// ---- main.js: every handler asks, and remembers what was picked ----

function fakeFolders({ open = {}, save = {} } = {}) {
  return {
    openPath: vi.fn(async (kind) => open[kind]),
    savePath: vi.fn(async (kind, name) => (save[kind] ? `${save[kind]}/${name}` : name)),
    remember: vi.fn(),
  };
}
function fakeDialog(answer) {
  return {
    showOpenDialog: vi.fn(async () => answer),
    showSaveDialog: vi.fn(async () => answer),
  };
}
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

describe('main.js: the dialogs open where they were last used', () => {
  it('Add Source Folder: opens at the remembered folder and remembers the pick', async () => {
    const folders = fakeFolders({ open: { source: '/drive' } });
    const dialog = fakeDialog({ canceled: false, filePaths: ['/drive/funsc'] });
    const h = liftMainHandler('select-directory', { dialog, mainWindow: null, dialogFolders: () => folders });
    await expect(h({})).resolves.toBe('/drive/funsc');
    expect(dialog.showOpenDialog.mock.calls[0][1]).toMatchObject({ properties: ['openDirectory'], defaultPath: '/drive' });
    expect(folders.remember).toHaveBeenCalledWith('source', '/drive/funsc');
  });

  it('nothing remembered: no defaultPath at all (Electron decides, as before)', async () => {
    const folders = fakeFolders();
    const dialog = fakeDialog({ canceled: true, filePaths: [] });
    const h = liftMainHandler('select-directory', { dialog, mainWindow: null, dialogFolders: () => folders });
    await expect(h({})).resolves.toBeNull();
    expect('defaultPath' in dialog.showOpenDialog.mock.calls[0][1]).toBe(false);
    expect(folders.remember).not.toHaveBeenCalled();
  });

  it('lifted without the store (older tests): the dialog is exactly as before', async () => {
    const dialog = fakeDialog({ canceled: false, filePaths: ['/x/y'] });
    const h = liftMainHandler('select-directory', { dialog, mainWindow: null });
    await expect(h({})).resolves.toBe('/x/y');
    expect(dialog.showOpenDialog.mock.calls[0][1]).toEqual({ properties: ['openDirectory'] });
  });

  it('Open file (O): the media folder; the first picked file is remembered', async () => {
    const folders = fakeFolders({ open: { media: '/videos' } });
    const dialog = fakeDialog({ canceled: false, filePaths: ['/videos/a.mp4', '/videos/b.mp4'] });
    const h = liftMainHandler('open-file-dialog', { dialog, mainWindow: null, dialogFolders: () => folders, require: requireElectron, path, fs });
    const files = await h({});
    expect(files.map((x) => x.name)).toEqual(['a.mp4', 'b.mp4']);
    expect(dialog.showOpenDialog.mock.calls[0][1].defaultPath).toBe('/videos');
    expect(folders.remember).toHaveBeenCalledWith('media', '/videos/a.mp4');
  });

  it('a script pick: Locate\'s folder and "Pair a script…" (Downloads) still win over the remembered one', async () => {
    const folders = fakeFolders({ open: { script: '/remembered' } });
    const app = { getPath: vi.fn(() => '/Users/me/Downloads') };
    const dialog = fakeDialog({ canceled: false, filePaths: ['/picked/a.funscript'] });
    const h = liftMainHandler('select-funscript', { dialog, mainWindow: null, app, path, require: requireElectron, dialogFolders: () => folders });

    await h({}, { startIn: 'downloads' });
    expect(dialog.showOpenDialog.mock.calls[0][1].defaultPath).toBe('/Users/me/Downloads');

    await h({});
    expect(dialog.showOpenDialog.mock.calls[1][1].defaultPath).toBe('/remembered');
    expect(folders.remember).toHaveBeenLastCalledWith('script', '/picked/a.funscript');

    // Locate: the stored script's own folder (dialog-default-path.js), which exists here.
    const here = mk('Pack');
    await h({}, { defaultPath: path.join(here, 'gone.funscript') });
    expect(dialog.showOpenDialog.mock.calls[2][1].defaultPath).toBe(here);
  });

  it('subtitle and thumbnail pickers each use their own kind', async () => {
    for (const [channel, kind] of [['select-subtitle', 'subtitle'], ['select-thumbnail-image', 'image']]) {
      const folders = fakeFolders({ open: { [kind]: `/${kind}s` } });
      const dialog = fakeDialog({ canceled: false, filePaths: [`/${kind}s/file.x`] });
      const h = liftMainHandler(channel, { dialog, mainWindow: null, path, dialogFolders: () => folders });
      await expect(h({})).resolves.toEqual({ name: 'file.x', path: `/${kind}s/file.x` });
      expect(dialog.showOpenDialog.mock.calls[0][1].defaultPath).toBe(`/${kind}s`);
      expect(folders.remember).toHaveBeenCalledWith(kind, `/${kind}s/file.x`);
    }
  });

  it('Save funscript and the EroScripts download picker: the name inside the script-save folder', async () => {
    const folders = fakeFolders({ save: { 'script-save': '/scripts' } });
    const dialog = fakeDialog({ canceled: false, filePath: '/scripts/out.funscript' });
    const scriptBackups = { backupBeforeWrite: vi.fn(async () => {}) };
    const writes = [];
    const fsFake = { writeFileSync: (p, c) => writes.push([p, c]) };
    const save = liftMainHandler('save-funscript', { dialog, mainWindow: null, fs: fsFake, log, scriptBackups, dialogFolders: () => folders });
    await expect(save({}, '{"actions":[]}', 'My Video.funscript')).resolves.toBe('/scripts/out.funscript');
    expect(dialog.showSaveDialog.mock.calls[0][1].defaultPath).toBe('/scripts/My Video.funscript');
    expect(folders.remember).toHaveBeenCalledWith('script-save', '/scripts/out.funscript');
    expect(writes).toEqual([['/scripts/out.funscript', '{"actions":[]}']]);

    const pick = liftMainHandler('pick-download-save-path', { dialog, mainWindow: null, path, dialogFolders: () => folders });
    await pick({}, 'Pack.zip');
    expect(dialog.showSaveDialog.mock.calls[1][1].defaultPath).toBe('/scripts/Pack.zip');
  });

  it('Export backup and Save report: the name inside their own folders', async () => {
    const folders = fakeFolders({ save: { backup: '/backups', report: '/reports' } });
    const dialog = fakeDialog({ canceled: true });
    const exportH = liftMainHandler('export-data', { dialog, mainWindow: null, require: () => ({ exportData: vi.fn() }), dialogFolders: () => folders });
    await expect(exportH({}, {})).resolves.toEqual({ success: false, error: 'Cancelled' });
    expect(dialog.showSaveDialog.mock.calls[0][1].defaultPath).toBe('/backups/funsync-backup.zip');

    const reportH = liftMainHandler('save-text-file', { dialog, mainWindow: null, fs, log, dialogFolders: () => folders });
    await expect(reportH({}, { defaultPath: 'report.txt', content: 'x' })).resolves.toEqual({ cancelled: true });
    expect(dialog.showSaveDialog.mock.calls[1][1].defaultPath).toBe('/reports/report.txt');
    expect(folders.remember).not.toHaveBeenCalled(); // cancelled: nothing remembered
  });

  it('Import backup: opens at the backup folder (cancelled here: nothing imported, nothing remembered)', async () => {
    const folders = fakeFolders({ open: { backup: '/backups' } });
    const dialog = fakeDialog({ canceled: true, filePaths: [] });
    const h = liftMainHandler('import-data', { dialog, mainWindow: null, require: () => ({ applyImport: vi.fn() }), dialogFolders: () => folders });
    await expect(h({})).resolves.toEqual({ success: false, error: 'Cancelled' });
    expect(dialog.showOpenDialog.mock.calls[0][1].defaultPath).toBe('/backups');
    expect(folders.remember).not.toHaveBeenCalled();
  });

  it('every file dialog in main.js names a folder or asks dialogFolders (none falls back to Downloads unasked)', () => {
    const src = fs.readFileSync(path.resolve('electron/main.js'), 'utf8').replace(/\r\n/g, '\n');
    const calls = [...src.matchAll(/dialog\.show(?:Open|Save)Dialog\(mainWindow/g)].map((m) => m.index);
    expect(calls.length).toBeGreaterThanOrEqual(10);
    for (const at of calls) {
      const handlerStart = src.lastIndexOf("ipcMain.handle('", at);
      const body = src.slice(handlerStart, src.indexOf('\n});\n', at));
      const name = body.slice("ipcMain.handle('".length, body.indexOf("'", "ipcMain.handle('".length));
      expect(body, `${name} must use dialogFolders()`).toMatch(/dialogFolders\(\)/);
    }
  });
});
