/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL SettingsPanel builds its Appearance tab as DOM,
 * DataService reads localStorage, and i18n.js branches on `typeof window`
 * (notes/CLAUDE.md "Test environments").
 */
// Settings > Appearance > Library "Tags on library cards" (P1, Round 3,
// 2026-11-18; plan §2.2 "Showing tags": off by default, so cards look as
// today). Off on a fresh install through the REAL store.js default merge and
// the REAL DataService; ticking saves `library.showTagsOnCards` and asks for
// the library re-render that every card-shape setting needs. The cards' side
// is library-tags-filter-ui.test.js.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { DataService } from '../../renderer/js/data-service.js';
import { SettingsPanel } from '../../renderer/components/settings-panel.js';

let diskFile = null;
class MockConf {
  constructor({ defaults }) {
    const file = diskFile ? JSON.parse(JSON.stringify(diskFile)) : {};
    this._data = { ...JSON.parse(JSON.stringify(defaults)), ...file };
  }
  get(p) {
    let v = this._data;
    for (const k of p.split('.')) {
      if (v == null || typeof v !== 'object') return undefined;
      v = v[k];
    }
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }
  set(p, value) {
    const keys = p.split('.');
    let o = this._data;
    for (const k of keys.slice(0, -1)) o = (o[k] ??= {});
    o[keys.at(-1)] = JSON.parse(JSON.stringify(value));
  }
}
vi.mock('electron-conf', () => ({ default: MockConf }));
const store = await import('../../electron/store.js');

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
afterAll(() => _setBundlesForTests('en', EN, EN));

async function boot(file) {
  diskFile = file;
  await store.initStore();
  window.funsync = {
    getAllData: async () => store.getAll(),
    setSetting: (p, value) => store.setSetting(p, value),
    onGlobalShortcut: () => {},
    setGlobalShortcuts: async () => [],
  };
  const settings = new DataService();
  await settings.init();
  return settings;
}

function tagsBox(settings, onLibraryDisplayChanged = () => {}) {
  const tab = new SettingsPanel({ settings, onLibraryDisplayChanged })._buildAppearanceTab();
  document.body.appendChild(tab);
  return tab.querySelector('#sp-card-tags');
}

beforeEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  _setBundlesForTests('en', EN, EN);
});

describe('the Tags on library cards box', () => {
  it('fresh install: unticked, labelled, with its hint, in Settings > Library > Tags', async () => {
    const box = tagsBox(await boot(null));
    expect(box).not.toBeNull();
    expect(box.checked).toBe(false);
    expect(box.closest('#sp-sec-tags')).not.toBeNull();
    expect(document.querySelector('label[for="sp-card-tags"]').textContent)
      .toBe(EN.settingsPanel.appearance.tagsOnCardsLabel);
    expect(document.getElementById(box.getAttribute('aria-describedby')).textContent)
      .toBe(EN.settingsPanel.appearance.tagsOnCardsHint);
  });

  it('ticking saves it through to the store and re-renders the library; unticking turns it off again', async () => {
    const settings = await boot(null);
    const rerender = vi.fn();
    const box = tagsBox(settings, rerender);
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(store.getSetting('library.showTagsOnCards')).toBe(true);
    expect(settings.get('library.showTagsOnCards')).toBe(true);
    expect(rerender).toHaveBeenCalledTimes(1);
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(store.getSetting('library.showTagsOnCards')).toBe(false);
    expect(rerender).toHaveBeenCalledTimes(2);
  });

  it('a stored true shows ticked', async () => {
    const box = tagsBox(await boot({ settings: { library: { showTagsOnCards: true } } }));
    expect(box.checked).toBe(true);
  });

  it('the store default is false, and the settings-panel fallback constant agrees', () => {
    expect(store.DEFAULTS.settings.library.showTagsOnCards).toBe(false);
    const src = fs.readFileSync('renderer/components/settings-panel.js', 'utf8');
    const m = src.match(/'library\.showTagsOnCards':\s*(true|false)/);
    expect(m, 'SETTINGS_DEFAULTS is missing library.showTagsOnCards').not.toBeNull();
    expect(m[1]).toBe('false');
  });
});

