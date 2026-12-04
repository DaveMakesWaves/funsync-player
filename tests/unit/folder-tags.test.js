/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Forum #486 (ZeroScripts: "Automatic tags from names, such as [Artist] in a
// folder name"; Dave 2026-12-04: "Both, two switches"). renderer/js/folder-tags.js
// and its place in the tag index (the "Folder names" source).
import { describe, it, expect } from 'vitest';
import {
  folderTagsOf, folderTagMap, folderTagOptions, folderTagsOn, sourceRootsOf, foldersBelowSource,
  MAX_FOLDER_TAGS,
} from '../../renderer/js/folder-tags.js';
import {
  buildLibraryTagIndex, LibraryTagIndex, applyTagFilter, emptyTagFilter, SOURCE_FACET,
} from '../../renderer/js/library-tag-filter.js';
import { buildRemoteTagSlice } from '../../renderer/js/remote-tag-slice.js';

const ROOT = 'C:\\Lib';
const ROOTS = sourceRootsOf([{ path: ROOT, enabled: true }]);
const BOTH = { brackets: true, folders: true };

describe('which text becomes a tag', () => {
  const clip = 'C:\\Lib\\Scripts\\[Slibowitz] Best of [VR]\\clip.mp4';

  it('brackets: each [bracketed] text of the folders below the source', () => {
    expect(folderTagsOf(clip, ROOTS, { brackets: true })).toEqual(['Slibowitz', 'VR']);
  });

  it('folders: each whole folder name below the source', () => {
    expect(folderTagsOf(clip, ROOTS, { folders: true })).toEqual(['Scripts', '[Slibowitz] Best of [VR]']);
  });

  it('both, in path order, each once ignoring case; the source and the file name never', () => {
    expect(folderTagsOf('C:\\Lib\\vr\\[VR] Pack\\[vr]\\VR clip [Hot].mp4', ROOTS, BOTH))
      .toEqual(['vr', '[VR] Pack', '[vr]']);
    expect(folderTagsOf('C:\\Lib\\clip.mp4', ROOTS, BOTH)).toEqual([]);
  });

  it('both switches off (the default): nothing', () => {
    expect(folderTagsOf(clip, ROOTS, {})).toEqual([]);
    expect(folderTagsOf(clip, ROOTS, undefined)).toEqual([]);
    expect(folderTagOptions({ brackets: 'yes', folders: 1 })).toEqual({ brackets: false, folders: false });
    expect(folderTagsOn({ folders: true })).toBe(true);
    expect(folderTagsOn(null)).toBe(false);
  });

  it('a video under no enabled source gets none; the deepest source wins', () => {
    expect(folderTagsOf('D:\\Other\\Pack\\clip.mp4', ROOTS, BOTH)).toEqual([]);
    expect(folderTagsOf('C:\\Library\\Pack\\clip.mp4', ROOTS, BOTH)).toEqual([]); // "C:\Lib" is not a parent of "C:\Library"
    const roots = sourceRootsOf([{ path: 'C:\\Lib' }, { path: 'C:\\Lib\\Studio', enabled: true }, { path: 'C:\\Lib\\Off', enabled: false }]);
    expect(folderTagsOf('C:\\Lib\\Studio\\Set A\\clip.mp4', roots, { folders: true })).toEqual(['Set A']);
    expect(folderTagsOf('C:\\Lib\\Off\\Set B\\clip.mp4', roots, { folders: true })).toEqual(['Off', 'Set B']);
  });

  it('separators and case of the source do not matter; the folder keeps its own spelling', () => {
    expect(folderTagsOf('c:/lib/Mixed/clip.mp4', ROOTS, { folders: true })).toEqual(['Mixed']);
    expect(foldersBelowSource('/home/me/Videos/Pack/Sub/clip.mp4', ['/home/me/Videos/'])).toEqual(['Pack', 'Sub']);
    expect(folderTagsOf('C:\\İstanbul\\Pack\\clip.mp4', ['C:\\İstanbul'], { folders: true })).toEqual(['Pack']);
  });

  it('empty brackets, over-long names and broken text give nothing; at most MAX_FOLDER_TAGS', () => {
    expect(folderTagsOf('C:\\Lib\\[ ]\\[]\\clip.mp4', ROOTS, { brackets: true })).toEqual([]);
    expect(folderTagsOf(`C:\\Lib\\${'x'.repeat(201)}\\clip.mp4`, ROOTS, { folders: true })).toEqual([]);
    expect(folderTagsOf('C:\\Lib\\bad\uD800\\clip.mp4', ROOTS, { folders: true })).toEqual([]);
    const deep = Array.from({ length: 80 }, (_, i) => `F${i}`).join('\\');
    expect(folderTagsOf(`C:\\Lib\\${deep}\\clip.mp4`, ROOTS, { folders: true })).toHaveLength(MAX_FOLDER_TAGS);
  });

  it('folderTagMap: only videos that get a tag; nothing at all while off', () => {
    const videos = [{ path: clip }, { path: 'C:\\Lib\\loose.mp4' }];
    expect(folderTagMap(videos, [{ path: ROOT }], { brackets: true })).toEqual({ [clip]: ['Slibowitz', 'VR'] });
    expect(folderTagMap(videos, [{ path: ROOT }], {})).toEqual({});
  });
});

