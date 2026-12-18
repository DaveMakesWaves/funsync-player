'use strict';

// Where each file dialog opens: the folder last used in that kind of dialog.
//
// Electron 43 changed what a dialog with no `defaultPath` does: it opens in
// the user's Downloads folder, every time, and Windows no longer brings back
// the folder used last (Electron's breaking changes for 43.0). FunSync moved
// to Electron 45 on 2026-12-08; checked there the same day, Select Folder
// (Add Source Folder) and Save As with only a file name both opened in
// Downloads. Before, Windows remembered the folder, so "Add Source Folder"
// opened where the last source was. This puts that back, per kind of dialog.
//
// Kept in its own small file in the app's data folder (`dialog-folders.json`),
// NOT in config.json: no setting, no migration, nothing in backups or
// exports, and a damaged or missing file only means a dialog opens in
// Downloads. Read-only towards the folders themselves: it asks whether a
// remembered folder still exists (its nearest parent that does, otherwise)
// and never creates one. Paths are never logged (Hide file names in logs).

const fs = require('fs');
const path = require('path');
const { nearestExistingFolder, isPlainAbsolutePath } = require('./dialog-default-path');

const FILE_NAME = 'dialog-folders.json';

// The kinds of dialog, each with its own remembered folder.
//   media       Open file (O)
//   source      Add Source Folder / choose a library folder
//   script      pick a funscript (Associate, variants)
//   script-save save a funscript, choose where an EroScripts download goes
//   subtitle    load a subtitle file
//   image       choose a custom thumbnail image
//   backup      export and import a FunSync backup
//   report      save a problem report
const KINDS = Object.freeze(['media', 'source', 'script', 'script-save', 'subtitle', 'image', 'backup', 'report']);

/**
 * @param {object} opts
 * @param {string} opts.dir the app's data folder (userData, after the portable override)
 * @param {object} [opts.fsApi] fs (tests hand in their own)
 * @param {object} [opts.pathApi] path (tests may hand in path.win32)
 * @param {(p: string) => Promise<string|null>} [opts.nearest] nearest existing folder FOR A FILE PATH
 * @param {{warn?: Function}} [opts.log]
 */
function createDialogFolders({ dir, fsApi = fs, pathApi = path, nearest, log = null } = {}) {
  const file = pathApi.join(dir, FILE_NAME);
  const nearestFolder = nearest || ((p) => nearestExistingFolder(p, { pathApi }));
  let folders = null;

  function load() {
    if (folders) return folders;
    folders = {};
    let parsed = null;
    try {
      parsed = JSON.parse(fsApi.readFileSync(file, 'utf8'));
    } catch {
      return folders; // missing or damaged: every dialog opens as Electron chooses
    }
    const stored = parsed && typeof parsed === 'object' ? parsed.folders : null;
    if (stored && typeof stored === 'object') {
      for (const kind of KINDS) {
        if (isPlainAbsolutePath(stored[kind], pathApi)) folders[kind] = stored[kind];
      }
    }
    return folders;
  }

  function save() {
    const tmp = `${file}.tmp`;
    try {
      fsApi.writeFileSync(tmp, JSON.stringify({ version: 1, folders }, null, 2), 'utf8');
      fsApi.renameSync(tmp, file);
    } catch (err) {
      log?.warn?.(`[DialogFolders] could not save the dialog folders: ${err?.code || err?.message || err}`);
      try { fsApi.unlinkSync(tmp); } catch { /* not there */ }
    }
  }

  /** The remembered folder of this kind if it (or a parent of it) is still there, else undefined. */
  async function folderFor(kind) {
    if (!KINDS.includes(kind)) return undefined;
    const remembered = load()[kind];
    if (!remembered) return undefined;
    // nearestExistingFolder walks from a FILE path's folder, so ask about a
    // name inside the remembered folder: the folder itself comes first.
    const found = await nearestFolder(pathApi.join(remembered, '_'));
    return found || undefined;
  }

  /** `defaultPath` for an open dialog of this kind: a folder, or undefined (Electron's default). */
  async function openPath(kind) {
    return folderFor(kind);
  }

  /**
   * `defaultPath` for a save dialog of this kind: the suggested file name in
   * the remembered folder, or the name alone when there is none. A suggested
   * path that already says where (absolute) is left as it is.
   */
  async function savePath(kind, name) {
    const fileName = typeof name === 'string' ? name : '';
    if (!fileName || pathApi.isAbsolute(fileName) || pathApi.basename(fileName) !== fileName) return fileName;
    const folder = await folderFor(kind);
    return folder ? pathApi.join(folder, fileName) : fileName;
  }

  /**
   * Remember where a dialog of this kind was used. `picked` is what the dialog
   * answered: a file (its folder is kept) or a folder (its PARENT is kept, so
   * the next pick starts beside it: a second library source is usually next
   * to the first; a drive root stays the root). Never throws.
   */
  function remember(kind, picked) {
    if (!KINDS.includes(kind) || !isPlainAbsolutePath(picked, pathApi)) return;
    const where = pathApi.dirname(picked);
    if (!isPlainAbsolutePath(where, pathApi)) return;
    const current = load();
    if (current[kind] === where) return;
    current[kind] = where;
    save();
  }

  return { openPath, savePath, remember, file };
}

module.exports = { createDialogFolders, KINDS, FILE_NAME };
