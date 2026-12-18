/**
 * @vitest-environment jsdom
 * jsdom on purpose: the REAL Library builds its Filters, chip strip and grid into a DOM (library.js imports
 * DOM-branching modules; notes/CLAUDE.md "Test environments").
 */
// Dave, 2026-12-15: "why is there no way to filter by audio?" ... "yes". The library's Filters get a Type field
// (All / Videos / Audio), by the file's extension as the player decides to show its audio tile (isAudioPath; a saved
// stream by its name). Its chip, the badge count and Clear filters follow, as for VR; session-only, as every filter.
// The phone's filter sheet gets the same (the parity rule): a Type group, its chip and badge.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { Library } from '../../renderer/components/library.js';
import { _setBundlesForTests } from '../../renderer/js/i18n.js';
import { chipModel, FILTER_DEFAULTS } from '../../backend/web-remote/filter-chips.js';

const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));
let rafQueue, lib, grid;

const flush = () => { for (let g = 0; rafQueue.length && g < 30; g++) for (const cb of rafQueue.splice(0)) cb(0); };
// what the grid lays out (the virtual grid draws only what is on screen, so read its list, not its cards)
const shown = () => (lib._filteredVideos || []).map((v) => v.path.split('\\').pop().replace(/^stream:.*\//, '')).sort();
const chip = (key) => lib._container.querySelector(`#library-chips .filter-chip[data-filter-key="${key}"]`);
const vid = (name, extra = {}) => ({ name, path: `C:\\Lib\\${name}`, hasFunscript: false, funscriptPath: null, variants: [], ...extra });

beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  rafQueue = [];
  vi.stubGlobal('requestAnimationFrame', (cb) => { rafQueue.push(cb); return rafQueue.length; });
  const videos = [
    vid('Scene.mp4'), vid('Clip.mkv'), vid('Endless Arousal.m4a'), vid('Silken Strands.mp3'),
    vid('Bedtime.MP3'), vid('Spa.wav'),
    // a saved stream: judged by its name, as VR is
    { name: 'Some Page', path: 'stream:example.com/v/1', _stream: true, hasFunscript: false, variants: [] },
  ];
  const store = { 'library.viewMode': 'grid', 'library.showCardHeatmap': false };
  lib = new Library({ settings: { get: (k) => store[k], set: (k, v) => { store[k] = v; }, getVideoCategories: () => [], getCategories: () => [] } });
  const container = document.createElement('div');
  container.innerHTML = '<div id="library-chips"></div>'
    + '<button id="library-filters-btn"><span class="library__picker-icon"></span><span id="library-filters-badge" hidden></span></button>'
    + '<div id="library-filters-pop" hidden></div>'
    + '<div class="library__grid-wrapper"><div class="library__grid"></div></div>';
  document.body.appendChild(container);
  lib._container = container;
  lib._videos = videos;
  lib._videosByPath = new Map(videos.map((v) => [v.path, v]));
  grid = container.querySelector('.library__grid');
  const wrapper = container.querySelector('.library__grid-wrapper');
  Object.defineProperty(wrapper, 'clientHeight', { value: 2000, configurable: true });
  Object.defineProperty(wrapper, 'clientWidth', { value: 1700, configurable: true });
  lib._vsMeasuredRowHeight = 197;
  lib._measureGridColumns = () => 7;
  lib._queueThumbnail = () => {};
  lib._activeTab = 'all';   // the default tab is Matched, which hides these unscripted files
  window.funsync = {};
});
afterEach(() => {
  flush();
  lib._container.remove();
  vi.unstubAllGlobals();
  delete window.funsync;
});