describe('the "Folder names" source in the index, the filter and the phone', () => {
  const A = 'C:\\Lib\\[Slibowitz] Pack\\a.mp4';
  const B = 'C:\\Lib\\the handy\\b.mp4';
  const C = 'C:\\Lib\\c.mp4';
  const VIDEOS = [{ path: A }, { path: B }, { path: C }];
  const store = (folderTags, extra = {}) => ({
    'library.sources': [{ id: 's', name: 'Lib', path: ROOT, enabled: true }],
    'library.folderTags': folderTags,
    'library.tagSettings': { aliases: {}, hidden: [], facetOverrides: {} },
    ...extra,
  });
  const META = Object.freeze({});
  const memoOf = (data) => new LibraryTagIndex({ settings: () => ({ get: (k) => data[k] }), videos: () => VIDEOS, scriptMeta: () => META });

  it('off: no folder tags anywhere (today exactly)', () => {
    const { index, sourceCounts } = memoOf(store({ brackets: false, folders: false })).get();
    expect(index.size).toBe(0);
    expect(sourceCounts.folder).toBe(0);
  });

  it('on: the tags carry the source "folder", take the facet table and count in "Tags from"', () => {
    const { index, sourceCounts } = memoOf(store(BOTH)).get();
    const keysOf = (p) => (index.get(p) || []).map((t) => `${t.key}<${t.sources.join(',')}>`);
    expect(keysOf(A)).toEqual(expect.arrayContaining(['content:slibowitz<folder>']));
    // "the handy" is a known device tag (the bundled table), wherever it comes from.
    expect(keysOf(B)).toEqual(['device:the-handy<folder>']);
    expect(index.has(C)).toBe(false);
    expect(sourceCounts.folder).toBe(2);
    expect(SOURCE_FACET).toContain('folder');
  });

  it('the filter finds them, Tags from: Folder names included', () => {
    const { index } = memoOf(store({ brackets: true })).get();
    const run = (state) => applyTagFilter(VIDEOS, { ...emptyTagFilter(), ...state }, { index }).map((v) => v.path);
    expect(run({ include: ['content:slibowitz'] })).toEqual([A]);
    expect(run({ sources: ['folder'] })).toEqual([A]);
  });

  it('a hide applies to a folder tag like any other', () => {
    const { index } = memoOf(store(BOTH, { 'library.hiddenTags': { [B]: ['device:the-handy'] } })).get();
    expect(index.has(B)).toBe(false);
  });

  it('a switch turned on rebuilds the index; the same settings reuse it', () => {
    const data = store({ brackets: false, folders: false });
    const memo = memoOf(data);
    const first = memo.get();
    expect(memo.get()).toBe(first);
    data['library.folderTags'] = { brackets: false, folders: true };
    const second = memo.get();
    expect(second).not.toBe(first);
    expect(second.index.size).toBe(2);
  });

  it('the phone\u2019s slice built without the library\u2019s index has them too', () => {
    const slice = buildRemoteTagSlice(VIDEOS, { folderTags: BOTH, sources: [{ path: ROOT }], tagSettings: {} });
    expect(Object.keys(slice).sort()).toEqual([A, B].sort());
    expect(slice[B].map((t) => t.key)).toEqual(['device:the-handy']);
    expect(buildRemoteTagSlice(VIDEOS, { sources: [{ path: ROOT }] })).toEqual({});
  });

  it('buildLibraryTagIndex with no folder map: unchanged', () => {
    expect(buildLibraryTagIndex({ videos: VIDEOS }).index.size).toBe(0);
  });
});
