/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL Library builds its cards, breadcrumb, pills and
 * menus into a DOM, and i18n.js branches on `typeof window` (notes/CLAUDE.md
 * "Test environments").
 */
// powerkool, EroScripts #523 (2026-12-18): "Can we get a toggle or setting to
// view orphaned scripts within a folder (e.g., I have a folder labeled
// 'Generic Funscripts', I would like to be able to navigate to that folder to
// find the scripts that intentionally have no video)". Filters > Scripts was
// one flat list; with folder view on it now browses the scripts' own folders:
// a folder that holds only scripts is there, one with only videos is not.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { Library } from '../../renderer/components/library.js';
import { buildFolderIndex } from '../../renderer/js/folder-index.js';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));

const SOURCES = [{ path: 'C:\\Lib', name: 'Main Drive' }, { path: 'D:\\Other', name: 'Other' }];
const ALPHA = { name: 'Alpha.mp4', path: 'C:\\Lib\\Videos\\Sub\\Alpha.mp4', hasFunscript: true, funscriptPath: 'C:\\Lib\\Videos\\Sub\\Alpha.funscript', variants: [{ path: 'C:\\Lib\\Paired\\Alt.funscript' }] };
const BRAVO = { name: 'Bravo.mp4', path: 'D:\\Other\\Bravo.mp4', hasFunscript: true, funscriptPath: 'D:\\Other\\Bravo.funscript', variants: [] };
const S = (p) => ({ name: p.split('\\').pop(), path: p });
const SLOW = S('C:\\Lib\\Generic Funscripts\\Slow Tease.funscript');
const WAVES = S('C:\\Lib\\Generic Funscripts\\Waves.funscript');
const EDGE = S('C:\\Lib\\Generic Funscripts\\Fast\\Edge.funscript');
const LOOSE = S('C:\\Lib\\Loose.funscript');
const ALT = S('C:\\Lib\\Paired\\Alt.funscript');                       // Alpha's variant: All only
const OWN = S('C:\\Lib\\Videos\\Sub\\Alpha.funscript');                // Alpha's own script: All only

let lib;
let store;
let played;

beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  vi.stubGlobal('requestAnimationFrame', (cb) => { cb(0); return 1; });
  played = [];
  store = { 'library.viewMode': 'grid', 'library.showCardHeatmap': false, 'library.sources': SOURCES, 'library.folderBrowse': true };
  const settings = { get: (k) => store[k], set: (k, v) => { store[k] = v; }, getVideoCategories: () => [], getCategories: () => [], getPlaylists: () => [] };
  lib = new Library({ settings, onPlayVideo: (...args) => played.push(args) });
  lib._container = document.createElement('div');
  lib._container.innerHTML = `
    <span class="library__video-count"></span>
    <span class="library__dir-path"></span>
    <nav class="library__breadcrumb"></nav>
    <div class="library__search-scope" hidden></div>
    <div class="library__folder-scope" hidden></div>
    <div id="library-chips"></div>
    <div class="library__grid-wrapper"><div class="library__grid"></div></div>`;
  document.body.appendChild(lib._container);
  lib._videos = [ALPHA, BRAVO];
  lib._videosByPath = new Map(lib._videos.map((v) => [v.path, v]));
  lib._unmatchedFunscripts = [SLOW, WAVES, EDGE, LOOSE, ALT];
  lib._allFunscripts = [SLOW, WAVES, EDGE, LOOSE, ALT, OWN, S('D:\\Other\\Bravo.funscript')];
  lib._folderBrowse = true;
  lib._currentFolderPath = null;
  lib._folderIndex = buildFolderIndex(lib._videos, SOURCES);
  lib._queueThumbnail = () => {};
  lib._measureGridColumns = () => 4;
});

afterEach(() => {
  lib._closeMenu?.();
  lib._container.remove();
  vi.unstubAllGlobals();
});

const $ = (sel) => lib._container.querySelector(sel);
const $$ = (sel) => [...lib._container.querySelectorAll(sel)];
const folderCards = () => $$('.library__folder-card').map((c) => [c.querySelector('.library__folder-title').textContent, c.querySelector('.library__folder-count').textContent]);
const scriptNames = () => $$('.library__card--script .library__card-title').map((e) => e.textContent);
const crumbs = () => $$('.library__breadcrumb-crumb').map((b) => b.textContent);
const count = () => $('.library__video-count').textContent;
const openFolder = (label) => {
  const card = $$('.library__folder-card').find((c) => c.querySelector('.library__folder-title').textContent === label);
  if (!card) throw new Error(`no folder card "${label}"`);
  card.click();
};
const toScripts = () => { lib._switchTab('scripts'); };

