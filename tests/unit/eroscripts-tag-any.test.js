/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Xai 5a (Discord, 2026-12-04; 2026-12-10): the EroScripts tab's "With these
// tags": All (every one, as before) or Any (one is enough). Video / Length /
// Device stay required. The forum's list is asked for "any of these" when
// only your own tags are set; beside a choice the choices are asked and your
// tags checked on the results (the forum cannot mix the two); a search adds
// `tags:a,b` (the forum's own "any").
import { describe, it, expect } from 'vitest';
import { normalizeFilters, matchesFilters, requestTags, decorateQuery, passesLatest } from '../../renderer/js/eroscripts-browse.js';

const topic = (...tags) => ({ tags });

describe('All / Any for your own tags', () => {
  it('All is the default (not stored) and what an old saved filter reads as', () => {
    expect(normalizeFilters({ tags: ['pov'] }).tagMode).toBeUndefined();
    expect(normalizeFilters({ tags: ['pov'], tagMode: 'sideways' }).tagMode).toBeUndefined();
    expect(normalizeFilters({ tags: ['pov'], tagMode: 'any' }).tagMode).toBe('any');
  });

  it('matching: All needs every tag; Any one of them; a choice stays required either way; hidden still hides', () => {
    const all = { tags: ['pov', 'tentacle'] };
    const any = { tags: ['pov', 'tentacle'], tagMode: 'any' };
    expect(matchesFilters(topic('pov'), all)).toBe(false);
    expect(matchesFilters(topic('pov', 'tentacle'), all)).toBe(true);
    expect(matchesFilters(topic('pov'), any)).toBe(true);
    expect(matchesFilters(topic('tentacle'), any)).toBe(true);
    expect(matchesFilters(topic('other'), any)).toBe(false);
    const anyVr = { ...any, video: 'vr' };
    expect(matchesFilters(topic('pov'), anyVr)).toBe(false);            // VR is required
    expect(matchesFilters(topic('vr', 'tentacle'), anyVr)).toBe(true);
    expect(matchesFilters(topic('vr', 'pov', 'pmv'), { ...anyVr, hide: ['pmv'] })).toBe(false);
  });

  it('the forum list: Any alone asks for any of them; beside a choice, the choice; All every tag', () => {
    expect(requestTags({ tags: ['pov', 'tentacle'], tagMode: 'any' })).toEqual({ tags: ['pov', 'tentacle'], anyTags: true });
    expect(requestTags({ tags: ['pov', 'tentacle'], tagMode: 'any', video: 'vr' })).toEqual({ tags: ['vr'], anyTags: false });
    expect(requestTags({ tags: ['pov', 'tentacle'] })).toEqual({ tags: ['pov', 'tentacle'], anyTags: false });
    expect(requestTags({ tags: ['pov'], tagMode: 'any' })).toEqual({ tags: ['pov'], anyTags: false });   // one tag: nothing to combine
  });

  it('the Latest list checks what the forum was not asked: your tags when Any sits beside a choice', () => {
    const anyVr = { tags: ['pov', 'tentacle'], tagMode: 'any', video: 'vr' };
    expect(passesLatest(topic('vr', 'other'), anyVr)).toBe(false);      // the manual check's bug: shown before
    expect(passesLatest(topic('vr', 'tentacle'), anyVr)).toBe(true);
    // All, or Any alone: the forum did the tags; only hidden ones are checked.
    expect(passesLatest(topic('other'), { tags: ['pov', 'tentacle'] })).toBe(true);
    expect(passesLatest(topic('other'), { tags: ['pov', 'tentacle'], tagMode: 'any' })).toBe(true);
    expect(passesLatest(topic('pov', 'pmv'), { tags: ['pov', 'tentacle'], tagMode: 'any', hide: ['pmv'] })).toBe(false);
  });

  it('a search: Any alone adds tags:a,b; otherwise the first tag, as before', () => {
    expect(decorateQuery('goth', { filters: { tags: ['tentacle', 'pmv'], tagMode: 'any' } })).toBe('goth tags:tentacle,pmv');
    expect(decorateQuery('goth', { filters: { tags: ['tentacle', 'pmv'] } })).toBe('goth tags:tentacle');
    expect(decorateQuery('goth', { filters: { tags: ['tentacle', 'pmv'], tagMode: 'any', video: 'vr' } })).toBe('goth tags:vr');
  });
});
