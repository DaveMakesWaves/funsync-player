/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Forum #486 (ZeroScripts: "A tag manager: rename, merge and alias tags, and
// treat a creator's handles as one"; Dave 2026-12-04). The writers are
// read-time rules in tagSettings; asserted is what effectiveTags then gives.
import { describe, it, expect } from 'vitest';
import { effectiveTags, compileTagRules } from '../../renderer/js/video-tags.js';
import {
  planRenameTag, planMergeTag, planRemoveAlias, planHideEverywhere, planShowEverywhere, planMoveTag,
  undoTagSettings, readTagSettings, aliasFromOf, typedFormOf, MOVABLE_FACETS,
} from '../../renderer/js/tag-manager-edits.js';

const V = 'C:/Lib/v.mp4';
const W = 'C:/Lib/w.mp4';
const SOURCES = {
  user: { [V]: ['pov', 'the handy', 'creator:slibo'], [W]: ['creator:Slibowitz', 'cosplay'] },
  eroscripts: { [V]: { tags: ['pov', 'blowjob'], topicId: 1 } },
};
const tagsOf = (path, settings) => effectiveTags(path, SOURCES, {
  rules: compileTagRules(readTagSettings(settings)),
  hiddenEverywhere: readTagSettings(settings).hidden,
});
const keysOf = (path, settings) => tagsOf(path, settings).map((t) => t.key);
const tagOn = (path, key, settings = {}) => tagsOf(path, settings).find((t) => t.key === key);

describe('rename', () => {
  it('a content tag reads as the new text from every source (yours and the post)', () => {
    const pov = tagOn(V, 'content:pov');
    const plan = planRenameTag({}, pov, 'Point of view');
    expect(plan.changed).toBe(true);
    expect(plan.value.aliases).toEqual({ pov: 'Point of view' });
    const renamed = tagOn(V, 'content:point-of-view', plan.value);
    // The name as typed, from every source (it was lower case for a source
    // other than yours until the manual test of 2026-12-04).
    expect(renamed.label).toBe('Point of view');
    expect(renamed.sources).toEqual(['user', 'eroscripts']);
    expect(keysOf(V, plan.value)).not.toContain('content:pov');
  });

  it('a device tag keeps its group; renaming again re-points the alias (no chain)', () => {
    const handy = tagOn(V, 'device:the-handy');
    const first = planRenameTag({}, handy, 'Handy');
    expect(first.value.aliases).toEqual({ 'device:the-handy': 'device:Handy' });
    expect(keysOf(V, first.value)).toContain('device:handy');
    const again = planRenameTag(first.value, tagOn(V, 'device:handy', first.value), 'The Handy device', compileTagRules(first.value));
    expect(again.value.aliases['device:the-handy']).toBe('device:The Handy device');
    expect(keysOf(V, again.value)).toContain('device:the-handy-device');
  });

  // Found in the manual pass (2026-12-04): the whitespace rule had lost its
  // backslash and turned every run of s into a space ('Cosplay outfits' was
  // saved as 'Co play outfit'). No test text had an s.
  // Manual test 2026-12-04: "pov" renamed "POV" showed "pov" (an alias maps
  // keys, which are lower case); back to "pov" left "pov" reads as "pov".
  it('a rename that changes only the case shows, and back to the plain form leaves no alias', () => {
    const upper = planRenameTag({}, tagOn(V, 'content:pov'), 'POV');
    expect(upper.value.aliases).toEqual({ pov: 'POV' });
    expect(tagOn(V, 'content:pov', upper.value).label).toBe('POV');
    const back = planRenameTag(upper.value, tagOn(V, 'content:pov', upper.value), 'pov', compileTagRules(upper.value));
    expect(back.changed).toBe(true);
    expect(back.value.aliases).toEqual({});
    expect(back.undo.aliases).toEqual({ pov: 'POV' });
    expect(tagOn(V, 'content:pov', back.value).label).toBe('pov');
  });

  it('keeps every letter: only runs of whitespace fold to one space', () => {
    const plan = planRenameTag({}, tagOn(W, 'content:cosplay'), '  Cosplay   outfits ');
    expect(plan.value.aliases).toEqual({ cosplay: 'Cosplay outfits' });
    expect(keysOf(W, plan.value)).toContain('content:cosplay-outfits');
  });

  it('empty, too long, or already its name: nothing', () => {
    const pov = tagOn(V, 'content:pov');
    expect(planRenameTag({}, pov, '  ')).toMatchObject({ ok: false, reason: 'empty' });
    expect(planRenameTag({}, pov, 'x'.repeat(201))).toMatchObject({ ok: false, reason: 'too-long' });
    expect(planRenameTag({}, pov, 'pov')).toMatchObject({ ok: true, changed: false });
  });
});

