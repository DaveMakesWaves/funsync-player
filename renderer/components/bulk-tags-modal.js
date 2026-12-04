// Bulk tag editing (forum #486, ZeroScripts: "Select several videos
// (Shift-click range select) and add or remove tags on all of them ... Right
// now tags are edited one video at a time"; Dave 2026-12-04).
//
// Opened from the library's Select mode ("Tags…" in the selection bar) for
// the selected videos. One dialog:
//   - Add a tag to all of them: a box with the library's tags as suggestions.
//   - Tags these videos have: each tag with "on X of N", "Add to all" (when
//     not all have it) and "Remove" (from every selected video that has it).
// Every change is ONE write per map (video-tag-edits.js planBulk*) with one
// Undo in its toast; a removed tag another source still gives is hidden on
// those videos, as the × in the video options dialog does. Nothing here
// touches a file or another video.

import { Modal } from './modal.js';
import { t } from '../js/i18n.js';
import { showUndoToast } from '../js/toast.js';
import {
  USER_TAGS_KEY, HIDDEN_TAGS_KEY, MAX_TAG_TEXT,
  planBulkAddTag, planBulkRemoveTag, planBulkUndo, applyWrites,
} from '../js/video-tag-edits.js';

/**
 * The tags the selected videos have, from the library's index: one row per
 * key with the paths that have it, most common first, then by label.
 * @param {Map<string, Array>} index path -> effective tags
 * @param {string[]} paths
 * @returns {{key: string, facet: string, label: string, tag: object, paths: string[]}[]}
 */
