/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL KeyboardHandler and the REAL Modal, which both
 * listen on `document`.
 */
// While a dialog (Modal) is open, the player's keys wait (2026-11-30, found on
// porkantchickenjungle #470's playlist menu). A button in a dialog kept only
// Space, so X, Z, the arrows and the rest reached the player behind it: X
// started the Orgasm Switch with the Add to Playlist list open. Where the
// focus is does not decide it: a click on a dialog's blank space puts it on
// <body>. Two things still work: Stop all (DESIGN.md S1, "with any dialog
// open"), also with a button focused, and X / Z to END what is already on.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { KeyboardHandler } from '../../renderer/js/keyboard.js';
import { Modal } from '../../renderer/components/modal.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));

const player = {
  video: { volume: 0.5 }, duration: 60,
  togglePlay: vi.fn(), skip: vi.fn(), setVolume: vi.fn(), seek: vi.fn(), toggleMute: vi.fn(),
  toggleFullscreen: vi.fn(), captureScreenshot: vi.fn(), setLoopPoint: vi.fn(), cycleAspectRatio: vi.fn(),
};
const act = {
  onNavigate: vi.fn(), onLoadNext: vi.fn(), onLoadPrev: vi.fn(), onOpenFile: vi.fn(),
};
const connectionPanel = { toggle: vi.fn(), hide: vi.fn() };
// ONE handler for the file: it binds to `document` and cannot be unbound.
const keys = new KeyboardHandler({ videoPlayer: player, connectionPanel, getView: () => 'player', ...act });
const orgasm = vi.fn();
const edge = vi.fn();
const stopAll = vi.fn();
keys.onOrgasmHold = orgasm;
keys.onEdgeHold = edge;
keys.onStopAll = stopAll;

let on = { orgasm: false, edge: false };
keys.isOrgasmOn = () => on.orgasm;
keys.isEdgeOn = () => on.edge;

const press = (key, target = document.activeElement || document.body, init = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};
const release = (key) => document.body.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
const anyPlayerCall = () => [...Object.values(player), ...Object.values(act), connectionPanel.toggle]
  .filter((f) => vi.isMockFunction(f) && f.mock.calls.length);

/** The real Add to Playlist kind of dialog: a list of buttons and some text. */
function openList() {
  const done = Modal.selectFromList('Add to Playlist', [{ id: 'p1', label: 'Mix' }]);
  return { done, row: document.querySelector('.modal-list-item') };
}

beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  vi.clearAllMocks();
  on = { orgasm: false, edge: false };
});

afterEach(() => {
  release('x'); // never leave a hold on for the next test
  release('z');
  while (document.querySelector('.modal-overlay')) press('Escape');
  document.body.innerHTML = '';
});

const PLAYER_KEYS = [
  'x', 'z', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End',
  'k', 'j', 'l', 'm', 'f', 's', 'a', 'b', 'r', 'n', 'p', 'h', 'o',
];

describe('a dialog is open: the player waits', () => {
  it('no player key acts with a button in it focused, and the keys are left to the dialog', () => {
    const { row } = openList();
    row.focus();
    expect(document.activeElement).toBe(row);
    for (const k of PLAYER_KEYS) {
      expect(press(k).defaultPrevented, `${k} stays free (arrows scroll the dialog)`).toBe(false);
    }
    expect(orgasm).not.toHaveBeenCalled();
    expect(edge).not.toHaveBeenCalled();
    expect(anyPlayerCall()).toEqual([]);
  });

  it('nor with the focus on the page (a click on the blank space of the dialog)', () => {
    const { row } = openList();
    row.focus();
    document.activeElement.blur();
    expect(document.activeElement).toBe(document.body);
    for (const k of [...PLAYER_KEYS, ' ']) press(k, document.body);
    expect(orgasm).not.toHaveBeenCalled();
    expect(edge).not.toHaveBeenCalled();
    expect(anyPlayerCall()).toEqual([]);
  });

  it('nor Alt+1 / 2 / 3 (the view would change behind it)', () => {
    openList().row.focus();
    press('2', undefined, { altKey: true, code: 'Digit2' });
    expect(act.onNavigate).not.toHaveBeenCalled();
  });

  it('the keys work again once it closes', async () => {
    const { done, row } = openList();
    press('x', row);
    expect(orgasm).not.toHaveBeenCalled();
    row.click();
    await done;
    press('x', document.body);
    expect(orgasm.mock.calls).toEqual([[true]]);
    press('ArrowRight', document.body);
    expect(player.skip).toHaveBeenCalledWith(5);
  });
});

describe('what a dialog never blocks', () => {
  it('X held before it opened: the release still ends it', () => {
    press('x', document.body);
    openList().row.focus();
    press('x', undefined, { repeat: true });
    release('x');
    expect(orgasm.mock.calls).toEqual([[true], [false]]);
  });

  it('X and Z that are ON (press-to-toggle) can be turned off, and neither starts', () => {
    openList().row.focus();
    on.orgasm = true;
    press('x');
    expect(orgasm.mock.calls).toEqual([[true]]); // the app flips a toggle on the press
    press('z'); // Z is not on: it would start
    expect(edge).not.toHaveBeenCalled();
    release('x');
    orgasm.mockClear();
    on = { orgasm: false, edge: true };
    press('z');
    expect(edge.mock.calls).toEqual([[true]]);
    press('x'); // X is not on any more: it would start
    expect(orgasm).not.toHaveBeenCalled();
  });

  it('on a Russian layout the X key still turns X off, and does not start it', () => {
    openList().row.focus();
    press('ч', undefined, { code: 'KeyX' });
    expect(orgasm).not.toHaveBeenCalled();
    on.orgasm = true;
    press('ч', undefined, { code: 'KeyX' });
    expect(orgasm.mock.calls).toEqual([[true]]);
  });
});

describe('Stop all (Shift+Space) with a dialog open', () => {
  const stop = (target) => press(' ', target, { shiftKey: true, code: 'Space' });

  it('works with a button focused (where a dialog puts the focus), and does not press it', () => {
    const { row } = openList();
    row.focus();
    expect(stop(row).defaultPrevented).toBe(true); // the browser does not press it either
    expect(stopAll).toHaveBeenCalledTimes(1);
  });

  it('works with the focus on the page', () => {
    openList();
    stop(document.body);
    expect(stopAll).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a checkbox', '<input type="checkbox">'],
    ['a slider', '<input type="range">'],
    ['a dropdown', '<select><option>One</option></select>'],
  ])('works with %s focused', (_name, html) => {
    Modal.open({ title: 'Settings', body: html });
    const control = document.querySelector('.modal-body').firstElementChild;
    control.focus();
    expect(stop(control).defaultPrevented).toBe(true);
    expect(stopAll).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a text box', '<input type="text">'],
    ['a number box', '<input type="number">'],
    ['a text area', '<textarea></textarea>'],
    ['an editable area', '<div contenteditable="true" tabindex="0"></div>'],
    ['a search box', '<div role="searchbox" tabindex="0"></div>'],
  ])('but not while typing in %s', (_name, html) => {
    Modal.open({ title: 'Name', body: html });
    const field = document.querySelector('.modal-body').firstElementChild;
    field.focus();
    expect(stop(field).defaultPrevented).toBe(false);
    expect(stopAll).not.toHaveBeenCalled();
  });

  it('Space alone still presses the focused button', () => {
    const { row } = openList();
    row.focus();
    expect(press(' ', row).defaultPrevented).toBe(false);
    expect(stopAll).not.toHaveBeenCalled();
    expect(player.togglePlay).not.toHaveBeenCalled();
  });
});
