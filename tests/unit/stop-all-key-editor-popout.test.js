/**
 * @vitest-environment jsdom
 * jsdom on purpose: this imports the REAL editor pop-out renderer
 * (renderer/editor-popout.js), which builds its toolbar, canvas and
 * ActionGraph on the DOM of editor-popout.html at import time.
 */
// Shift+Space (Stop all) in the editor pop-out with a dialog open or a button
// focused (2026-11-30; DESIGN.md §1.6 S1 "with any dialog open", §2.15). The
// window ignored every key while a dialog was open, and left Space to any
// focused toolbar button, Shift+Space included: nothing stopped.
// The player pop-out's half is in stop-all-key-popouts.test.js.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import * as P from '../../renderer/js/editor-popout-protocol.js';
import { Modal } from '../../renderer/components/modal.js';

const html = fs.readFileSync('renderer/editor-popout.html', 'utf8');
const bodyInner = html.slice(html.indexOf('>', html.indexOf('<body')) + 1, html.lastIndexOf('</body>'))
  .replace(/<script[\s\S]*?<\/script>/g, '');

const sent = [];
let onEvent = null;
const count = (type) => sent.filter((m) => m.type === type).length;
const canvas = () => document.querySelector('canvas.editor__canvas');

const press = (key, target, extra = {}) => {
  const e = new KeyboardEvent('keydown', {
    key, code: key === ' ' ? 'Space' : undefined, bubbles: true, cancelable: true, ...extra,
  });
  target.dispatchEvent(e);
  return e;
};
const stop = (target, extra = {}) => press(' ', target, { shiftKey: true, ...extra });

beforeAll(async () => {
  document.body.innerHTML = bodyInner;
  const ctx = document.createElement('canvas').getContext('2d');
  for (const fn of ['setLineDash', 'getLineDash', 'bezierCurveTo', 'quadraticCurveTo', 'rect', 'clip', 'translate']) {
    if (typeof ctx[fn] !== 'function') ctx[fn] = () => [];
  }
  if (typeof ctx.createLinearGradient !== 'function') ctx.createLinearGradient = () => ({ addColorStop() {} });
  window.funsync = {
    editorPopoutRelay: (direction, payload) => { if (direction === 'to-parent') sent.push(payload); },
    onEditorPopoutEvent: (cb) => { onEvent = cb; },
    editorPopoutClose() {},
    updateWindowChrome() {},
  };
  await import('../../renderer/editor-popout.js');
  await new Promise((r) => setTimeout(r, 0));
  onEvent({
    type: 'message',
    payload: {
      type: P.INITIAL_STATE,
      scripts: [], activePath: 'C:\\s\\a.funscript',
      actions: [{ at: 0, pos: 0 }, { at: 1000, pos: 100 }],
      selectedIndices: [], bookmarks: [],
      videoSrc: '', videoDuration: 60, videoTime: 3.1, videoPaused: true, videoRate: 1,
      splineMode: true, snapToFrame: false, recordingMode: false, frameDurationMs: 1000 / 30,
    },
  });
}, 20000);

beforeEach(() => { sent.length = 0; });
afterEach(() => {
  while (document.querySelector('.modal-overlay')) press('Escape', document.body);
});

describe('Shift+Space in the editor pop-out', () => {
  it('stops from the canvas, once for a held key, and does not play or pause', () => {
    expect(stop(canvas()).defaultPrevented).toBe(true);
    stop(canvas(), { repeat: true });
    expect(count(P.STOP_ALL)).toBe(1);
    expect(count(P.VIDEO_PLAY) + count(P.VIDEO_PAUSE)).toBe(0);
  });

  it('stops with a toolbar button focused', () => {
    const btn = document.querySelector('button');
    expect(stop(btn).defaultPrevented).toBe(true);
    expect(count(P.STOP_ALL)).toBe(1);
  });

  it('stops with a dialog open; every other key still waits for the dialog', () => {
    Modal.selectFromList('Pick', [{ id: 'a', label: 'A' }]);
    const row = document.querySelector('.modal-list-item');
    row.focus();
    expect(stop(row).defaultPrevented).toBe(true);
    expect(count(P.STOP_ALL)).toBe(1);
    sent.length = 0;
    for (const k of ['3', 'Delete', ' ']) press(k, row);
    expect(sent).toEqual([]);
  });

  it('not while typing in a dialog', () => {
    Modal.prompt('Name');
    expect(stop(document.querySelector('.modal-input')).defaultPrevented).toBe(false);
    expect(count(P.STOP_ALL)).toBe(0);
  });

  it('Space alone still plays', () => {
    press(' ', canvas());
    expect(count(P.VIDEO_PLAY)).toBe(1);
    expect(count(P.STOP_ALL)).toBe(0);
  });
});
