/**
 * @vitest-environment jsdom
 *
 * Escape in the player's fullscreen (TedBaxter, forum #478, 2026-12-03: Esc
 * cleared the A-B loop AND left fullscreen). Chromium leaves fullscreen on
 * Esc before the page sees it unless Escape is locked (Keyboard Lock); with
 * it locked, Esc goes a layer at a time and leaves fullscreen only when
 * nothing took the press. The real KeyboardHandler takes the loop's press.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { installFullscreenEscape } from '../../renderer/js/fullscreen-escape.js';
import { KeyboardHandler } from '../../renderer/js/keyboard.js';

let fsEl = null;
Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl });

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('Esc in the player\'s fullscreen', () => {
  let keyboard, remove, player, connectionPanel, scriptEditor;

  // One KeyboardHandler for the file: each one adds a document listener for good.
  player = {
    video: { volume: 0.5, paused: true, currentTime: 0, duration: 300 },
    loop: false,
    hasAbLoop: () => player.loop,
    clearAbLoop: vi.fn(() => { player.loop = false; }),
  };
  connectionPanel = { hide: vi.fn(), _visible: false };
  scriptEditor = { hide: vi.fn(), isOpen: false };
  new KeyboardHandler({ videoPlayer: player, connectionPanel, scriptEditor });

  const enter = () => {
    fsEl = document.body;
    document.dispatchEvent(new Event('fullscreenchange'));
  };
  const esc = (target = document.body, opts = {}) => {
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...opts });
    target.dispatchEvent(e);
    return e;
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    fsEl = null;
    player.loop = false;
    connectionPanel._visible = false;
    scriptEditor.isOpen = false;
    keyboard = { lock: vi.fn(async () => {}), unlock: vi.fn() };
    document.exitFullscreen = vi.fn(async () => {
      fsEl = null;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    remove = installFullscreenEscape({ keyboard });
  });
  afterEach(() => remove());

  it('locks Escape while fullscreen, and lets it go after', async () => {
    enter();
    expect(keyboard.lock).toHaveBeenCalledWith(['Escape']);
    await document.exitFullscreen();
    expect(keyboard.unlock).toHaveBeenCalled();
  });

  it('an Esc that cleared the A-B loop keeps fullscreen; the next one leaves it', async () => {
    enter();
    player.loop = true;
    const first = esc();
    await tick();
    expect(player.clearAbLoop).toHaveBeenCalled();
    expect(first.defaultPrevented).toBe(true);
    expect(document.exitFullscreen).not.toHaveBeenCalled();
    expect(fsEl).not.toBe(null);

    const second = esc();
    await tick();
    expect(second.defaultPrevented).toBe(false);
    expect(document.exitFullscreen).toHaveBeenCalledTimes(1);
    expect(fsEl).toBe(null);
  });

  it('an Esc nothing took leaves fullscreen, as before', async () => {
    enter();
    esc();
    await tick();
    expect(document.exitFullscreen).toHaveBeenCalledTimes(1);
  });

  it('an Esc a menu took keeps fullscreen, wherever its listener sits', async () => {
    enter();
    // Registered after this module's own listener: the decision waits for the whole press.
    const late = (e) => { if (e.key === 'Escape') e.preventDefault(); };
    window.addEventListener('keydown', late);
    try {
      esc();
      await tick();
      expect(document.exitFullscreen).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', late);
    }
  });

  it('an Esc stopped on its way (a submenu, a dialog) keeps fullscreen', async () => {
    enter();
    const menu = document.createElement('div');
    document.body.appendChild(menu);
    menu.addEventListener('keydown', (e) => e.stopPropagation());
    esc(menu);
    await tick();
    expect(document.exitFullscreen).not.toHaveBeenCalled();
  });

  it('an Esc that closed the Devices panel or the editor keeps fullscreen', async () => {
    enter();
    connectionPanel._visible = true;
    esc();
    await tick();
    expect(connectionPanel.hide).toHaveBeenCalled();
    expect(document.exitFullscreen).not.toHaveBeenCalled();
    scriptEditor.isOpen = true;
    esc();
    await tick();
    expect(document.exitFullscreen).not.toHaveBeenCalled();
  });

  it('a held Esc\'s repeats are left to the browser\'s own hold', async () => {
    enter();
    esc(document.body, { repeat: true });
    await tick();
    expect(document.exitFullscreen).not.toHaveBeenCalled();
  });

  it('outside fullscreen it does nothing, and Esc is not taken when there is nothing to clear', async () => {
    const e = esc();
    await tick();
    expect(document.exitFullscreen).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it('is wired once per window, by the player', () => {
    expect(installFullscreenEscape({ keyboard })).toBe(remove);
    const src = fs.readFileSync('renderer/js/video-player.js', 'utf8');
    expect(src).toMatch(/import \{ installFullscreenEscape \} from '\.\/fullscreen-escape\.js';/);
    expect(src).toMatch(/\n\s+installFullscreenEscape\(\);/);
  });
});
