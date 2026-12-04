/**
 * @vitest-environment jsdom
 *
 * The phone follows the desktop's Interface style (2026-12-03, Dave: "make
 * the web remote reflect the theme set on desktop", the desktop on Holiday
 * and the phone on its own Modern), and its header is the FunSync logo, not
 * the word ("replace the funsync wording on the webremote with the logo").
 */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import { styleAttributes, snowFlakes, mountSnow, applyRemoteStyle } from '../../backend/web-remote/holiday.js';
import * as desktop from '../../renderer/js/holiday.js';

describe('the desktop\'s style on the phone\'s <html>', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    const root = document.documentElement;
    root.setAttribute('data-style', 'modern');
    delete root.dataset.season;
    delete root.dataset.snow;
    root.dataset.theme = 'dark';
    document.head.innerHTML = '<meta name="theme-color" content="#1a1a2e">';
  });

  it('the same attributes as the desktop sets for Classic, Modern and Holiday', () => {
    for (const s of ['classic', 'modern', 'holiday']) {
      expect(styleAttributes(s)).toEqual(desktop.styleAttributes(s));
    }
  });

  it('Holiday: modern + the season, the snow layer once, the page colour for the phone\'s bar', () => {
    applyRemoteStyle('holiday', true);
    const root = document.documentElement;
    expect(root.dataset.style).toBe('modern');
    expect(root.dataset.season).toBe('holiday');
    expect(root.dataset.snow).toBe('on');
    expect(document.querySelectorAll('.holiday-snow')).toHaveLength(1);
    expect(document.querySelector('meta[name="theme-color"]').content).toBe('#0e1915');
    applyRemoteStyle('holiday', false);
    expect(root.dataset.snow).toBe('off');
    expect(document.querySelectorAll('.holiday-snow')).toHaveLength(1);
  });

  it('Holiday in Light takes the light page colour', () => {
    document.documentElement.dataset.theme = 'light';
    applyRemoteStyle('holiday', true);
    expect(document.querySelector('meta[name="theme-color"]').content).toBe('#f7f3ec');
  });

  it('Classic and Modern clear the season; a desktop that sends no style leaves the page as it is', () => {
    applyRemoteStyle('holiday', true);
    applyRemoteStyle('classic');
    expect(document.documentElement.dataset.style).toBe('classic');
    expect(document.documentElement.dataset.season).toBeUndefined();
    applyRemoteStyle('modern');
    expect(document.documentElement.dataset.style).toBe('modern');
    applyRemoteStyle(undefined);
    applyRemoteStyle('neon');
    expect(document.documentElement.dataset.style).toBe('modern');
  });

  it('the snow is the desktop\'s, flake for flake', () => {
    expect(snowFlakes()).toEqual(desktop.snowFlakes());
    const layer = mountSnow(document);
    expect(layer.getAttribute('aria-hidden')).toBe('true');
    expect(layer.children).toHaveLength(desktop.SNOW_FLAKES);
  });
});

describe('the phone page carries it', () => {
  // Read as LF: CI's Windows runner checks the files out with CRLF.
  const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  const html = read('backend/web-remote/index.html');
  const css = read('backend/web-remote/holiday.css');
  const i18n = read('backend/web-remote/i18n.js');

  it('holiday.css is linked after polish.css, and only touches Holiday', () => {
    expect(html.indexOf('href="./holiday.css"')).toBeGreaterThan(html.indexOf('href="./polish.css"'));
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g).map((s) => s.trim())
      .filter((s) => !/^(from|to|@)/.test(s));
    for (const sel of selectors) {
      for (const one of sel.split(',').map((x) => x.trim())) {
        expect(one, one).toMatch(/^(:root\[data-season="holiday"\]|\.holiday-snow)/);
      }
    }
  });

  it('the hat and the snowman it draws are shipped with the remote', () => {
    for (const f of ['santa-hat.svg', 'snowman.svg']) {
      expect(fs.existsSync(`backend/web-remote/icons/holiday/${f}`)).toBe(true);
      expect(css).toContain(`icons/holiday/${f}`);
    }
  });

  it('the style is applied with the theme, before the first paint', () => {
    expect(i18n).toMatch(/applyRemoteTheme\(body && body\.theme\);\s*\n(\s*\/\/.*\n)*\s*applyRemoteStyle\(body && body\.style, body && body\.snow\);/);
  });

  it('the header starts as the logo, named FunSync for a screen reader', () => {
    expect(html).toMatch(/<h1 class="header__title header__title--logo" id="title"><span class="header__logo" role="img" aria-label="FunSync"><\/span><\/h1>/);
    expect(html).not.toMatch(/brand-accent">Fun</);
  });
});
