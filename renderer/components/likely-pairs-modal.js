// Find likely pairs (pallokala2, forum #508; Dave 2026-12-10): the unpaired
// videos and unpaired scripts that probably belong together
// (renderer/js/likely-pairs.js: the script's length against the video's, and
// the name), listed to confirm.
//
//   Pair checked  pairs them in FunSync (a hand-made pairing, as Associate
//                 makes), no file touched; one Undo for the lot.
//   Rename script to match (per pair, after a confirm)  renames the script to
//                 its video's name IN ITS OWN FOLDER (main refuses anything
//                 else and never overwrites), so the scan pairs them by name
//                 from now on; Undo renames it back.
//
// Settings > Data, next to Find duplicates.

import { Modal } from './modal.js';
import { t } from '../js/i18n.js';
import { showToast, showUndoToast } from '../js/toast.js';
import { findLikelyPairs, scriptLengthMs, matchingScriptName } from '../js/likely-pairs.js';

const MAX_SCRIPTS_READ = 600;
const READ_AT_ONCE = 4;

export class LikelyPairsModal {
  /**
   * @param {object} o
   * @param {() => Array<object>} o.getVideos  the library's videos
   * @param {() => Array<{path: string, name: string}>} o.getScripts  the unpaired scripts
   * @param {(path: string) => Promise<string|null>} o.readScript
   * @param {(pairs: Array<{videoPath: string, scriptPath: string}>) => any} o.applyPairs  returns an undo token
   * @param {(token: any) => void} o.undoPairs
   * @param {(scriptPath: string, newName: string) => Promise<{ok: boolean, path?: string, code?: string}>} o.renameScript
   * @param {() => void} [o.onChanged]  after a rename (the library rescans)
   */
  constructor({ getVideos, getScripts, readScript, applyPairs, undoPairs, renameScript, onChanged, getDurations } = {}) {
    this.getVideos = getVideos || (() => []);
    // The backend's probed lengths, {path: seconds}: for a video the library
    // has no length for yet (its card has not loaded a thumbnail).
    this.getDurations = getDurations || null;
    this.getScripts = getScripts || (() => []);
    this.readScript = readScript || (async () => null);
    this.applyPairs = applyPairs || (() => null);
    this.undoPairs = undoPairs || (() => {});
    this.renameScript = renameScript || (async () => ({ ok: false, code: 'unavailable' }));
    this.onChanged = onChanged || (() => {});
    this._pairs = [];
    this._checked = new Set();   // video paths ticked
    this._done = new Map();      // video path -> 'paired' | 'renamed'
  }

  show() {
    return Modal.open({
      title: t('likelyPairs.title'),
      panelClass: 'likely-pairs-panel',
      onRender: (body, close) => {
        this._body = body;
        this._close = close;
        body.classList.add('likely-pairs');
        this._status(t('likelyPairs.reading'));
        setTimeout(() => this._find(), 30);
      },
    });
  }

  _status(text) {
    this._body.replaceChildren();
    const p = document.createElement('div');
    p.className = 'likely-pairs__status';
    p.setAttribute('role', 'status');
    p.textContent = text;
    this._body.appendChild(p);
  }

  async _find() {
    let videos = (this.getVideos() || []).filter((v) => v && !v._stream && !v.hasFunscript && typeof v.path === 'string');
    if (this.getDurations && videos.some((v) => !(v.duration > 0))) {
      let known = null;
      try { known = await this.getDurations(); } catch { known = null; }
      if (known && typeof known === 'object') {
        videos = videos.map((v) => (v.duration > 0 || !(Number(known[v.path]) > 0) ? v : { ...v, duration: Number(known[v.path]) }));
      }
    }
    const scripts = (this.getScripts() || []).filter((s) => s && typeof s.path === 'string' && s.name).slice(0, MAX_SCRIPTS_READ);
    // Each script's length: its last point (read here, never kept).
    const withLength = scripts.map((s) => ({ path: s.path, name: s.name, lengthMs: null }));
    let next = 0;
    const worker = async () => {
      while (next < withLength.length) {
        const s = withLength[next++];
        try {
          const text = await this.readScript(s.path);
          if (text) s.lengthMs = scriptLengthMs(JSON.parse(text)?.actions);
        } catch { /* unreadable: matched by name only */ }
      }
    };
    await Promise.all(Array.from({ length: READ_AT_ONCE }, worker));
    this._pairs = findLikelyPairs(videos, withLength);
    this._checked = new Set(this._pairs.map((p) => p.video.path));
    this._render();
  }

  _render() {
    this._body.replaceChildren();
    if (this._pairs.length === 0) {
      this._status(t('likelyPairs.none'));
      this._body.appendChild(this._actions());
      return;
    }
    const intro = document.createElement('p');
    intro.className = 'likely-pairs__intro';
    intro.textContent = t('likelyPairs.intro', { count: this._pairs.length });
    this._body.appendChild(intro);

    const list = document.createElement('ul');
    list.className = 'likely-pairs__list';
    for (const p of this._pairs) list.appendChild(this._row(p));
    this._body.appendChild(list);
    this._body.appendChild(this._actions());
  }