describe('the library\'s Type filter (desktop)', () => {
  it('the Filters have a Type field: All, Videos, Audio', () => {
    lib._buildFiltersPicker();
    const sel = lib._container.querySelector('select[data-filter-select="type"]');
    expect(sel).not.toBeNull();
    expect(sel.closest('label').querySelector('.es-tool__label').textContent).toBe(EN.library.filterType);
    expect([...sel.options].map((o) => [o.value, o.textContent])).toEqual([
      ['all', EN.library.filterAll ?? sel.options[0].textContent], ['video', EN.library.filterTypeVideo], ['audio', EN.library.filterTypeAudio],
    ]);
  });

  it('Audio shows only the audio files; Videos only the rest; All everything', () => {
    lib._typeFilter = 'audio';
    lib._applyFilters();
    flush();
    expect(shown()).toEqual(['Bedtime.MP3', 'Endless Arousal.m4a', 'Silken Strands.mp3', 'Spa.wav']);
    lib._typeFilter = 'video';
    lib._applyFilters();
    flush();
    expect(shown()).toEqual(['1', 'Clip.mkv', 'Scene.mp4']);   // the stream (path stream:example.com/v/1) is not audio
    lib._typeFilter = 'all';
    lib._applyFilters();
    flush();
    expect(shown()).toHaveLength(7);
  });

  it('picking it in the Filters: the chip says Audio, the badge counts it, its X brings everything back', () => {
    lib._buildFiltersPicker();
    const sel = lib._container.querySelector('select[data-filter-select="type"]');
    sel.value = 'audio';
    sel.dispatchEvent(new Event('change'));
    flush();
    expect(shown()).toHaveLength(4);
    expect(chip('type')?.textContent).toContain(EN.library.filterTypeAudio);
    const badge = lib._container.querySelector('#library-filters-badge');
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('1');
    chip('type').querySelector('.filter-chip__close').click();
    flush();
    expect(lib._typeFilter).toBe('all');
    expect(shown()).toHaveLength(7);
    expect(sel.value).toBe('all');                               // the field follows
  });

  it('Clear filters resets it', () => {
    lib._typeFilter = 'audio';
    lib._clearAllFilters();
    expect(lib._typeFilter).toBe('all');
  });

  it('every filter is session-only: Type is never saved', () => {
    const src = fs.readFileSync('renderer/components/library.js', 'utf8');
    expect(src).not.toMatch(/settings\.set\([^)]*[Tt]ype[Ff]ilter/);
  });
});

