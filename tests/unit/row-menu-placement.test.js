/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL row menu (renderer/js/row-menu.js) is built in a
 * document and placed from the boxes' measured edges.
 */
// Test run 2026-12-18 T6: the tag manager's ⋮ menu on a MIDDLE row of a short
// list opened downward inside the list's scroll area and was cut off ("Group…"
// and "Remove from all" under the list's edge): there was room on neither
// side inside the list, so it stayed down. Now it leaves the list and is
// placed against the window; a scroll of the list closes it. The first rows
// (room below) and the last rows (room above) are placed as before.
import { describe, it, expect, afterEach } from 'vitest';
import { openRowMenu, closeRowMenu, rowMenuOpen } from '../../renderer/js/row-menu.js';

const rect = (top, bottom, left = 100, right = 700) => ({ top, bottom, left, right, width: right - left, height: bottom - top, x: left, y: top });

/**
 * A scroll area from `boxTop` to `boxBottom`, one row from `rowTop` to
 * `rowTop + 36`, a menu 154 px tall; the window 900 x 1000.
 */
function setup({ boxTop = 400, boxBottom = 558, rowTop = 478 } = {}) {
  document.body.innerHTML = '';
  Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  const box = document.createElement('div');
  box.style.overflowY = 'auto';
  const row = document.createElement('li');
  const opener = document.createElement('button');
  row.appendChild(opener);
  box.appendChild(row);
  document.body.appendChild(box);
  box.getBoundingClientRect = () => rect(boxTop, boxBottom);
  row.getBoundingClientRect = () => rect(rowTop, rowTop + 36);
  const real = HTMLElement.prototype.getBoundingClientRect;
  HTMLUListElement.prototype.getBoundingClientRect = function () {
    return this.classList.contains('row-menu') ? rect(0, 154) : real.call(this);
  };
  const items = ['Rename…', 'Hide', 'Group…', 'Remove from all'].map((text) => ({ text, run: () => {} }));
  openRowMenu({ opener, host: row, items, key: 'k' });
  return { box, row, menu: row.querySelector('.row-menu') };
}

afterEach(() => {
  closeRowMenu();
  delete HTMLUListElement.prototype.getBoundingClientRect;
});

describe('where a row\'s ⋮ menu opens', () => {
  it('a middle row of a short list: out of the list, under the row against the window, not cut off', () => {
    const { menu } = setup();
    expect(menu.classList.contains('row-menu--fixed')).toBe(true);
    expect(menu.style.position).toBe('fixed');
    expect(menu.style.top).toBe(`${478 + 36 + 4}px`);
    expect(menu.style.right).toBe(`${1000 - 700}px`);
    expect(menu.classList.contains('row-menu--up')).toBe(false);
  });

  it('no room under the row in the window either: up, against the window', () => {
    const { menu } = setup({ boxTop: 700, boxBottom: 860, rowTop: 780 });
    expect(menu.style.position).toBe('fixed');
    expect(menu.classList.contains('row-menu--up')).toBe(true);
    expect(menu.style.bottom).toBe(`${900 - 780 + 4}px`);
  });

  it('a scroll of the list closes the fixed menu (it would be left behind)', () => {
    const { box } = setup();
    expect(rowMenuOpen()).toBe(true);
    box.dispatchEvent(new Event('scroll'));
    expect(rowMenuOpen()).toBe(false);
  });

  it('room under the row inside the list: down as before, not fixed', () => {
    const { menu } = setup({ boxTop: 100, boxBottom: 600, rowTop: 110 });
    expect(menu.style.position).toBe('');
    expect(menu.classList.contains('row-menu--up')).toBe(false);
  });

  it('the last row (room above inside the list): up as before, not fixed', () => {
    const { menu, box } = setup({ boxTop: 100, boxBottom: 600, rowTop: 560 });
    expect(menu.style.position).toBe('');
    expect(menu.classList.contains('row-menu--up')).toBe(true);
    box.dispatchEvent(new Event('scroll'));
    expect(rowMenuOpen()).toBe(true);                   // only the fixed one closes on scroll
  });
});