// Forum #486 (Dave 2026-12-04: "Both, two switches"): tags from folder names.
describe('the two Tags from folder names boxes', () => {
  function boxes(settings) {
    const tab = new SettingsPanel({ settings, onLibraryDisplayChanged: () => {} })._buildAppearanceTab();
    document.body.appendChild(tab);
    return { brackets: tab.querySelector('#sp-folder-tags-brackets'), whole: tab.querySelector('#sp-folder-tags-whole') };
  }

  it('fresh install: both unticked, labelled, with hints, in Settings > Library > Tags; the store default is both off', async () => {
    const { brackets, whole } = boxes(await boot(null));
    for (const [box, label, hint] of [
      [brackets, 'folderTagsBracketsLabel', 'folderTagsBracketsHint'],
      [whole, 'folderTagsWholeLabel', 'folderTagsWholeHint'],
    ]) {
      expect(box.checked).toBe(false);
      expect(box.closest('#sp-sec-tags')).not.toBeNull();
      expect(document.querySelector(`label[for="${box.id}"]`).textContent).toBe(EN.settingsPanel.appearance[label]);
      expect(document.getElementById(box.getAttribute('aria-describedby')).textContent).toBe(EN.settingsPanel.appearance[hint]);
    }
    expect(store.DEFAULTS.settings.library.folderTags).toEqual({ brackets: false, folders: false });
  });

  it('each box writes its own switch and keeps the other', async () => {
    const settings = await boot(null);
    const { brackets, whole } = boxes(settings);
    brackets.checked = true;
    brackets.dispatchEvent(new Event('change'));
    expect(store.getSetting('library.folderTags')).toEqual({ brackets: true, folders: false });
    whole.checked = true;
    whole.dispatchEvent(new Event('change'));
    expect(store.getSetting('library.folderTags')).toEqual({ brackets: true, folders: true });
    brackets.checked = false;
    brackets.dispatchEvent(new Event('change'));
    expect(settings.get('library.folderTags')).toEqual({ brackets: false, folders: true });
  });

  it('stored switches show ticked', async () => {
    const { brackets, whole } = boxes(await boot({ settings: { library: { folderTags: { brackets: false, folders: true } } } }));
    expect(brackets.checked).toBe(false);
    expect(whole.checked).toBe(true);
  });
});

// Forum #486 (Dave 2026-12-04: "Opt-in setting"): search also finds tags.
describe('the Search also finds tags box', () => {
  it('off by default, labelled, with its hint; ticking writes library.searchTags', async () => {
    const settings = await boot(null);
    const tab = new SettingsPanel({ settings, onLibraryDisplayChanged: () => {} })._buildAppearanceTab();
    document.body.appendChild(tab);
    const box = tab.querySelector('#sp-search-tags');
    expect(box.checked).toBe(false);
    expect(box.closest('#sp-sec-tags')).not.toBeNull();
    expect(document.querySelector('label[for="sp-search-tags"]').textContent).toBe(EN.settingsPanel.appearance.searchTagsLabel);
    expect(document.getElementById(box.getAttribute('aria-describedby')).textContent).toBe(EN.settingsPanel.appearance.searchTagsHint);
    expect(store.DEFAULTS.settings.library.searchTags).toBe(false);
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(store.getSetting('library.searchTags')).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(store.getSetting('library.searchTags')).toBe(false);
  });
});

// Forum #486: the tag manager from Settings.
describe('the Manage tags row', () => {
  it('opens the tag manager through the app; without that hook the row is hidden', async () => {
    const settings = await boot(null);
    const onManageTags = vi.fn();
    const tab = new SettingsPanel({ settings, onLibraryDisplayChanged: () => {}, onManageTags })._buildAppearanceTab();
    document.body.appendChild(tab);
    const btn = tab.querySelector('#sp-manage-tags');
    expect(btn.textContent).toBe(EN.library.tagManagerButton);
    expect(btn.closest('#sp-sec-tags')).not.toBeNull();
    expect(tab.querySelector('#sp-sec-tags > .settings-panel__section-header').textContent).toBe(EN.settingsPanel.sources.tagsHeader);
    expect(tab.querySelector('#sp-manage-tags-label')).toBeNull(); // the button says it; no label repeating it
    expect(tab.querySelector('#sp-sec-library #sp-card-tags, #sp-sec-library #sp-search-tags')).toBeNull(); // out of Cards & lists
    btn.click();
    expect(onManageTags).toHaveBeenCalledTimes(1);
    document.body.innerHTML = '';
    const bare = new SettingsPanel({ settings, onLibraryDisplayChanged: () => {} })._buildAppearanceTab();
    document.body.appendChild(bare);
    expect(bare.querySelector('#sp-manage-tags').closest('.settings-panel__tags-actions').hidden).toBe(true);
  });
});

