/**
 * "+ New playlist" in both Add to Playlist menus (porkantchickenjungle #470,
 * 2026-11-30). The player's + listed existing playlists only, and with none it
 * toasted "create one from the Playlists view"; the library's (right-click and
 * Select mode) could only make one when there were none. Both now use
 * pickPlaylist. The REAL Modal runs here, so the clicks are the user's.
 * jsdom: library.js and modal.js touch the DOM (notes/CLAUDE.md).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { Library } from '../../renderer/components/library.js';
import { pickPlaylist } from '../../renderer/js/playlist-picker.js';
import { makeLoadAppClass } from './helpers/handy-load-app.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
const VIDEO = 'C:\\V\\now.mp4';
const PATHS = ['C:\\V\\a.mp4', 'C:\\V\\b.mp4'];

/** The parts of DataService the menus use, with its real effects on the list. */
function fakeSettings(playlists = []) {
  const s = {
    playlists,
    getPlaylists: () => s.playlists,
    getPlaylist: (id) => s.playlists.find((p) => p.id === id) || null,
    addPlaylist: vi.fn(async (name) => {
      const pl = { id: `new-${s.playlists.length + 1}`, name, videoPaths: [] };
      s.playlists.push(pl);
      return pl;
    }),
    addVideoToPlaylist: vi.fn((id, p) => { s.getPlaylist(id).videoPaths.push(p); }),
    addVideosToPlaylist: vi.fn((id, ps) => { s.getPlaylist(id).videoPaths.push(...ps); }),
  };
  return s;
}

const mix = () => ({ id: 'p1', name: 'Mix', videoPaths: ['C:\\V\\x.mp4'] });

const visible = (sel) => [...document.querySelectorAll(sel)].at(-1) || null;
const until = (fn) => vi.waitFor(() => { const v = fn(); expect(v).toBeTruthy(); return v; });
const createButton = () => until(() => visible('.modal-list-create'));
const nameInput = () => until(() => visible('.modal-input'));

async function typeName(name) {
  const input = await nameInput();
  input.value = name;
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}

async function cancelName() {
  const input = await nameInput();
  input.parentElement.querySelector('.modal-btn--secondary').click();
  await vi.waitFor(() => expect(document.querySelector('.modal-input')).toBeNull());
}

beforeEach(() => { _setBundlesForTests('en', EN, EN); });
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('pickPlaylist', () => {
  it('lists the playlists with "+ New playlist" above them', async () => {
    const s = fakeSettings([mix()]);
    const picked = pickPlaylist(s);
    const btn = await createButton();
    expect(btn.textContent).toBe('+ New playlist');
    const row = visible('.modal-list-item');
    expect(row.textContent).toContain('Mix');
    expect(btn.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    row.click();
    expect(await picked).toBe('p1');
    expect(s.addPlaylist).not.toHaveBeenCalled();
  });

  it('naming a new one makes it once and picks it', async () => {
    const s = fakeSettings([mix()]);
    const picked = pickPlaylist(s);
    (await createButton()).click();
    await typeName('  Fresh  ');
    expect(await picked).toBe('new-2');
    expect(s.addPlaylist.mock.calls).toEqual([['Fresh']]);
  });

  it('cancelling the name goes back to the list, which still works', async () => {
    const s = fakeSettings([mix()]);
    const picked = pickPlaylist(s);
    const btn = await createButton();
    btn.click();
    await cancelName();
    await vi.waitFor(() => expect(btn.disabled).toBe(false));
    // Not on <body>, where Space plays the video behind the list.
    expect(document.activeElement).toBe(btn);
    expect(s.addPlaylist).not.toHaveBeenCalled();
    visible('.modal-list-item').click();
    expect(await picked).toBe('p1');
  });

  it('a blank name makes nothing', async () => {
    const s = fakeSettings([]);
    const picked = pickPlaylist(s);
    await typeName('   ');
    expect(await picked).toBeNull();
    expect(s.addPlaylist).not.toHaveBeenCalled();
  });
});

describe("the player's +", () => {
  function player(settings) {
    const showToast = vi.fn();
    const App = makeLoadAppClass({
      extra: ['_quickAddToPlaylist'],
      deps: { showToast, pickPlaylist, t: (key, p) => (p?.name ? `${key}:${p.name}` : key) },
    });
    const app = Object.create(App.prototype);
    app.settings = settings;
    app._currentVideoPath = VIDEO;
    return { app, showToast };
  }

  it('a new playlist gets the video', async () => {
    const s = fakeSettings([mix()]);
    const { app, showToast } = player(s);
    const done = app._quickAddToPlaylist();
    (await createButton()).click();
    await typeName('Fresh');
    await done;
    expect(s.getPlaylist('new-2')).toMatchObject({ name: 'Fresh', videoPaths: [VIDEO] });
    expect(s.getPlaylist('p1').videoPaths).toEqual(['C:\\V\\x.mp4']);
    expect(showToast).toHaveBeenCalledWith('toast.addedTo:Fresh', 'info');
  });

  it('with no playlists: asks for a name, not "go to the Playlists view"', async () => {
    const s = fakeSettings([]);
    const { app } = player(s);
    const done = app._quickAddToPlaylist();
    await typeName('First');
    await done;
    expect(s.getPlaylist('new-1')).toMatchObject({ name: 'First', videoPaths: [VIDEO] });
  });

  it('adds the video + was pressed on, not the one that started meanwhile', async () => {
    const s = fakeSettings([mix()]);
    const { app } = player(s);
    const done = app._quickAddToPlaylist();
    (await createButton()).click();
    app._currentVideoPath = 'C:\\V\\next.mp4';
    await typeName('Fresh');
    await done;
    expect(s.getPlaylist('new-2').videoPaths).toEqual([VIDEO]);
  });

  it('cancelled: nothing made, nothing added', async () => {
    const s = fakeSettings([]);
    const { app, showToast } = player(s);
    const done = app._quickAddToPlaylist();
    await cancelName();
    await done;
    expect(s.addPlaylist).not.toHaveBeenCalled();
    expect(s.addVideoToPlaylist).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe("the library's Add to Playlist", () => {
  it('a new playlist when others exist gets the whole selection in one write', async () => {
    const s = fakeSettings([mix()]);
    const l = Object.create(Library.prototype);
    l._settings = s;
    l._selectedPaths = new Set(PATHS);
    l._exitSelectMode = vi.fn();
    const done = l._bulkAddToPlaylist();
    (await createButton()).click();
    await typeName('Fresh');
    await done;
    expect(s.getPlaylist('new-2')).toMatchObject({ name: 'Fresh', videoPaths: PATHS });
    expect(s.addVideosToPlaylist).toHaveBeenCalledTimes(1);
    expect(s.addVideoToPlaylist).not.toHaveBeenCalled();
    expect(l._exitSelectMode).toHaveBeenCalled();
  });
});
