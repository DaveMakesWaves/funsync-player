/**
 * @vitest-environment jsdom
 * jsdom on purpose: this imports the REAL player pop-out renderer
 * (renderer/player-popout.js), which builds its VideoPlayer and controls on
 * the DOM of player-popout.html at import time.
 */
// Shift+Space (Stop all) in the player pop-out, whatever has the focus
// (2026-11-30; DESIGN.md §2.15). An open menu keeps Space for itself
// (targetOwnsKey), and it kept Shift+Space too: nothing stopped.
// The editor pop-out's half is in stop-all-key-editor-popout.test.js (each
// pop-out needs its own page, so its own file).
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import * as PLAYERWIN from '../../renderer/js/player-popout-protocol.js';

const html = fs.readFileSync('renderer/player-popout.html', 'utf8');
const bodyInner = html.slice(html.indexOf('>', html.indexOf('<body')) + 1, html.lastIndexOf('</body>'))
  .replace(/<script[\s\S]*?<\/script>/g, '');

const up = [];
let onEvent = null;
const stops = () => up.filter((m) => m.type === PLAYERWIN.STOP_ALL).length;

const stop = (target, extra = {}) => {
  const e = new KeyboardEvent('keydown', {
    key: ' ', code: 'Space', shiftKey: true, bubbles: true, cancelable: true, ...extra,
  });
  target.dispatchEvent(e);
  return e;
};
const add = (markup) => {
  const box = document.createElement('div');
  box.innerHTML = markup;
  document.body.appendChild(box);
  return box;
};

beforeAll(async () => {
  document.body.innerHTML = bodyInner;
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  window.funsync = {
    playerPopoutRelay: (direction, payload) => { if (direction === 'to-parent') up.push(payload); },
    onPlayerPopoutEvent: (cb) => { onEvent = cb; },
  };
  await import('../../renderer/player-popout.js');
  onEvent({ type: 'opened' });
  await vi.waitFor(() => expect(up.some((m) => m.type === PLAYERWIN.READY)).toBe(true), { timeout: 3000 });
}, 20000);

beforeEach(() => {
  up.length = 0;
  HTMLMediaElement.prototype.pause.mockClear();
});

describe('Shift+Space in the player pop-out', () => {
  it('stops with nothing focused: its video pauses and main is told', () => {
    expect(stop(document.body).defaultPrevented).toBe(true);
    expect(stops()).toBe(1);
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  });

  it('stops with the focus in an open menu, which keeps Space alone', () => {
    const item = add('<div role="menu"><button role="menuitem">Loop video</button></div>').querySelector('button');
    expect(stop(item).defaultPrevented).toBe(true);
    expect(stops()).toBe(1);
    expect(stop(item, { shiftKey: false }).defaultPrevented).toBe(false); // the item's own press
    expect(stops()).toBe(1);
  });

  it('stops once for a held key', () => {
    stop(document.body);
    stop(document.body, { repeat: true });
    stop(document.body, { repeat: true });
    expect(stops()).toBe(1);
  });

  it('not while typing', () => {
    const input = add('<input type="text">').querySelector('input');
    expect(stop(input).defaultPrevented).toBe(false);
    expect(stops()).toBe(0);
  });
});
