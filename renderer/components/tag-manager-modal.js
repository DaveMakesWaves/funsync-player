// The tag manager (forum #486, ZeroScripts: "A tag manager: rename, merge and
// alias tags, and treat a creator's handles as one"; Dave 2026-12-04).
//
// Opened from Filters > Tags ("Manage tags…") and Settings > Appearance >
// Library. Lists every tag the library's videos show, with how many videos
// have it, and per tag: Rename…, Merge into…, Group… (not for names) and Hide
// everywhere. Below: what is renamed or merged (Take off) and what is hidden
// everywhere (Show again). Every change is a read-time rule in
// settings.library.tagSettings (tag-manager-edits.js), one write, one Undo.

import { openRowMenu, closeRowMenu } from '../js/row-menu.js';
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
    // Escape with a row's ⋮ menu open closes the menu, not the dialog (§2.5).
    onEscape: () => closeRowMenu({ focus: true }),
    onRender: (body, resolve) => {
      body.classList.add('tag-manager__body');
      const intro = document.createElement('p');
      intro.className = 'tag-manager__intro';
      intro.textContent = t('library.tagManagerIntro');

      // Three tabs, one list on screen at a time (the v0.12.0 design review:
      // three lists stacked in one dialog, each scrolling on its own, the
      // last one row tall). The canonical strip, DESIGN.md §2.12.
      const TABS = [
        { id: 'tags', label: t('library.filterTags') },
        { id: 'aliases', label: t('library.tagManagerAliasesHeading') },
        { id: 'hidden', label: t('library.tagManagerHiddenHeading') },
      ];
      let activeTab = 'tags';
      const strip = document.createElement('div');
      strip.className = 'dialog-tabs tag-manager__tabs';
      strip.setAttribute('role', 'tablist');
      const tabEls = {};
      const panels = {};
      for (const tab of TABS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'dialog-tab';
        b.id = `tag-manager-tab-${tab.id}`;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-controls', `tag-manager-panel-${tab.id}`);
        b.dataset.tab = tab.id;
        const name = document.createElement('span');
        name.textContent = tab.label;
        const count = document.createElement('span');
        count.className = 'dialog-tab__count';
        b.append(name, count);
        b.addEventListener('click', () => selectTab(tab.id));
        strip.appendChild(b);
        tabEls[tab.id] = b;
        const panel = document.createElement('div');
        panel.className = 'tag-manager__panel';
        panel.id = `tag-manager-panel-${tab.id}`;
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', b.id);
        panels[tab.id] = panel;
      }
      // Left / Right / Home / End move along the tabs and show that one.
      strip.addEventListener('keydown', (e) => {
        const ids = TABS.map((x) => x.id);
        const at = ids.indexOf(activeTab);
        let next = -1;
        if (e.key === 'ArrowRight') next = (at + 1) % ids.length;
        else if (e.key === 'ArrowLeft') next = (at - 1 + ids.length) % ids.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = ids.length - 1;
        if (next < 0) return;
        e.preventDefault();
        selectTab(ids[next], { focusTab: true });
      });
      const selectTab = (id, { focusTab = false } = {}) => {
        closeRowMenu({ focus: false });
        activeTab = id;
        for (const tab of TABS) {
          const on = tab.id === id;
          tabEls[tab.id].setAttribute('aria-selected', String(on));
          tabEls[tab.id].tabIndex = on ? 0 : -1;
          panels[tab.id].hidden = !on;
        }
        if (focusTab) tabEls[id].focus();
      };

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
      panels.tags.append(find, list, more);

      const aliasList = document.createElement('ul');
      aliasList.className = 'tag-manager__list tag-manager__list--aliases';
      panels.aliases.appendChild(aliasList);
      const hiddenList = document.createElement('ul');
      hiddenList.className = 'tag-manager__list tag-manager__list--hidden';
      panels.hidden.appendChild(hiddenList);

      // One scroll area: the panel on screen (the dialog's own body stays put).
      const scroller = document.createElement('div');
      scroller.className = 'tag-manager__scroll';
      scroller.append(panels.tags, panels.aliases, panels.hidden);

      const actions = document.createElement('div');
      actions.className = 'tag-manager__actions';
      const done = document.createElement('button');
      done.type = 'button';
      done.className = 'modal-btn modal-btn--secondary tag-manager__done';
      done.textContent = t('library.bulkTagsDone');
      done.addEventListener('click', () => resolve(true));
      actions.appendChild(done);

      body.append(intro, strip, scroller, actions);

      const button = (cls, text, onClick, aria) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `modal-btn modal-btn--secondary ${cls}`;
        b.textContent = text;
        if (aria) b.setAttribute('aria-label', aria);
        b.addEventListener('click', onClick);
        return b;
      };
      const emptyLine = (text) => {
        const li = document.createElement('li');
        li.className = 'tag-manager__empty';
        li.textContent = text;
        return li;
      };

      // After a menu action the list is drawn again and its ⋮ is gone: the
      // same tag's ⋮ (its new key after a Rename or Group), else the find box
      // (manual test 2026-12-04: the focus fell to <body>).
      const refocus = (key) => {
        if (!open) return;
        const rowNow = key ? [...list.children].find((li) => li.dataset?.tagKey === key) : null;
        (rowNow?.querySelector('.row-menu-btn') || find).focus();
      };
      // After Take off / Show again: the next row's button in that tab, else the tab.
      const refocusIn = (tabId, index) => {
        if (!open) return;
        const buttons = [...panels[tabId].querySelectorAll('.modal-btn')];
        (buttons[Math.min(index, buttons.length - 1)] || tabEls[tabId]).focus();
      };

      const rowActions = (row, origins) => {
        const items = [
          { text: t('library.tagManagerRename'), run: async () => {
            const text = await Modal.prompt(t('library.tagManagerRenameTitle', { tag: shown(row) }), '', shown(row));
            if (text == null) return;
            const plan = planRenameTag(settings.get(TAG_SETTINGS_KEY), row, text, read().rules);
            if (!plan.ok) return;
            write(plan, t('library.tagManagerRenamed', { from: shown(row), to: String(text).trim() }));
            const typed = String(text).replace(/\s+/g, ' ').trim();
            const inGroup = row.facet && row.facet !== 'content' && !typed.includes(':') ? `${row.facet}:${typed}` : typed;
            refocus(classifyTag(inGroup, read().rules)?.key);
          } },
          { text: t('library.tagManagerMerge'), run: async () => {
            const target = await pickTarget(row, tagManagerRows(read().counts));
            if (!target || typeof target !== 'object') return;
            const plan = planMergeTag(settings.get(TAG_SETTINGS_KEY), row, target, read().rules);
            write(plan, t('library.tagManagerRenamed', { from: shown(row), to: shown(target) }));
            refocus(target.key);
          } },
        ];
        // Not for names: they keep their own groups (performer, creator, studio).
        if (!NAME_FACETS.has(row.facet)) {
          items.push({ text: t('library.tagManagerGroup'), run: async () => {
            const id = await Modal.selectFromList(t('library.tagManagerGroupTitle', { tag: shown(row) }),
              MOVABLE_FACETS.map((f) => ({ id: f, label: facetText(f) })));
            if (!id) return;
            write(planMoveTag(settings.get(TAG_SETTINGS_KEY), row, id), t('library.tagManagerMoved', { tag: shown(row), group: facetText(id) }));
            refocus(`${id}:${parseTagKey(row.key)?.value}`);
          } });
        }
        const origin = origins.get(row.key);
        const onlyYours = !!origin && origin.sources.size > 0 && [...origin.sources].every((src) => src === 'user');
        if (onlyYours) {
          // Your own tag: take your copies off every video that has it (one Undo).
          items.push({ text: t('library.tagManagerRemoveAll'), danger: true, run: () => {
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
          } });
        } else {
          items.push({ text: t('library.tagManagerHide'), run: () => {
            write(planHideEverywhere(settings.get(TAG_SETTINGS_KEY), row.key), t('library.tagManagerHidden', { tag: shown(row) }));
            find.focus();
          } });
        }
        return items;
      };

      render = () => {
        if (!open) return;
        closeRowMenu({ focus: false });
        const result = read();
        const rows = tagManagerRows(result.counts);
        const origins = tagOrigins(result.index);
        const stored = readTagSettings(settings.get(TAG_SETTINGS_KEY));
        const q = foldForMatch(find.value.trim());
        const matching = q ? rows.filter((r) => foldForMatch(shown(r)).includes(q)) : rows;

        list.replaceChildren();
        if (!rows.length) list.appendChild(emptyLine(t('library.tagManagerNone')));
        else if (!matching.length) list.appendChild(emptyLine(t('library.filterTagsNoMatch', { query: find.value.trim() })));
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
          // One ⋮ per row, the library cards' and video options' menu (the
          // v0.12.0 design review: four pill buttons per row, about 22 px).
          const menuBtn = document.createElement('button');
          menuBtn.type = 'button';
          menuBtn.className = 'row-menu-btn tag-manager__menu-btn';
          menuBtn.textContent = '⋮';
          menuBtn.setAttribute('aria-haspopup', 'menu');
          menuBtn.setAttribute('aria-expanded', 'false');
          menuBtn.setAttribute('aria-label', t('library.tagManagerRowMenu', { tag: shown(row) }));
          menuBtn.addEventListener('click', () => openRowMenu({
            opener: menuBtn,
            host: li,
            items: rowActions(row, origins),
            label: t('library.tagManagerRowMenu', { tag: shown(row) }),
            key: `tag-manager:${row.key}`,
          }));
          li.append(name, facet, count, menuBtn);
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
        if (!aliases.length) aliasList.appendChild(emptyLine(t('library.tagManagerAliasesNone')));
        aliases.forEach(([from, to], i) => {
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
            refocusIn('aliases', i);
          }));
          aliasList.appendChild(li);
        });

        hiddenList.replaceChildren();
        const hidden = stored.hidden.filter((key) => typeof key === 'string');
        if (!hidden.length) hiddenList.appendChild(emptyLine(t('library.tagManagerHiddenNone')));
        hidden.forEach((key, i) => {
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
            refocusIn('hidden', i);
          }));
          hiddenList.appendChild(li);
        });

        // The counts on the tabs (§2.12, as the Settings rail's).
        tabEls.tags.querySelector('.dialog-tab__count').textContent = String(rows.length);
        tabEls.aliases.querySelector('.dialog-tab__count').textContent = String(aliases.length);
        tabEls.hidden.querySelector('.dialog-tab__count').textContent = String(hidden.length);
      };
      find.addEventListener('input', () => render());
      selectTab('tags');
      render();
    },
  });
  open = false;
  return changed;
}