  _row(p) {
    const li = document.createElement('li');
    li.className = 'likely-pairs__item';
    li.dataset.video = p.video.path;
    const done = this._done.get(p.video.path);

    const label = document.createElement('label');
    label.className = 'likely-pairs__pick';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'likely-pairs__check';
    box.checked = !done && this._checked.has(p.video.path);
    box.disabled = !!done;
    box.setAttribute('aria-label', t('likelyPairs.pairAria', { video: p.video.name, script: p.script.name }));
    box.addEventListener('change', () => {
      if (box.checked) this._checked.add(p.video.path); else this._checked.delete(p.video.path);
      this._syncPairButton();
    });
    label.appendChild(box);

    const names = document.createElement('span');
    names.className = 'likely-pairs__names';
    const v = document.createElement('span');
    v.className = 'likely-pairs__video';
    v.textContent = p.video.name;
    const s = document.createElement('span');
    s.className = 'likely-pairs__script';
    s.textContent = p.script.name;
    names.append(v, s);
    label.appendChild(names);
    li.appendChild(label);

    const why = document.createElement('span');
    why.className = 'likely-pairs__why';
    const reasons = [];
    if (p.lengthMatch) reasons.push(t('likelyPairs.sameLength'));
    if (p.nameScore >= 15) reasons.push(t('likelyPairs.similarName'));
    why.textContent = reasons.join(' · ');
    li.appendChild(why);

    const side = document.createElement('span');
    side.className = 'likely-pairs__side';
    if (done) {
      side.textContent = t(done === 'renamed' ? 'likelyPairs.renamed' : 'likelyPairs.paired');
    } else {
      const newName = matchingScriptName(p.video.name, p.script.name);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'modal-btn modal-btn--secondary likely-pairs__rename';
      btn.textContent = t('likelyPairs.rename');
      btn.disabled = !newName;
      btn.title = newName ? t('likelyPairs.renameTitleTip', { name: newName }) : '';
      btn.addEventListener('click', () => this._rename(p, newName));
      side.appendChild(btn);
    }
    li.appendChild(side);
    return li;
  }

  _actions() {
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'modal-btn modal-btn--secondary';
    close.textContent = t('likelyPairs.close');
    close.addEventListener('click', () => this._close(null));
    actions.appendChild(close);
    if (this._pairs.length) {
      const pair = document.createElement('button');
      pair.type = 'button';
      pair.className = 'modal-btn modal-btn--primary likely-pairs__pair';
      pair.addEventListener('click', () => this._pairChecked());
      actions.appendChild(pair);
      this._pairBtn = pair;
      this._syncPairButton();
    }
    return actions;
  }

  _syncPairButton() {
    if (!this._pairBtn) return;
    const n = this._pairs.filter((p) => this._checked.has(p.video.path) && !this._done.has(p.video.path)).length;
    this._pairBtn.textContent = t('likelyPairs.pairChecked', { count: n });
    this._pairBtn.disabled = n === 0;
  }

  _pairChecked() {
    const picked = this._pairs.filter((p) => this._checked.has(p.video.path) && !this._done.has(p.video.path));
    if (picked.length === 0) return;
    const token = this.applyPairs(picked.map((p) => ({ videoPath: p.video.path, scriptPath: p.script.path })));
    showUndoToast(t('likelyPairs.pairedToast', { count: picked.length }), () => this.undoPairs(token));
    this._close(picked.length);
  }

  async _rename(p, newName) {
    if (!newName) return;
    const ok = await Modal.confirm(t('likelyPairs.renameConfirmTitle'),
      t('likelyPairs.renameConfirmMessage', { from: p.script.name, to: newName }),
      { confirmText: t('likelyPairs.renameConfirmButton') });
    if (ok !== true) return;
    let res;
    try { res = await this.renameScript(p.script.path, newName); } catch { res = { ok: false, code: 'failed' }; }
    if (!res?.ok) {
      showToast(t(res?.code === 'exists' ? 'likelyPairs.renameExists' : 'likelyPairs.renameFailed', { name: newName }), 'error', 6000);
      return;
    }
    const oldScript = p.script;
    const oldName = oldScript.name;
    const newPath = res.path;
    // Paired now too: the rename is for the scan from now on.
    const token = this.applyPairs([{ videoPath: p.video.path, scriptPath: newPath }]);
    // The row shows the script by the name it has now (test run 2026-12-18
    // T4: it kept the old one).
    p.script = { ...oldScript, name: newName, path: newPath };
    this._done.set(p.video.path, 'renamed');
    this._checked.delete(p.video.path);
    this._render();
    this.onChanged();
    showUndoToast(t('likelyPairs.renamedToast', { name: newName }), async () => {
      this.undoPairs(token);
      const back = await this.renameScript(newPath, oldName).catch(() => ({ ok: false }));
      if (!back?.ok) showToast(t('likelyPairs.renameBackFailed', { name: oldName }), 'error', 8000);
      // Unpaired again: the open dialog offers the row again (T4: it stayed
      // "Renamed", unticked, until reopened), under the name the file has.
      if (back?.ok) p.script = { ...oldScript, path: back.path || oldScript.path };
      this._done.delete(p.video.path);
      this._checked.add(p.video.path);
      if (this._body?.isConnected) this._render();
      this.onChanged();
    });
  }
}
