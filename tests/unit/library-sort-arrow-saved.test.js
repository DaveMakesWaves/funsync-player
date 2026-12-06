/**
 * @vitest-environment jsdom
 *
 * Eroto, forum #477 (2026-12-03): "would it be possible for the user to
 * change the library sorter's defaults? I usually want to view recently
 * added scripts when I first open the player", and Avg Speed Slow-Fast took
 * picking Fast-Slow, reopening the menu and clicking it again: "I'd like it
 * if I could just open the menu and tap the down arrow ... Ideally with a box
 * or something around the arrow".
 *
 * The library keeps its sort across starts (the phone remote already kept
 * its own), and each row has both directions as buttons, so any order is
 * one click.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../renderer/js/toast.js', () => ({ showToast: vi.fn() }));
const { Library, SETTING_SORT } = await import('../../renderer/components/library.js');

function makeSettings(initial = {}) {
  const store = { ...initial };
  return { store, get: (k) => store[k], set: vi.fn((k, v) => { store[k] = v; }) };
}

function mountPicker(sortKey = 'name:asc', { tab = 'all', settings = makeSettings() } = {}) {
  const container = document.createElement('div');
  container.innerHTML = `
    <button class="library__picker-btn" id="library-sort-btn" aria-expanded="false">
      <span class="library__picker-icon"></span>
      <span class="library__picker-label">Sort</span>
    </button>
    <div class="library__picker-pop" id="library-sort-pop" hidden></div>`;
  document.body.appendChild(container);
  const lib = Object.create(Library.prototype);
  lib._container = container;
  lib._sortKey = sortKey;
  lib._settings = settings;
  lib._activeTab = tab;
  lib._applied = 0;
  lib._closePicker = () => { lib._closed = (lib._closed || 0) + 1; };
  lib._togglePicker = () => {};
  lib._wirePickerDismissal = () => {};
  lib._renderFilterChips = () => {};
  lib._updateFiltersBadge = () => {};
  lib._applyFilters = () => { lib._applied++; };
  lib._buildSortPicker();
  return { lib, container, settings };
}

const rowFor = (c, field) => c.querySelector(`.library__picker-item[data-value="${field}"]`);
const dirBtn = (c, field, dir) => rowFor(c, field).querySelector(`.library__sort-dir[data-dir="${dir}"]`);
const labelOf = (c, field) => rowFor(c, field).querySelector('.library__picker-item-label').textContent;
const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

// Both directions are buttons on every row, the row's current order pressed
// (the v0.12.0 design review: one arrow meaning "the other way" read either
// way round).
describe('the arrows: any order in one click', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('on another row an arrow picks that field in that order and closes the menu', () => {
    const { lib, container } = mountPicker('name:asc');
    expect(labelOf(container, 'avgSpeed')).toBe('Avg Speed Fast-Slow');
    click(dirBtn(container, 'avgSpeed', 'asc'));
    expect(lib._sortKey).toBe('avgSpeed:asc');
    expect(labelOf(container, 'avgSpeed')).toBe('Avg Speed Slow-Fast');
    expect(rowFor(container, 'avgSpeed').querySelector('input').checked).toBe(true);
    expect(container.querySelector('#library-sort-btn .library__picker-label').textContent).toBe('Avg Speed Slow-Fast');
    expect(lib._closed).toBe(1);
    expect(lib._applied).toBe(1);
  });

  it('on the chosen row they set its order and the menu stays open; its own order does nothing', () => {
    const { lib, container } = mountPicker('name:asc');
    click(dirBtn(container, 'name', 'asc'));             // already A-Z
    expect(lib._sortKey).toBe('name:asc');
    expect(lib._applied).toBe(0);
    click(dirBtn(container, 'name', 'desc'));
    expect(lib._sortKey).toBe('name:desc');
    expect(lib._closed).toBeUndefined();
    click(dirBtn(container, 'name', 'asc'));
    expect(lib._sortKey).toBe('name:asc');
  });

  it('two buttons per row, each named by its own order, the current one pressed', () => {
    const { container } = mountPicker('name:asc');
    const up = dirBtn(container, 'avgSpeed', 'asc');
    const down = dirBtn(container, 'avgSpeed', 'desc');
    for (const b of [up, down]) {
      expect(b.tagName).toBe('BUTTON');
      expect(b.type).toBe('button');
    }
    expect([up.textContent, down.textContent]).toEqual(['↑', '↓']);
    expect(up.getAttribute('aria-label')).toBe('Avg Speed Slow-Fast');
    expect(down.getAttribute('aria-label')).toBe('Avg Speed Fast-Slow');
    expect([up.getAttribute('aria-pressed'), down.getAttribute('aria-pressed')]).toEqual(['false', 'true']);
    click(up);
    expect([up.getAttribute('aria-pressed'), down.getAttribute('aria-pressed')]).toEqual(['true', 'false']);
    expect(rowFor(container, 'avgSpeed').querySelectorAll('.library__sort-dir')).toHaveLength(2);
    expect(container.querySelector('.library__sort-arrow')).toBeNull();   // the old single arrow is gone
  });

  it('a row the filter turns off (speed on Unmatched) has both arrows off too', () => {
    const { lib, container } = mountPicker('name:asc');
    lib._switchTab('unmatched');
    expect(dirBtn(container, 'avgSpeed', 'asc').disabled).toBe(true);
    expect(dirBtn(container, 'avgSpeed', 'desc').disabled).toBe(true);
    click(dirBtn(container, 'avgSpeed', 'asc'));
    expect(lib._sortKey).toBe('name:asc');
    lib._switchTab('matched');
    expect(dirBtn(container, 'avgSpeed', 'asc').disabled).toBe(false);
  });
});

describe('the sort is kept for the next start', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('every way of choosing a sort saves it, with each field\'s direction', () => {
    const { container, settings } = mountPicker('name:asc');
    const dateRadio = rowFor(container, 'dateAdded').querySelector('input');
    dateRadio.checked = true;
    dateRadio.dispatchEvent(new Event('change'));
    expect(settings.store[SETTING_SORT].key).toBe('dateAdded:desc');

    click(dateRadio);                                    // the chosen row again: flipped
    expect(settings.store[SETTING_SORT].key).toBe('dateAdded:asc');

    click(dirBtn(container, 'maxSpeed', 'asc'));         // another row's arrow
    expect(settings.store[SETTING_SORT]).toMatchObject({ key: 'maxSpeed:asc', dirs: { dateAdded: 'asc', maxSpeed: 'asc' } });
  });

  it('a new library opens on the saved sort, directions and all', () => {
    const settings = makeSettings({ [SETTING_SORT]: { key: 'dateAdded:desc', dirs: { name: 'desc', avgSpeed: 'asc' } } });
    const lib = new Library({ settings });
    expect(lib._sortKey).toBe('dateAdded:desc');
    expect(lib._effectiveSort()).toEqual(['dateAdded', 'desc']);
    expect(lib._sortDirs).toMatchObject({ name: 'desc', avgSpeed: 'asc', dateAdded: 'desc', duration: 'asc' });
  });

  it('nothing saved: Name A-Z, as before', () => {
    const lib = new Library({ settings: makeSettings() });
    expect(lib._sortKey).toBe('name:asc');
  });

  it('a saved sort this build does not know, or a broken one, is Name A-Z', () => {
    for (const saved of [{ key: 'rating:desc' }, { key: 'name:sideways' }, { key: 'dateAdded' }, 'dateAdded:desc', null, 42]) {
      expect(Library._readSavedSort(saved)).toEqual({ key: 'name:asc', dirs: null });
    }
    // Junk directions are left out; the rest are kept.
    const { dirs } = Library._readSavedSort({ key: 'duration:desc', dirs: { name: 'desc', bogus: 'asc', avgSpeed: 'up' } });
    expect(dirs).toMatchObject({ name: 'desc', avgSpeed: 'desc', duration: 'desc' });
    expect(dirs.bogus).toBeUndefined();
  });

  it('a saved Stash sort is kept, and is Name A-Z while Stash is off', () => {
    expect(Library._readSavedSort({ key: 'stashRating:asc' }).key).toBe('stashRating:asc');
    const lib = new Library({ settings: makeSettings({ [SETTING_SORT]: { key: 'stashRating:asc' } }) });
    lib._stashOn = () => false;
    expect(lib._effectiveSort()[0]).toBe('name');
  });
});
