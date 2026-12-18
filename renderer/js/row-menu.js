// A small menu opened from a button inside a dialog: the ⋮ on a tag manager
// row, a tag chip in the video options dialog. ONE implementation for both
// (DESIGN.md §2.13: no second copy of the same pattern); it is the video
// options chip menu (2026-11-18) lifted out as it was, for the tag manager's
// rows (the v0.12.0 design review replaced their four pill buttons with it).
//
// The WAI-ARIA menu button pattern:
//   - the menu is a `role="menu"` list in the opener's host (positioned
//     under it, inside the dialog, so the dialog's inert and focus rules
//     hold); its items are `role="menuitem"` buttons, out of the Tab order;
//   - opening it focuses the first item; Down / Up (wrapping), Home and End
//     move; Tab closes it and goes on; a press outside it closes it; the
//     focus leaving it closes it;
//   - Escape: the dialog's onEscape asks `closeRowMenu({ focus: true })`,
//     which says whether a menu was open (true = the press was used, so the
//     dialog stays open: modal.js's onEscape contract, §2.5);
//   - choosing an item closes the menu and puts the focus back on its
//     opener FIRST, then runs the item, so a dialog the item stacks gives the
//     focus back to the opener, never to the page.
//
// One menu at a time: opening one closes the other. Opening the menu that is
// already open (its opener pressed again) closes it.

import { roomAround, scrollBoxOf } from './scroll-room.js';

let current = null; // { el, opener, key, off }

/**
 * @param {object} o
 * @param {HTMLElement} o.opener   the button that opens it (gets aria-expanded)
 * @param {HTMLElement} o.host     where the menu goes (positioned; usually the row)
 * @param {Array<{text: string, run: Function, danger?: boolean}>} o.items
 * @param {string} [o.label]       the menu's accessible name
 * @param {string} [o.key]         what it is for: the same key again toggles it shut
 * @param {{menu?: string, item?: string}} [o.classes] extra classes (a surface's own look)
 * @returns {boolean} true when a menu is now open
 */
export function openRowMenu({ opener, host, items, label = '', key = null, classes = {} } = {}) {
  const toggle = current && current.opener === opener && (key == null || current.key === key);
  closeRowMenu({ focus: false });
  if (toggle) {
    opener?.focus?.();
    return false;
  }
  if (!opener || !host || !Array.isArray(items) || !items.length) return false;

  const menu = document.createElement('ul');
  menu.className = ['row-menu', classes.menu].filter(Boolean).join(' ');
  menu.setAttribute('role', 'menu');
  if (label) menu.setAttribute('aria-label', label);
  const buttons = [];
  for (const it of items) {
    if (!it || typeof it.run !== 'function') continue;
    const li = document.createElement('li');
    li.setAttribute('role', 'none');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = ['row-menu__item', classes.item, it.danger ? 'row-menu__item--danger' : ''].filter(Boolean).join(' ');
    b.setAttribute('role', 'menuitem');
    b.tabIndex = -1;
    b.textContent = it.text;
    b.addEventListener('click', () => {
      closeRowMenu({ focus: true });
      it.run();
    });
    li.appendChild(b);
    menu.appendChild(li);
    buttons.push(b);
  }
  if (!buttons.length) return false;

  menu.addEventListener('keydown', (e) => {
    const at = buttons.indexOf(document.activeElement);
    let next = -1;
    if (e.key === 'ArrowDown') next = (at + 1) % buttons.length;
    else if (e.key === 'ArrowUp') next = (at - 1 + buttons.length) % buttons.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = buttons.length - 1;
    else if (e.key === 'Tab') {
      closeRowMenu({ focus: false });
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      buttons[next].focus();
    }
  });
  menu.addEventListener('focusout', (e) => {
    if (current?.el === menu && !menu.contains(e.relatedTarget) && e.relatedTarget !== opener) {
      closeRowMenu({ focus: false });
    }
  });
  const onDown = (e) => {
    if (current?.el === menu && !menu.contains(e.target) && !opener.contains(e.target)) closeRowMenu({ focus: false });
  };
  document.addEventListener('mousedown', onDown, true);

  opener.setAttribute('aria-expanded', 'true');
  host.appendChild(menu);
  const unplace = placeMenu(menu, host);
  current = {
    el: menu, opener, key,
    off: () => { document.removeEventListener('mousedown', onDown, true); unplace(); },
  };
  buttons[0].focus();
  return true;
}

/**
 * Open upward when the menu would run past the bottom of what shows it (the
 * nearest scrolling box, else the window) and there is room above: a menu
 * opening down from the last rows made the list scroll under it and left a
 * gap (the tag manager, 2026-12-04).
 */
function placeMenu(menu, host) {
  const none = () => {};
  const room = roomAround(host);
  if (!room) return none;
  const need = menu.getBoundingClientRect().height + 4;
  if (room.below >= need) return none;
  if (room.above >= need) {
    menu.classList.add('row-menu--up');
    return none;
  }
  // Room on neither side inside the scrolling box (a middle row of a short
  // list: the test run of 2026-12-18, T6, "Group…" and "Remove from all"
  // cut off under the list's edge): the menu leaves the box and is placed
  // against the window, down if it fits there, else up. It is fixed, so a
  // scroll of the box would leave it behind: a scroll closes it.
  const box = scrollBoxOf(host);
  if (!box) return none;
  const r = host.getBoundingClientRect();
  const winH = window.innerHeight;
  const down = winH - r.bottom >= need || r.top < need;
  menu.classList.add('row-menu--fixed');
  menu.style.position = 'fixed';
  menu.style.right = `${Math.max(0, window.innerWidth - r.right)}px`;
  menu.style.left = 'auto';
  if (down) {
    menu.style.top = `${r.bottom + 4}px`;
    menu.style.bottom = 'auto';
  } else {
    menu.classList.add('row-menu--up');
    menu.style.top = 'auto';
    menu.style.bottom = `${winH - r.top + 4}px`;
  }
  const onScroll = () => closeRowMenu({ focus: false });
  box.addEventListener('scroll', onScroll, { passive: true });
  return () => box.removeEventListener('scroll', onScroll);
}

/**
 * Close the open menu, if any.
 * @param {{focus?: boolean}} [o] focus: back on its opener
 * @returns {boolean} whether a menu was open
 */
export function closeRowMenu({ focus = false } = {}) {
  const m = current;
  if (!m) return false;
  current = null;
  m.off();
  m.el.remove();
  m.opener.setAttribute('aria-expanded', 'false');
  if (focus && m.opener.isConnected) m.opener.focus();
  return true;
}

/** The open menu's key, or null (no menu, or one opened without a key). */
export function openRowMenuKey() {
  return current ? current.key : null;
}

/** Whether a menu is open. */
export function rowMenuOpen() {
  return !!current;
}
