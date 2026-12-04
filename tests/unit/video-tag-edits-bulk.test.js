/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Forum #486 (ZeroScripts; Dave 2026-12-04): add or remove a tag on many
// videos at once. video-tag-edits.js planBulk* run the one-video planners on
// each path and gather ONE write per map and one Undo for all of them.
import { describe, it, expect, vi } from 'vitest';
import {
  USER_TAGS_KEY, HIDDEN_TAGS_KEY, planBulk, planBulkAddTag, planBulkRemoveTag, planBulkUndo, planAddTag, applyWrites,
} from '../../renderer/js/video-tag-edits.js';

const A = 'C:/Lib/a.mp4';
const B = 'C:/Lib/b.mp4';
const C = 'C:/Lib/c.mp4';

function store(initial) {
  const data = structuredClone(initial);
  const set = vi.fn((k, v) => { data[k] = v; });
  return { data, set, get: (k) => data[k], state: () => ({ userTags: data[USER_TAGS_KEY], hiddenTags: data[HIDDEN_TAGS_KEY] }) };
}

describe('planBulkAddTag', () => {
  it('adds to every video as typed, one write per map, the count of videos changed', () => {
    const s = store({ [USER_TAGS_KEY]: { [A]: ['pov'] }, [HIDDEN_TAGS_KEY]: {} });
    const plan = planBulkAddTag(s.state(), [A, B, C], 'Cosplay');
    expect(plan.ok).toBe(true);
    expect(plan.count).toBe(3);
    expect(plan.writes.map((w) => w.key)).toEqual([USER_TAGS_KEY]);
    applyWrites(s, plan);
    expect(s.set).toHaveBeenCalledTimes(1);
    expect(s.data[USER_TAGS_KEY]).toEqual({ [A]: ['pov', 'Cosplay'], [B]: ['Cosplay'], [C]: ['Cosplay'] });
  });

  it('a video that already has your copy is left alone; one it was hidden on shows it again', () => {
    const s = store({ [USER_TAGS_KEY]: { [A]: ['cosplay'] }, [HIDDEN_TAGS_KEY]: { [B]: ['content:cosplay', 'content:pov'] } });
    const plan = planBulkAddTag(s.state(), [A, B], 'cosplay');
    expect(plan.count).toBe(1);
    applyWrites(s, plan);
    expect(s.data[USER_TAGS_KEY]).toEqual({ [A]: ['cosplay'], [B]: ['cosplay'] });
    expect(s.data[HIDDEN_TAGS_KEY]).toEqual({ [B]: ['content:pov'] });
  });

  it('nothing to do: ok, unchanged, no writes, no undo', () => {
    const s = store({ [USER_TAGS_KEY]: { [A]: ['pov'] } });
    const plan = planBulkAddTag(s.state(), [A, A], 'pov');
    expect(plan).toMatchObject({ ok: true, changed: false, writes: [], undo: null, count: 0 });
  });

  it('an empty or over-long tag is refused for all; a damaged map refuses the whole plan', () => {
    expect(planBulkAddTag({}, [A], '   ')).toMatchObject({ ok: false, reason: 'empty' });
    expect(planBulkAddTag({}, [A], 'x'.repeat(201))).toMatchObject({ ok: false, reason: 'too-long' });
    expect(planBulkAddTag({ userTags: ['not', 'a', 'map'] }, [A], 'pov')).toMatchObject({ ok: false, reason: 'bad-store', writes: [] });
  });

  it('one video\u2019s damaged entry is skipped and never written over; the rest are tagged', () => {
    const s = store({ [USER_TAGS_KEY]: { [A]: 'damaged', [B]: [] } });
    const plan = planBulkAddTag(s.state(), [A, B], 'pov');
    expect(plan).toMatchObject({ ok: true, count: 1, skipped: 1 });
    applyWrites(s, plan);
    expect(s.data[USER_TAGS_KEY]).toEqual({ [A]: 'damaged', [B]: ['pov'] });
  });

  it('the same as the one-video planner run path by path', () => {
    const initial = { userTags: { [A]: ['pov'] }, hiddenTags: { [B]: ['content:solo'] } };
    let state = structuredClone(initial);
    for (const p of [A, B, C]) {
      const one = planAddTag(state, p, 'solo');
      for (const w of one.writes) state = { ...state, [w.key === USER_TAGS_KEY ? 'userTags' : 'hiddenTags']: w.value };
    }
    const bulk = planBulk(structuredClone(initial), [A, B, C], (s, p) => planAddTag(s, p, 'solo'));
    const after = { ...initial };
    for (const w of bulk.writes) after[w.key === USER_TAGS_KEY ? 'userTags' : 'hiddenTags'] = w.value;
    expect(after).toEqual(state);
  });
});

describe('planBulkRemoveTag', () => {
  it('your copy goes; where another source still gives the tag, it is hidden on that video', () => {
    const s = store({ [USER_TAGS_KEY]: { [A]: ['pov', 'solo'], [B]: ['pov'] }, [HIDDEN_TAGS_KEY]: {} });
    // C's post (EroScripts) gives "pov" too.
    const ctxFor = (path) => (path === C ? { sources: { eroscripts: { [C]: { tags: ['pov'], topicId: 9 } } } } : { sources: {} });
    const plan = planBulkRemoveTag(s.state(), [A, B, C], 'content:pov', { ctxFor });
    expect(plan.count).toBe(3);
    applyWrites(s, plan);
    expect(s.data[USER_TAGS_KEY]).toEqual({ [A]: ['solo'] });
    expect(s.data[HIDDEN_TAGS_KEY]).toEqual({ [C]: ['content:pov'] });
  });
});

describe('planBulkUndo', () => {
  it('puts every video back exactly, in one write per map', () => {
    const initial = { [USER_TAGS_KEY]: { [A]: ['pov'] }, [HIDDEN_TAGS_KEY]: { [B]: ['content:cosplay'] } };
    const s = store(initial);
    const plan = planBulkAddTag(s.state(), [A, B, C], 'cosplay');
    applyWrites(s, plan);
    const back = planBulkUndo(s.state(), plan.undo);
    expect(back).toMatchObject({ ok: true, exact: true, changed: true });
    expect(back.writes).toHaveLength(2);
    applyWrites(s, back);
    expect(s.data).toEqual(initial);
  });

  it('a list changed since: only this edit is reversed, and it says not exact', () => {
    const s = store({ [USER_TAGS_KEY]: {} });
    const plan = planBulkAddTag(s.state(), [A, B], 'cosplay');
    applyWrites(s, plan);
    s.data[USER_TAGS_KEY] = { ...s.data[USER_TAGS_KEY], [A]: ['cosplay', 'later'] };
    const back = planBulkUndo(s.state(), plan.undo);
    expect(back.exact).toBe(false);
    applyWrites(s, back);
    expect(s.data[USER_TAGS_KEY]).toEqual({ [A]: ['later'] });
  });

  it('no undo: refused', () => {
    expect(planBulkUndo({}, null)).toMatchObject({ ok: false, reason: 'no-undo' });
  });
});
