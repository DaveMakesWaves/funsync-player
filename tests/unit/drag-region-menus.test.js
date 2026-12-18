/**
 * @vitest-environment node
 * No DOM required: reads the stylesheets and markup as text. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Menus that hang below a window drag bar must not be title bar (2026-12-08).
//
// With Windows Controls Overlay the nav bar and the player's top bar ARE the
// window's title bar (-webkit-app-region: drag). Since Chromium 152 (Electron
// 45) children inherit that region, so a menu opened from the bar, which hangs
// BELOW it, became title bar between its options: a press there dragged the
// window and a double-click maximized it. Found in the Electron 41 -> 45 update
// with Windows' own hit test (WM_NCHITTEST: ut-drive.cjs dragcheck). The
// options themselves stayed clickable (buttons are no-drag), which is why it
// is easy to miss.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

/** Every rule as { selector, body }, comments removed. */
function rules(css) {
  const out = [];
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) out.push({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] });
  return out;
}
const regionRules = (css, value) => rules(css).filter((r) => new RegExp(`-webkit-app-region:\\s*${value}\\b`).test(r.body));
const noDragCovers = (css, bar, menu) => regionRules(css, 'no-drag').some((r) => r.selector.includes(bar) && r.selector.includes(menu));

describe('menus under a drag bar are not title bar', () => {
  const navCss = read('renderer/styles/nav-bar.css');
  const playerCss = read('renderer/styles/player.css');

  it('the two bars are drag regions (what makes this matter)', () => {
    expect(regionRules(navCss, 'drag').some((r) => /\.nav-bar$/.test(r.selector))).toBe(true);
    expect(regionRules(playerCss, 'drag').some((r) => /\.player__top-bar$/.test(r.selector))).toBe(true);
  });

  it('the Library dropdown sits inside the nav bar and opts out as a whole', () => {
    const navJs = read('renderer/components/nav-bar.js');
    expect(navJs).toMatch(/_libraryDropdown\.className = 'nav-bar__library-dropdown'/);
    expect(noDragCovers(navCss, '.nav-bar', '.nav-bar__library-dropdown')).toBe(true);
  });

  it('the stream quality menu sits inside the player top bar and opts out as a whole', () => {
    const html = read('renderer/index.html');
    const top = html.indexOf('class="player__top-bar"');
    const menu = html.indexOf('id="stream-quality-menu"');
    expect(top).toBeGreaterThan(-1);
    expect(menu).toBeGreaterThan(top);
    expect(noDragCovers(playerCss, '.player__top-bar', '.player__quality-menu')).toBe(true);
  });

  it('any role="menu" inside either bar opts out too (the next menu added there)', () => {
    expect(noDragCovers(navCss, '.nav-bar', '[role="menu"]')).toBe(true);
    expect(noDragCovers(playerCss, '.player__top-bar', '[role="menu"]')).toBe(true);
  });

  it('the opt-out does not turn the bars themselves into page (they must still drag)', () => {
    for (const [css, bar] of [[navCss, '.nav-bar'], [playerCss, '.player__top-bar']]) {
      const bad = regionRules(css, 'no-drag').filter((r) => r.selector.split(',').some((s) => s.trim().endsWith(bar)));
      expect(bad).toEqual([]);
    }
  });
});
