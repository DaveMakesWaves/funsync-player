// The tag manager (forum #486, ZeroScripts: "A tag manager: rename, merge and
// alias tags, and treat a creator's handles as one"; Dave 2026-12-04).
//
// Opened from Filters > Tags ("Manage tags…") and Settings > Appearance >
// Library. Lists every tag the library's videos show, with how many videos
// have it, and per tag: Rename…, Merge into…, Group… (not for names) and Hide
// everywhere. Below: what is renamed or merged (Take off) and what is hidden
// everywhere (Show again). Every change is a read-time rule in
// settings.library.tagSettings (tag-manager-edits.js), one write, one Undo.

import { Modal } from './modal.js';
import { t } from '../js/i18n.js';
import { showUndoToast } from '../js/toast.js';
import { parseTagKey, deslug, foldForMatch, classifyTag } from '../js/video-tags.js';
import {
  USER_TAGS_KEY, HIDDEN_TAGS_KEY, planBulkRemoveTag, planBulkUndo, applyWrites,
} from '../js/video-tag-edits.js';
import {
  TAG_SETTINGS_KEY, readTagSettings, planRenameTag, planMergeTag, planRemoveAlias, planHideEverywhere,
  planShowEverywhere, planMoveTag, undoTagSettings, MOVABLE_FACETS,
} from '../js/tag-manager-edits.js';

const SHOWN_ROWS = 200;
const PICK_ROWS = 100;
const NAME_FACETS = new Set(['performer', 'creator', 'studio']);

/** The library's tags as rows (index counts), most videos first, then by label. */
export function tagManagerRows(counts) {
  const rows = counts instanceof Map ? [...counts.values()] : (Array.isArray(counts) ? counts : []);
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return rows
    .filter((r) => r && typeof r.key === 'string')
    .sort((a, b) => ((b.count || 0) - (a.count || 0)) || collator.compare(String(a.label ?? ''), String(b.label ?? '')));
}

/**
 * Per key, the sources that give it and the videos that have it, from the
 * index. A tag only YOU gave gets "Remove from all" instead of "Hide
 * everywhere": a hide never hides your own tag (effectiveTags), so it looked
 * like a no-op (manual pass, 2026-12-04).
 */
export function tagOrigins(index) {
  const out = new Map();
  if (!(index instanceof Map)) return out;
  for (const [path, tags] of index) {
    for (const tag of Array.isArray(tags) ? tags : []) {
      if (!tag || typeof tag.key !== 'string') continue;
      let o = out.get(tag.key);
      if (!o) { o = { sources: new Set(), paths: [] }; out.set(tag.key, o); }
      for (const src of Array.isArray(tag.sources) ? tag.sources : []) o.sources.add(src);
      o.paths.push(path);
    }
  }
  return out;
}

/** A key or alias `from` as words: its value, de-slugged. */
export function keyText(key) {
  const parsed = parseTagKey(key);
  return parsed ? deslug(parsed.value) : String(key ?? '');
}

/**
 * @param {object} o
 * @param {{get: Function, set: Function}} o.settings DataService
 * @param {() => {counts: Map, rules?: object}} o.indexResult the library's tag index, read fresh
 * @param {(facet: string) => string} [o.facetName]
 * @param {(tag: object) => string} [o.labelOf]
 * @returns {Promise<boolean>} whether anything was written
 */