// "Resume videos opened from the library" (Xai, 2026-12-04): Settings >
// Playback > Player, after "Autoplay on open". Read by app.js at each load
// and save (library-resume.test.js); here, the row and the store.
describe('the Resume videos opened from the library field', () => {
  function resumeSelect(settings) {
    const tab = new SettingsPanel({ settings })._buildPlaybackTab();
    document.body.appendChild(tab);
    return tab.querySelector('#sp-resume-library');
  }

  it('fresh install: Off, labelled, with its hint, in Playback > Player right after Autoplay on open', async () => {
    const sel = resumeSelect(await boot(null));
    expect(sel.value).toBe('off');
    expect([...sel.options].map((o) => [o.value, o.textContent]))
      .toEqual([['off', 'Off'], ['ask', 'Ask'], ['always', 'Always']]);
    expect(sel.closest('#sp-sec-playback')).not.toBeNull();
    expect(document.querySelector('label[for="sp-resume-library"]').textContent).toBe(EN.settingsPanel.playback.resumeLibraryLabel);
    expect(document.getElementById(sel.getAttribute('aria-describedby')).textContent).toBe(EN.settingsPanel.playback.resumeLibraryHint);
    const fields = [...document.querySelectorAll('#sp-sec-playback > .settings-panel__field')];
    const at = fields.indexOf(sel.closest('.settings-panel__field'));
    expect(fields[at - 1].querySelector('#sp-autoplay-on-open')).not.toBeNull();
  });

  it('a choice is saved through to the store; a stored one shows', async () => {
    const settings = await boot(null);
    const sel = resumeSelect(settings);
    sel.value = 'always';
    sel.dispatchEvent(new Event('change'));
    expect(store.getSetting('player.resumeFromLibrary')).toBe('always');
    document.body.innerHTML = '';
    expect(resumeSelect(await boot({ settings: { player: { resumeFromLibrary: 'ask' } } })).value).toBe('ask');
  });

  it('the store default is off, and the settings-panel fallback constant agrees', () => {
    expect(store.DEFAULTS.settings.player.resumeFromLibrary).toBe('off');
    const src = fs.readFileSync('renderer/components/settings-panel.js', 'utf8');
    expect(src).toMatch(/'player\.resumeFromLibrary':\s*'off'/);
  });
});

// Playback > Player "Play scripts without a video in the player" (powerkool,
// forum #523). Read by app.js at each play (script-in-player.test.js); here,
// the row and the store.
describe('the Play scripts without a video in the player field', () => {
  function scriptsBox(settings) {
    const tab = new SettingsPanel({ settings })._buildPlaybackTab();
    document.body.appendChild(tab);
    return tab.querySelector('#sp-scripts-in-player');
  }

  it('fresh install: off, labelled, with its hint, in Playback > Player right after Open in fullscreen', async () => {
    const box = scriptsBox(await boot(null));
    expect(box.type).toBe('checkbox');
    expect(box.checked).toBe(false);
    expect(box.closest('#sp-sec-playback')).not.toBeNull();
    expect(document.querySelector('label[for="sp-scripts-in-player"]').textContent).toBe(EN.settingsPanel.playback.scriptsInPlayerLabel);
    expect(document.getElementById(box.getAttribute('aria-describedby')).textContent).toBe(EN.settingsPanel.playback.scriptsInPlayerHint);
    const fields = [...document.querySelectorAll('#sp-sec-playback > .settings-panel__field')];
    const at = fields.indexOf(box.closest('.settings-panel__field'));
    expect(fields[at - 1].querySelector('#sp-open-fullscreen')).not.toBeNull();
  });

  it('a tick is saved through to the store; a stored one shows', async () => {
    const settings = await boot(null);
    const box = scriptsBox(settings);
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(store.getSetting('player.scriptsInPlayer')).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(store.getSetting('player.scriptsInPlayer')).toBe(false);
    document.body.innerHTML = '';
    expect(scriptsBox(await boot({ settings: { player: { scriptsInPlayer: true } } })).checked).toBe(true);
  });

  it('the store default is off, and the settings-panel fallback constant agrees', () => {
    expect(store.DEFAULTS.settings.player.scriptsInPlayer).toBe(false);
    const src = fs.readFileSync('renderer/components/settings-panel.js', 'utf8');
    expect(src).toMatch(/'player\.scriptsInPlayer':\s*false/);
  });
});
