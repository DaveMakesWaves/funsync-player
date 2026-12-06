// Room for a popup under or over what opens it: the space between an element
// and the edges of what shows it (the nearest box that scrolls, else the
// window). One copy for the row menu (row-menu.js) and the tag box's
// suggestions (tag-input.js), which both open downward and flip up when the
// room is above (DESIGN.md §2.13: no second copy of a pattern). The tag
// manager's last rows and the Filters' tag boxes, 2026-12-04.

/** The nearest ancestor that scrolls vertically, or null (the window). */
export function scrollBoxOf(el) {
  for (let n = el?.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if (oy === 'auto' || oy === 'scroll') return n;
  }
  return null;
}

/**
 * Pixels free above and below an element inside what shows it, or null when
 * it is not laid out (no size: hidden, or a test's DOM).
 * @returns {{above: number, below: number}|null}
 */
export function roomAround(el) {
  if (!el?.getBoundingClientRect) return null;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  const box = scrollBoxOf(el);
  const view = box ? box.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
  return { above: r.top - view.top, below: view.bottom - r.bottom };
}