export async function openTagManager({ settings, indexResult, facetName, labelOf } = {}) {
  if (!settings?.get || !settings?.set || typeof indexResult !== 'function') return false;
  const facetText = (f) => (typeof facetName === 'function' ? facetName(f) : String(f || ''));
  const shown = (tag) => (typeof labelOf === 'function' ? labelOf(tag) : String(tag?.label ?? ''));
  const read = () => { try { return indexResult() || {}; } catch { return {}; } };
  let changed = false;
  let open = true;
  let render = () => {};

  const write = (plan, message) => {
    if (!plan?.ok || !plan.changed) return false;
    settings.set(TAG_SETTINGS_KEY, plan.value);
    changed = true;
    showUndoToast(message, () => {
      const back = undoTagSettings(settings.get(TAG_SETTINGS_KEY), plan.undo);
      if (back.ok && back.changed) settings.set(TAG_SETTINGS_KEY, back.value);
      if (open) render();
    });
    render();
    return true;
  };

  // A tag to merge into: a find box over every other tag (stacked dialog).
  const pickTarget = (tag, rows) => Modal.open({
    title: t('library.tagManagerMergeTitle', { tag: shown(tag) }),
    panelClass: 'tag-manager tag-manager--pick',
    initialFocus: (body) => body.querySelector('.tag-manager__find'),
    onRender: (body, resolve) => {
      const find = document.createElement('input');
      find.type = 'search';
      find.className = 'tag-manager__find';
      find.placeholder = t('library.tagManagerPickFind');
      find.setAttribute('aria-label', t('library.tagManagerPickFind'));
      find.setAttribute('autocomplete', 'off');
      const list = document.createElement('ul');
      list.className = 'tag-manager__list';
      const draw = () => {
        const q = foldForMatch(find.value.trim());
        list.replaceChildren();
        const options = rows.filter((r) => r.key !== tag.key && (!q || foldForMatch(shown(r)).includes(q)));
        for (const r of options.slice(0, PICK_ROWS)) {
          const li = document.createElement('li');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'tag-manager__pick';
          btn.dataset.tagKey = r.key;
          btn.textContent = `${shown(r)} · ${facetText(r.facet)}`;
          btn.addEventListener('click', () => resolve(r));
          li.appendChild(btn);
          list.appendChild(li);
        }
      };
      find.addEventListener('input', draw);
      body.append(find, list);
      draw();
    },
  });

  await Modal.open({
    title: t('library.tagManagerTitle'),
    panelClass: 'tag-manager',
    initialFocus: (body) => body.querySelector('.tag-manager__find'),
    onRender: (body, resolve) => {
      body.classList.add('tag-manager__body');
      const intro = document.createElement('p');
      intro.className = 'tag-manager__intro';
      intro.textContent = t('library.tagManagerIntro');

      const find = document.createElement('input');
      find.type = 'search';
      find.className = 'tag-manager__find';
      find.placeholder = t('library.filterTagsFind');
      find.setAttribute('aria-label', t('library.filterTagsFind'));
      find.setAttribute('autocomplete', 'off');
      find.spellcheck = false;

      const list = document.createElement('ul');
      list.className = 'tag-manager__list';
      const more = document.createElement('p');
      more.className = 'tag-manager__note';
      more.setAttribute('role', 'status');

      const aliasHead = document.createElement('h3');
      aliasHead.className = 'tag-manager__heading';
      aliasHead.textContent = t('library.tagManagerAliasesHeading');
      const aliasList = document.createElement('ul');
      aliasList.className = 'tag-manager__list tag-manager__list--aliases';

      const hiddenHead = document.createElement('h3');
      hiddenHead.className = 'tag-manager__heading';
      hiddenHead.textContent = t('library.tagManagerHiddenHeading');
      const hiddenList = document.createElement('ul');
      hiddenList.className = 'tag-manager__list tag-manager__list--hidden';

      const actions = document.createElement('div');
      actions.className = 'tag-manager__actions';
      const done = document.createElement('button');
      done.type = 'button';
      done.className = 'modal-btn modal-btn--secondary tag-manager__done';
      done.textContent = t('library.bulkTagsDone');
      done.addEventListener('click', () => resolve(true));
      actions.appendChild(done);

      body.append(intro, find, list, more, aliasHead, aliasList, hiddenHead, hiddenList, actions);

      const button = (cls, text, onClick, aria) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `modal-btn modal-btn--secondary ${cls}`;
        b.textContent = text;
        if (aria) b.setAttribute('aria-label', aria);
        b.addEventListener('click', onClick);
        return b;
      };

      // After a Rename / Merge / Group the list is drawn again and the button
      // the inner dialog gives the focus back to is gone: the focus fell to
      // <body> (manual test 2026-12-04). The same button on the tag's row now
      // (its new key), else the find box.
      const refocus = (key, cls) => {
        if (!open) return;
        const rowNow = key ? [...list.children].find((li) => li.dataset?.tagKey === key) : null;
        (rowNow?.querySelector(`.${cls}`) || find).focus();
      };

      render = () => {
        if (!open) return;
        const result = read();
        const rows = tagManagerRows(result.counts);
        const origins = tagOrigins(result.index);
        const stored = readTagSettings(settings.get(TAG_SETTINGS_KEY));
        const q = foldForMatch(find.value.trim());
        const matching = q ? rows.filter((r) => foldForMatch(shown(r)).includes(q)) : rows;

        list.replaceChildren();
        if (!rows.length) {
          const li = document.createElement('li');
          li.className = 'tag-manager__empty';
          li.textContent = t('library.tagManagerNone');
          list.appendChild(li);
        } else if (!matching.length) {
          const li = document.createElement('li');
          li.className = 'tag-manager__empty';
          li.textContent = t('library.filterTagsNoMatch', { query: find.value.trim() });
          list.appendChild(li);
        }
        for (const row of matching.slice(0, SHOWN_ROWS)) {
          const li = document.createElement('li');
          li.className = 'tag-manager__row';
          li.dataset.tagKey = row.key;
          const name = document.createElement('span');
          name.className = 'tag-manager__name';
          name.textContent = shown(row);
          // The whole name on hover, where the row cuts it short.
          name.title = shown(row);
          const facet = document.createElement('span');
          facet.className = 'tag-manager__facet';
          facet.textContent = facetText(row.facet);
          const count = document.createElement('span');
          count.className = 'tag-manager__count';
          count.textContent = t('library.tagManagerCount', { count: row.count || 0 });
          li.append(name, facet, count);
          li.appendChild(button('tag-manager__rename', t('library.tagManagerRename'), async () => {
            const text = await Modal.prompt(t('library.tagManagerRenameTitle', { tag: shown(row) }), '', shown(row));
            if (text == null) return;
            const plan = planRenameTag(settings.get(TAG_SETTINGS_KEY), row, text, read().rules);
            if (!plan.ok) return;
            write(plan, t('library.tagManagerRenamed', { from: shown(row), to: String(text).trim() }));
            const typed = String(text).replace(/\s+/g, ' ').trim();
            const inGroup = row.facet && row.facet !== 'content' && !typed.includes(':') ? `${row.facet}:${typed}` : typed;
            refocus(classifyTag(inGroup, read().rules)?.key, 'tag-manager__rename');
          }));
          li.appendChild(button('tag-manager__merge', t('library.tagManagerMerge'), async () => {
            const target = await pickTarget(row, tagManagerRows(read().counts));
            if (!target || typeof target !== 'object') return;
            const plan = planMergeTag(settings.get(TAG_SETTINGS_KEY), row, target, read().rules);
            write(plan, t('library.tagManagerRenamed', { from: shown(row), to: shown(target) }));
            refocus(target.key, 'tag-manager__merge');
          }));
          if (!NAME_FACETS.has(row.facet)) {
            li.appendChild(button('tag-manager__group', t('library.tagManagerGroup'), async () => {
              const id = await Modal.selectFromList(t('library.tagManagerGroupTitle', { tag: shown(row) }),
                MOVABLE_FACETS.map((f) => ({ id: f, label: facetText(f) })));
              if (!id) return;
              write(planMoveTag(settings.get(TAG_SETTINGS_KEY), row, id), t('library.tagManagerMoved', { tag: shown(row), group: facetText(id) }));
              refocus(`${id}:${parseTagKey(row.key)?.value}`, 'tag-manager__group');
            }));
          } else {
            li.appendChild(document.createElement('span'));
          }
          const origin = origins.get(row.key);
          const onlyYours = !!origin && origin.sources.size > 0 && [...origin.sources].every((src) => src === 'user');
          if (onlyYours) {
            // Your own tag: take your copies off every video that has it (one Undo).
            li.appendChild(button('tag-manager__remove-all', t('library.tagManagerRemoveAll'), () => {
              const state = () => ({ userTags: settings.get(USER_TAGS_KEY), hiddenTags: settings.get(HIDDEN_TAGS_KEY) });
              const plan = planBulkRemoveTag(state(), origin.paths, row.key, { rules: read().rules });
              if (!plan.ok || !plan.changed) return;
              applyWrites(settings, plan);
              changed = true;
              showUndoToast(t('library.bulkTagsRemoved', { tag: shown(row), count: plan.count }), () => {
                const back = planBulkUndo(state(), plan.undo);
                if (back.ok && back.changed) applyWrites(settings, back);
                if (open) render();
              });
              render();
              find.focus();
            }));
          } else {
            li.appendChild(button('tag-manager__hide', t('library.tagManagerHide'), () => {
              write(planHideEverywhere(settings.get(TAG_SETTINGS_KEY), row.key), t('library.tagManagerHidden', { tag: shown(row) }));
              find.focus();
            }));
          }
          list.appendChild(li);
        }
        const rest = matching.length - Math.min(matching.length, SHOWN_ROWS);
        more.textContent = rest > 0 ? t('library.tagManagerMore', { count: rest }) : '';
        more.hidden = rest <= 0;

        aliasList.replaceChildren();
        // Only what the engine reads (compileTagRules: text or a number, not
        // blank); a damaged entry (null, an object) has no effect and showed
        // as "reads as null" (manual test 2026-12-04). It stays stored.
        const aliases = Object.entries(stored.aliases)
          .filter(([, to]) => (typeof to === 'string' && to.trim()) || (typeof to === 'number' && Number.isFinite(to)));
        aliasHead.hidden = aliasList.hidden = aliases.length === 0;
        for (const [from, to] of aliases) {
          const li = document.createElement('li');
          li.className = 'tag-manager__alias';
          li.dataset.aliasFrom = from;
          const text = document.createElement('span');
          text.className = 'tag-manager__name';
          // The target as the rows name it now ("pov" reads as "POV"), not
          // its key's words (manual test 2026-12-04: "pov" read as "pov").
          const toKey = classifyTag(String(to), result.rules)?.key;
          const toRow = toKey ? rows.find((r) => r.key === toKey) : null;
          // No video has it now: the text as stored (after a group), not lowered.
          const toText = String(to);
          const colon = toText.indexOf(':');
          const asTyped = colon > 0 && parseTagKey(toText)?.facet ? toText.slice(colon + 1).trim() : toText.trim();
          text.textContent = t('library.tagManagerAliasRow', { from: keyText(from), to: toRow ? shown(toRow) : asTyped });
          li.append(text, button('tag-manager__alias-off', t('library.tagManagerAliasOff'), () => {
            write(planRemoveAlias(settings.get(TAG_SETTINGS_KEY), from), t('library.tagManagerAliasRemoved', { from: keyText(from) }));
            find.focus();
          }));
          aliasList.appendChild(li);
        }

        hiddenList.replaceChildren();
        hiddenHead.hidden = hiddenList.hidden = stored.hidden.length === 0;
        for (const key of stored.hidden) {
          if (typeof key !== 'string') continue;
          const li = document.createElement('li');
          li.className = 'tag-manager__hidden';
          li.dataset.tagKey = key;
          const text = document.createElement('span');
          text.className = 'tag-manager__name';
          const parsed = parseTagKey(key);
          text.textContent = parsed?.facet && parsed.facet !== 'content'
            ? `${keyText(key)} · ${facetText(parsed.facet)}` : keyText(key);
          li.append(text, button('tag-manager__show', t('library.tagManagerShowAgain'), () => {
            write(planShowEverywhere(settings.get(TAG_SETTINGS_KEY), key), t('library.tagManagerShown', { tag: keyText(key) }));
            find.focus();
          }));
          hiddenList.appendChild(li);
        }
      };
      find.addEventListener('input', () => render());
      render();
    },
  });
  open = false;
  return changed;
}