describe('merge', () => {
  it('two handles of one creator become one', () => {
    const slibo = tagOn(V, 'creator:slibo');
    const slibowitz = tagOn(W, 'creator:slibowitz');
    const plan = planMergeTag({}, slibo, slibowitz);
    expect(plan.value.aliases).toEqual({ 'creator:slibo': 'creator:Slibowitz' });
    expect(keysOf(V, plan.value)).toContain('creator:slibowitz');
    expect(keysOf(V, plan.value)).not.toContain('creator:slibo');
  });

  it('a content tag into another: one key', () => {
    const plan = planMergeTag({}, tagOn(V, 'content:blowjob'), tagOn(W, 'content:cosplay'));
    expect(keysOf(V, plan.value)).toContain('content:cosplay');
    expect(keysOf(V, plan.value)).not.toContain('content:blowjob');
  });

  it('into itself: refused', () => {
    const pov = tagOn(V, 'content:pov');
    expect(planMergeTag({}, pov, pov)).toMatchObject({ ok: false, reason: 'same' });
  });
});

describe('hide everywhere, move to a group, take a rename off', () => {
  it('hidden everywhere: gone from the post\u2019s tags; yours still show (the rule effectiveTags keeps)', () => {
    const plan = planHideEverywhere({}, 'content:blowjob');
    expect(keysOf(V, plan.value)).not.toContain('content:blowjob');
    const back = planShowEverywhere(plan.value, 'content:blowjob');
    expect(keysOf(V, back.value)).toContain('content:blowjob');
    expect(planHideEverywhere(plan.value, 'content:blowjob').changed).toBe(false);
  });

  it('a content tag moves to another group; a name never moves', () => {
    const plan = planMoveTag({}, tagOn(W, 'content:cosplay'), 'display');
    expect(keysOf(W, plan.value)).toContain('display:cosplay');
    expect(planMoveTag({}, tagOn(W, 'creator:slibowitz'), 'content')).toMatchObject({ ok: false, reason: 'not-movable' });
    expect(MOVABLE_FACETS).not.toContain('creator');
  });

  it('a rename taken off reads as before', () => {
    const renamed = planRenameTag({}, tagOn(V, 'content:pov'), 'Point of view');
    const off = planRemoveAlias(renamed.value, 'pov');
    expect(keysOf(V, off.value)).toContain('content:pov');
  });
});

describe('undo', () => {
  it('puts the touched entries back exactly; what changed elsewhere since stays', () => {
    const start = { aliases: { bj: 'blowjob' }, hidden: [], facetOverrides: {}, extra: 'kept' };
    const plan = planRenameTag(start, tagOn(V, 'content:pov'), 'Point of view');
    const later = { ...plan.value, hidden: ['content:solo'] };
    const back = undoTagSettings(later, plan.undo);
    expect(back.value.aliases).toEqual({ bj: 'blowjob' });
    expect(back.value.hidden).toEqual(['content:solo']);
    expect(back.value.extra).toBe('kept');
    const hide = planHideEverywhere(start, 'content:pov');
    expect(undoTagSettings(hide.value, hide.undo).value.hidden).toEqual([]);
  });

  it('helpers: a content tag renames by its bare text, others by key; the typed form keeps the group', () => {
    expect(aliasFromOf({ key: 'content:pov' })).toBe('pov');
    expect(aliasFromOf({ key: 'device:the-handy' })).toBe('device:the-handy');
    expect(typedFormOf({ facet: 'device', label: 'the handy' })).toBe('device:the handy');
    expect(typedFormOf({ facet: 'content', label: 'pov' })).toBe('pov');
  });
});
