// WhatsNewModal: what changed, once after an update and from Settings > Help
// (notes/features/SCOPE-whats-new.md).
//
// Closing it changes no setting. Only its checkbox saves anything, at once
// and both ways. Open closes the dialog FIRST and is handed back to the
// caller, so dialogs never stack.

import { Modal } from './modal.js';
import { t } from '../js/i18n.js';

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Show the news. Resolves once closed, with what to open next.
 *
 * @param {Object} args
 * @param {{version: string, changed: object[], releases: {version: string, highlights: object[]}[], notes: {all: boolean, url: string}}} args.news
 *   from whats-new.js
 * @param {boolean} args.showAfterUpdates `player.showWhatsNew` as saved
 * @param {(on: boolean) => void} args.onShowAfterUpdates
 * @param {(url: string) => void} args.onOpenNotes
 * @param {(elsewhereId: string) => boolean} [args.canOpen] can the app go there?
 * @returns {Promise<{open: string}|null>} `open`: the SETTINGS_ELSEWHERE id
 */
export function openWhatsNewModal({
  news, showAfterUpdates, onShowAfterUpdates, onOpenNotes, canOpen = () => false,
}) {
  let list = null;
  return Modal.open({
    title: t('whatsNew.title', { version: news.version }),
    panelClass: 'modal-panel--whats-new',
    // The list, not a button: the arrows scroll it, and a Space or Enter
    // meant for the app behind neither closes the dialog nor ticks the box.
    initialFocus: () => list,
    onRender: (body, close) => {
      list = make('div', 'whats-new__list');
      list.tabIndex = 0;
      list.setAttribute('role', 'region');
      list.setAttribute('aria-label', t('whatsNew.title', { version: news.version }));

      const addSection = (heading, items, { withOpen = false } = {}) => {
        const section = make('section', 'whats-new__section');
        section.appendChild(make('h3', 'whats-new__heading', heading));
        const ul = make('ul', 'whats-new__items');
        for (const item of items) {
          const li = make('li', 'whats-new__item');
          li.dataset.item = item.id;
          const words = make('div', 'whats-new__words');
          const title = t(`whatsNew.items.${item.id}.title`);
          words.append(
            make('div', 'whats-new__item-title', title),
            make('div', 'whats-new__item-text', t(`whatsNew.items.${item.id}.text`)),
          );
          li.appendChild(words);
          if (withOpen && item.elsewhere && canOpen(item.elsewhere)) {
            const open = make('button', 'modal-btn modal-btn--secondary whats-new__open', t('whatsNew.open'));
            open.type = 'button';
            open.setAttribute('aria-label', `${t('whatsNew.open')}: ${title}`);
            open.addEventListener('click', () => close({ open: item.elsewhere }));
            li.appendChild(open);
          }
          ul.appendChild(li);
        }
        section.appendChild(ul);
        list.appendChild(section);
      };

      if (news.changed.length) addSection(t('whatsNew.changedHeading'), news.changed, { withOpen: true });
      for (const release of news.releases) {
        // One release is named by the title; several name themselves.
        addSection(
          news.releases.length > 1 || release.version !== news.version
            ? t('whatsNew.newInHeading', { version: release.version })
            : t('whatsNew.newHeading'),
          release.highlights,
        );
      }
      body.appendChild(list);

      const notes = make('button', 'whats-new__notes', t(news.notes.all ? 'whatsNew.allNotes' : 'whatsNew.fullNotes'));
      notes.type = 'button';
      notes.addEventListener('click', () => onOpenNotes(news.notes.url));
      body.appendChild(notes);

      const foot = make('div', 'whats-new__foot');
      const choice = make('div', 'whats-new__choice');
      const label = make('label', 'whats-new__check');
      const box = make('input', 'settings-panel__input settings-panel__input--checkbox');
      box.type = 'checkbox';
      box.checked = !showAfterUpdates;
      box.setAttribute('aria-describedby', 'whats-new-hint');
      box.addEventListener('change', () => onShowAfterUpdates(!box.checked));
      label.append(box, make('span', '', t('whatsNew.dontShow')));
      const hint = make('div', 'whats-new__hint', t('whatsNew.dontShowHint'));
      hint.id = 'whats-new-hint';
      choice.append(label, hint);

      const done = make('button', 'modal-btn modal-btn--primary', t('common.done'));
      done.type = 'button';
      done.addEventListener('click', () => close(null));
      foot.append(choice, done);
      body.appendChild(foot);
    },
  });
}