describe('Filters > Scripts in folder view: the scripts\' own folders (forum #523)', () => {
  it('the top: one card per source that holds scripts, counted in scripts; a source with only videos is not there', () => {
    toScripts();
    expect(folderCards()).toEqual([['Main Drive', '4 scripts']]);
    expect(scriptNames()).toEqual([]);
    expect(count()).toBe('1 folder · 4 scripts');
    expect(crumbs()).toEqual([EN.library.allSources]);
  });

  it('in a source: the folders that hold scripts (never one with only videos), then the scripts right in it', () => {
    toScripts();
    openFolder('Main Drive');
    expect(folderCards()).toEqual([['Generic Funscripts', '3 scripts']]);
    expect(scriptNames()).toEqual(['Loose']);
    expect(count()).toBe('1 folder · 4 scripts');
    expect(crumbs()).toEqual([EN.library.allSources, 'Main Drive']);
  });

  it('a folder of scripts with no video in it at all (powerkool\'s "Generic Funscripts"): its subfolder, its scripts by name, the breadcrumb', () => {
    expect(lib._folderIndex.has('c:/Lib/Generic Funscripts')).toBe(false);   // not in the videos' tree
    toScripts();
    openFolder('Main Drive');
    openFolder('Generic Funscripts');
    expect(folderCards()).toEqual([['Fast', '1 script']]);
    expect(scriptNames()).toEqual(['Slow Tease', 'Waves']);
    expect(crumbs()).toEqual([EN.library.allSources, 'Main Drive', 'Generic Funscripts']);
    expect($('.library__dir-path').textContent).toBe('c:/Lib/Generic Funscripts');
  });

  it('a click plays the script through the app, with this folder\'s scripts as the list Up Next goes through', () => {
    toScripts();
    lib._navigateToFolder('c:/Lib/Generic Funscripts');
    $$('.library__card--script')[1].click();
    expect(played).toHaveLength(1);
    const [fileData, funscript] = played[0];
    expect(fileData).toMatchObject({ path: WAVES.path, name: 'Waves' });
    expect(fileData._playContext).toMatchObject({ source: 'library', list: [SLOW.path, WAVES.path], index: 1 });
    expect(funscript).toBeNull();
  });

  it('a search keeps the folders whose scripts match and the scripts that match, counted against this folder', () => {
    toScripts();
    lib._navigateToFolder('c:/Lib');
    lib._searchQuery = 'edge';
    lib._applyFilters();
    expect(folderCards()).toEqual([['Generic Funscripts', '1 script']]);
    expect(scriptNames()).toEqual([]);
    expect(count()).toBe('1 script of 4');
    expect($('.library__search-scope').hidden).toBe(false);
    expect($('.library__search-scope').textContent).toContain('Main Drive');
  });

  // As the videos' view does it (_getFlatScopeVideos): the pill's other
  // choice lists the folder's matches flat, from every subfolder.
  it('the search pill\'s other choice: the matching scripts flat, subfolders included', () => {
    toScripts();
    lib._navigateToFolder('c:/Lib/Generic Funscripts');
    lib._searchQuery = 'edge';
    lib._applyFilters();
    expect(folderCards()).toEqual([['Fast', '1 script']]);
    expect(scriptNames()).toEqual([]);
    lib._searchGlobalOverride = true;
    lib._applyFilters();
    expect(folderCards()).toEqual([]);
    expect(scriptNames()).toEqual(['Edge']);
  });

  it('All: the folders of every script, a video\'s included; back on Unassigned, a folder with none left gives way to the nearest one above', () => {
    toScripts();
    lib._scriptsScope = 'all';
    lib._navigateToFolder('c:/Lib');
    expect(folderCards()).toEqual([['Generic Funscripts', '3 scripts'], ['Paired', '1 script'], ['Videos', '1 script']]);
    openFolder('Paired');
    expect(scriptNames()).toEqual(['Alt']);
    lib._scriptsScope = 'unassigned';
    lib._applyFilters();
    expect(lib._currentFolderPath).toBe('c:/Lib');
    expect(crumbs()).toEqual([EN.library.allSources, 'Main Drive']);
    expect(scriptNames()).toEqual(['Loose']);
  });

  it('each tree keeps its own place: the video folder you came from, the scripts folder you left', () => {
    lib._switchTab('all');
    lib._navigateToFolder('c:/Lib/Videos/Sub');
    toScripts();
    // The first time: from the folder you were in, up to the nearest with scripts.
    expect(lib._currentFolderPath).toBe('c:/Lib');
    expect(crumbs()).toEqual([EN.library.allSources, 'Main Drive']);
    lib._navigateToFolder('c:/Lib/Generic Funscripts');
    lib._switchTab('all');
    expect(lib._currentFolderPath).toBe('c:/Lib/Videos/Sub');
    expect(crumbs()).toEqual([EN.library.allSources, 'Main Drive', 'Videos', 'Sub']);
    toScripts();
    expect(lib._currentFolderPath).toBe('c:/Lib/Generic Funscripts');
    lib._switchTab('matched');                                          // the same tree as All
    expect(lib._currentFolderPath).toBe('c:/Lib/Videos/Sub');
  });

  it('Clear filters from Scripts goes back to the video folder you came from', () => {
    lib._switchTab('all');
    lib._navigateToFolder('c:/Lib/Videos/Sub');
    toScripts();
    lib._navigateToFolder('c:/Lib/Generic Funscripts');
    lib._clearAllFilters();
    expect(lib._activeTab).toBe('all');
    expect(lib._currentFolderPath).toBe('c:/Lib/Videos/Sub');
  });

  it('a folder\'s ⋮ under Scripts: no Pin as collection (a collection holds videos); Select all selects its scripts', () => {
    toScripts();
    lib._navigateToFolder('c:/Lib');
    const card = $$('.library__folder-card')[0];
    card.querySelector('.library__kebab-btn').click();
    const items = [...document.querySelectorAll('.library__kebab-menu .library__kebab-menu-item')].map((b) => b.textContent);
    expect(items).toEqual([EN.library.selectAllInFolder]);
    lib._closeMenu();
    lib._selectAllInFolder(lib._scriptFolderIndex().get('c:/Lib/Generic Funscripts'));
    expect([...lib._selectedPaths].sort()).toEqual([EDGE.path, SLOW.path, WAVES.path].sort());
  });

  it('the videos\' folder ⋮ still offers Pin as collection', () => {
    lib._switchTab('all');
    lib._applyFilters();
    $$('.library__folder-card')[0].querySelector('.library__kebab-btn').click();
    const items = [...document.querySelectorAll('.library__kebab-menu .library__kebab-menu-item')].map((b) => b.textContent);
    expect(items).toEqual([EN.library.pinAsCollection, EN.library.selectAllInFolder]);
    expect($$('.library__folder-card .library__folder-count')[0].textContent).toBe('1 video');
  });

  it('flat view from a scripts folder: that folder\'s scripts, with the "Showing" pill to clear it', () => {
    toScripts();
    lib._navigateToFolder('c:/Lib/Generic Funscripts');
    lib._toggleFolderBrowse();
    expect(lib._folderBrowse).toBe(false);
    expect(scriptNames()).toEqual(['Edge', 'Slow Tease', 'Waves']);
    expect(count()).toBe('3 scripts');
    expect($('.library__folder-scope').hidden).toBe(false);
    expect($('.library__folder-scope').textContent).toContain('Generic Funscripts');
    $('.library__folder-scope-clear').click();
    expect(scriptNames()).toEqual(['Edge', 'Loose', 'Slow Tease', 'Waves']);
  });

  it('flat view with no folder: every script, as before', () => {
    lib._folderBrowse = false;
    toScripts();
    expect(scriptNames()).toEqual(['Edge', 'Loose', 'Slow Tease', 'Waves']);
    expect(count()).toBe('4 scripts');
  });

  it('the scripts\' tree is built once per list and sources, not on every draw', () => {
    toScripts();
    const a = lib._scriptFolderIndex();
    lib._applyFilters();
    expect(lib._scriptFolderIndex()).toBe(a);
    store['library.sources'] = [...SOURCES, { path: 'E:\\New', name: 'New' }];
    expect(lib._scriptFolderIndex()).not.toBe(a);
  });
});