// Test run 2026-12-18: T1, Type = Audio then Match status = Scripts kept the
// Audio chip and counted it in the badge, though scripts are not filtered by
// type (nor VR, nor any video filter); T3, the count under Audio said
// "1 video".
describe('under Match status = Scripts (T1) and the count line (T3)', () => {
  const badge = () => lib._container.querySelector('#library-filters-badge');
  const field = (key) => lib._container.querySelector(`select[data-filter-select="${key}"]`);
  const pick = (key, value) => { field(key).value = value; field(key).dispatchEvent(new Event('change')); };
  beforeEach(() => {
    lib._scriptItems = () => [];
    lib._allScriptItems = () => [];
    lib._swapFolderTree = () => {};
    lib._settleScriptFolder = () => {};
    lib._renderBreadcrumb = () => {};
    lib._buildFiltersPicker();
  });

  it('Audio and VR, then Scripts: only the Scripts chip, the badge counts 1, the video fields greyed and off', () => {
    pick('type', 'audio');
    pick('vr', 'vr');
    flush();
    expect(badge().textContent).toBe('2');
    lib._switchTab('scripts');
    flush();
    expect(chip('type')).toBeNull();
    expect(chip('vr')).toBeNull();
    expect(chip('tab')).not.toBeNull();
    expect(badge().textContent).toBe('1');
    expect(field('type').disabled).toBe(true);
    expect(field('vr').disabled).toBe(true);
    expect(field('type').closest('.library__filter').classList.contains('library__filter--na')).toBe(true);
    expect(field('tab').disabled).toBe(false);
    expect(lib._container.querySelector('.library__picker-section--tags').hasAttribute('inert')).toBe(true);
  });

  it('the choices are kept: back to All, the Audio chip, its count and the field come back', () => {
    pick('type', 'audio');
    lib._switchTab('scripts');
    lib._switchTab('all');
    flush();
    expect(lib._typeFilter).toBe('audio');
    expect(chip('type')?.textContent).toContain(EN.library.filterTypeAudio);
    expect(badge().textContent).toBe('1');
    expect(field('type').disabled).toBe(false);
    expect(lib._container.querySelector('.library__picker-section--tags').hasAttribute('inert')).toBe(false);
  });

  it('the count key: audio files under Type = Audio, videos otherwise, scripts under Scripts', () => {
    lib._typeFilter = 'audio';
    expect(lib._countKey()).toBe('library.audioCount');
    expect(lib._countKey('Filtered')).toBe('library.audioCountFiltered');
    lib._typeFilter = 'video';
    expect(lib._countKey()).toBe('library.videoCount');
    lib._typeFilter = 'all';
    expect(lib._countKey()).toBe('library.videoCount');
    lib._typeFilter = 'audio';
    lib._activeTab = 'scripts';
    expect(lib._countKey()).toBe('library.scriptCount');
  });

  it('the count line under Audio reads "4 audio files"; one is "1 audio file"', () => {
    const count = document.createElement('span');
    count.className = 'library__video-count';
    lib._container.appendChild(count);
    lib._typeFilter = 'audio';
    lib._applyFilters();
    flush();
    expect(count.textContent).toBe('4 audio files');
    lib._videos = lib._videos.filter((v) => !/\.(mp3|MP3|wav)$/.test(v.path));
    lib._videosByPath = new Map(lib._videos.map((v) => [v.path, v]));
    lib._applyFilters();
    flush();
    expect(count.textContent).toBe('1 audio file');
  });

  it('every language has the audio count lines', () => {
    for (const loc of ['de', 'en', 'es', 'fr', 'ja', 'ko', 'ru', 'zh']) {
      const b = JSON.parse(fs.readFileSync(`renderer/locales/${loc}.json`, 'utf8'));
      expect(b.library.audioCount, loc).toMatch(/\{count, plural/);
      expect(b.library.audioCountFiltered, loc).toContain('{total}');
    }
  });
});

describe('the phone\'s Type filter (the parity rule)', () => {
  const t = (k, p) => {
    const v = k.split('.').reduce((o, s) => o?.[s], EN);
    return typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (_, n) => p?.[n] ?? '') : k;
  };

  it('a Type group in the filter sheet: All, Videos, Audio, translated', () => {
    const html = fs.readFileSync('backend/web-remote/index.html', 'utf8');
    const group = /<div class="sheet__options"[^>]*data-filter="type"[^>]*>([\s\S]*?)<\/div>/.exec(html);
    expect(group).not.toBeNull();
    expect([...group[1].matchAll(/name="type" value="(\w+)"/g)].map((m) => m[1])).toEqual(['all', 'video', 'audio']);
    for (const k of ['typeHeader', 'typeAria', 'typeAll', 'typeVideo', 'typeAudio']) {
      for (const l of ['en', 'de', 'es', 'fr', 'ja', 'ko', 'ru', 'zh']) {
        const j = JSON.parse(fs.readFileSync(`renderer/locales/${l}.json`, 'utf8'));
        expect(typeof j.webRemote.filterSheet[k], `${l} ${k}`).toBe('string');
      }
    }
  });

  it('its chip names the choice, as the sheet does; nothing for All', () => {
    expect(FILTER_DEFAULTS.type).toBe('all');
    expect(chipModel({ type: 'all' }, t)).toEqual([]);
    const [c] = chipModel({ type: 'audio' }, t);
    expect(c.key).toBe('type');
    expect(c.label).toBe(EN.webRemote.filterSheet.typeAudio);
    expect(chipModel({ type: 'video' }, t)[0].label).toBe(EN.webRemote.filterSheet.typeVideo);
  });

  it('the phone filters by the same audio test, counts it in the badge, and keeps it for the session only', () => {
    const app = fs.readFileSync('backend/web-remote/app.js', 'utf8');
    expect(app).toMatch(/if \(uiState\.type === 'audio'\) out = out\.filter\(v => isAudioName\(v\.path \|\| v\.name\)\);/);
    expect(app).toMatch(/else if \(uiState\.type === 'video'\) out = out\.filter\(v => !isAudioName\(v\.path \|\| v\.name\)\);/);
    expect(app).toMatch(/for \(const key of \['tab', 'vr', 'type', 'post', 'tagged', 'speedDevice'\]\)/);
    expect(app).toMatch(/uiState\.type !== 'all'/);
    const save = /function saveFilterState\(\) \{[\s\S]*?\n\}/.exec(app)[0];
    expect(save).not.toMatch(/type/);
  });
});