export function bulkTagRows(index, paths) {
  const rows = new Map();
  for (const path of paths) {
    const tags = index instanceof Map ? index.get(path) : null;
    for (const tag of Array.isArray(tags) ? tags : []) {
      if (!tag || typeof tag.key !== 'string') continue;
      let row = rows.get(tag.key);
      if (!row) {
        row = { key: tag.key, facet: tag.facet, label: String(tag.label ?? ''), tag, paths: [] };
        rows.set(tag.key, row);
      }
      if (!row.paths.includes(path)) row.paths.push(path);
    }
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return [...rows.values()].sort((a, b) => (b.paths.length - a.paths.length) || collator.compare(a.label, b.label));
}

/** What to type to add a row's tag as your own: its label, in its facet unless content. */
export function typedFormOf(row) {
  return row.facet && row.facet !== 'content' ? `${row.facet}:${row.label}` : row.label;
}

/**
 * @param {object} o
 * @param {string[]} o.paths the selected videos
 * @param {{get: Function, set: Function}} o.settings DataService
 * @param {() => {index: Map, rules: object, suggestions?: Array}} o.indexResult the library's tag index, read fresh
 * @param {(path: string) => {sources: object, scriptPath?: string}} o.ctxFor each video's other sources (the hide on remove)
 * @param {(tag: object) => string} [o.labelOf] a tag as shown (the library's)
 * @param {(facet: string) => string} [o.facetName]
 * @returns {Promise<boolean>} whether anything was written
 */
export async function openBulkTagsModal({ paths, settings, indexResult, ctxFor, labelOf, facetName } = {}) {
  const selected = [...new Set((Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p))];
  if (!selected.length || !settings?.get || !settings?.set || typeof indexResult !== 'function') return false;
  const shown = (tag) => (typeof labelOf === 'function' ? labelOf(tag) : String(tag?.label ?? ''));
  const facetText = (facet) => (typeof facetName === 'function' ? facetName(facet) : String(facet || ''));
  let changed = false;
  let render = () => {};
  let open = true;

  const state = () => ({ userTags: settings.get(USER_TAGS_KEY), hiddenTags: settings.get(HIDDEN_TAGS_KEY) });
  const read = () => {
    try { return indexResult() || {}; } catch { return {}; }
  };

  // One plan, written, its toast with an Undo; the dialog redraws.
  const commit = (plan, message) => {
    applyWrites(settings, plan);
    changed = true;
    showUndoToast(message, () => {
      const back = planBulkUndo(state(), plan.undo);
      if (back.ok && back.changed) applyWrites(settings, back);
      if (open) render();
    });
    render();
  };

  const reasonText = (plan) => {
    if (plan.reason === 'empty') return t('videoOptions.tags.live.reason.empty');
    if (plan.reason === 'too-long') return t('videoOptions.tags.live.reason.tooLong', { max: MAX_TAG_TEXT });
    return t('library.bulkTagsBadStore');
  };

  await Modal.open({
    title: t('library.bulkTagsTitle', { count: selected.length }),
    panelClass: 'bulk-tags',
    initialFocus: (body) => body.querySelector('.bulk-tags__input'),
    onRender: (body, resolve) => {
      body.classList.add('bulk-tags__body');

      const addLabel = document.createElement('label');
      addLabel.className = 'bulk-tags__label';
      addLabel.htmlFor = 'bulk-tags-input';
      addLabel.textContent = t('library.bulkTagsAddLabel');

      const addRow = document.createElement('div');
      addRow.className = 'bulk-tags__add-row';
      const input = document.createElement('input');
      input.type = 'text';
      input.id = 'bulk-tags-input';
      input.className = 'bulk-tags__input';
      input.placeholder = t('library.bulkTagsAddPlaceholder');
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('list', 'bulk-tags-suggest');
      input.maxLength = MAX_TAG_TEXT + 50; // the planner says "too long", never a silent cut
      input.spellcheck = false;
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'modal-btn modal-btn--primary bulk-tags__add';
      addBtn.textContent = t('library.bulkTagsAdd');
      addRow.append(input, addBtn);

      const suggest = document.createElement('datalist');
      suggest.id = 'bulk-tags-suggest';

      const note = document.createElement('p');
      note.className = 'bulk-tags__note';
      note.setAttribute('role', 'status');
      note.hidden = true;

      const heading = document.createElement('h3');
      heading.className = 'bulk-tags__heading';
      heading.id = 'bulk-tags-have';
      heading.textContent = t('library.bulkTagsHaveHeading');

      const list = document.createElement('ul');
      list.className = 'bulk-tags__list';
      list.setAttribute('aria-labelledby', heading.id);

      const actions = document.createElement('div');
      actions.className = 'bulk-tags__actions';
      const done = document.createElement('button');
      done.type = 'button';
      done.className = 'modal-btn modal-btn--secondary bulk-tags__done';
      done.textContent = t('library.bulkTagsDone');
      done.addEventListener('click', () => resolve(true));
      actions.appendChild(done);

      body.append(addLabel, addRow, suggest, note, heading, list, actions);

      const say = (text) => {
        note.textContent = text || '';
        note.hidden = !text;
      };

      const add = () => {
        const text = input.value.trim();
        const plan = planBulkAddTag(state(), selected, text, { rules: read().rules });
        if (!plan.ok) { say(reasonText(plan)); return; }
        if (!plan.changed) { say(t('library.bulkTagsAlready', { tag: text })); return; }
        input.value = '';
        say('');
        commit(plan, t('library.bulkTagsAdded', { tag: text, count: plan.count }));
        input.focus();
      };
      addBtn.addEventListener('click', add);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); add(); }
      });

      render = () => {
        if (!open) return;
        const result = read();
        const rows = bulkTagRows(result.index, selected);
        // Suggestions: every tag the library knows, by label.
        suggest.replaceChildren();
        const seen = new Set();
        for (const s of Array.isArray(result.suggestions) ? result.suggestions : []) {
          const label = String(s?.label ?? '');
          if (!label || seen.has(label)) continue;
          seen.add(label);
          const opt = document.createElement('option');
          opt.value = label;
          suggest.appendChild(opt);
        }
        list.replaceChildren();
        if (!rows.length) {
          const empty = document.createElement('li');
          empty.className = 'bulk-tags__empty';
          empty.textContent = t('library.bulkTagsNone');
          list.appendChild(empty);
          return;
        }
        for (const row of rows) {
          const li = document.createElement('li');
          li.className = 'bulk-tags__row';
          li.dataset.tagKey = row.key;
          const name = document.createElement('span');
          name.className = 'bulk-tags__name';
          name.textContent = shown(row.tag);
          const facet = document.createElement('span');
          facet.className = 'bulk-tags__facet';
          facet.textContent = facetText(row.facet);
          const count = document.createElement('span');
          count.className = 'bulk-tags__count';
          count.textContent = t('library.bulkTagsOnCount', { count: row.paths.length, total: selected.length });
          li.append(name, facet, count);
          if (row.paths.length < selected.length) {
            const all = document.createElement('button');
            all.type = 'button';
            all.className = 'modal-btn modal-btn--secondary bulk-tags__add-all';
            all.textContent = t('library.bulkTagsAddToAll');
            all.setAttribute('aria-label', t('library.bulkTagsAddToAllAria', { tag: shown(row.tag), total: selected.length }));
            all.addEventListener('click', () => {
              const rest = selected.filter((p) => !row.paths.includes(p));
              const plan = planBulkAddTag(state(), rest, typedFormOf(row), { rules: read().rules });
              if (!plan.ok) { say(reasonText(plan)); return; }
              if (!plan.changed) { say(t('library.bulkTagsAlready', { tag: shown(row.tag) })); return; }
              say('');
              commit(plan, t('library.bulkTagsAdded', { tag: shown(row.tag), count: plan.count }));
            });
            li.appendChild(all);
          } else {
            // An empty cell: every row's Remove stays in one column.
            li.appendChild(document.createElement('span'));
          }
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'modal-btn modal-btn--secondary bulk-tags__remove';
          remove.textContent = t('library.bulkTagsRemove');
          remove.setAttribute('aria-label', t('library.bulkTagsRemoveAria', { tag: shown(row.tag), count: row.paths.length }));
          remove.addEventListener('click', () => {
            const plan = planBulkRemoveTag(state(), row.paths, row.key, { ctxFor, rules: read().rules });
            if (!plan.ok) { say(reasonText(plan)); return; }
            if (!plan.changed) return;
            say('');
            commit(plan, t('library.bulkTagsRemoved', { tag: shown(row.tag), count: plan.count }));
            // The row is gone: the focus goes to the box, never the page.
            input.focus();
          });
          li.appendChild(remove);
          list.appendChild(li);
        }
      };
      render();
    },
  });
  open = false;
  return changed;
}
