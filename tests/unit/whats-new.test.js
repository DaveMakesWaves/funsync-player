/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// What's new after an update: which news is shown (renderer/js/whats-new.js,
// notes/features/SCOPE-whats-new.md).
import { describe, it, expect } from 'vitest';
import { newsSince, latestNews, MAX_HIGHLIGHTS } from '../../renderer/js/whats-new.js';

const hl = (...ids) => ids.map((id) => ({ id }));
const ids = (items) => items.map((i) => i.id);
const shown = (news) => news.releases.map((r) => [r.version, ids(r.highlights)]);

// Out of order on purpose: the list's order must not matter.
const ENTRIES = [
  { version: '0.9.2', highlights: hl('old') },
  { version: '0.12.0', highlights: hl('c1', 'c2'), changed: [{ id: 'everyone' }, { id: 'moved', migration: 'm1' }] },
  { version: '0.10.0', highlights: hl('b1') },
  { version: '0.12.1', quiet: true },
  { version: '0.13.0', highlights: hl('future') },
];
const since = (version, lastSeen, more = {}) => newsSince({ entries: ENTRIES, version, lastSeen, platform: 'win32', ...more });

describe('which releases', () => {
  it('a normal update: that release only', () => {
    const news = since('0.12.0', '0.11.0');
    expect(news.version).toBe('0.12.0');
    expect(shown(news)).toEqual([['0.12.0', ['c1', 'c2']]]);
  });

  it('skipped versions: every one after the last seen, newest first, none from the future', () => {
    expect(shown(since('0.12.0', '0.9.2'))).toEqual([['0.12.0', ['c1', 'c2']], ['0.10.0', ['b1']]]);
  });

  it('last version not known: this exact version only, never the history', () => {
    expect(shown(since('0.12.0', null))).toEqual([['0.12.0', ['c1', 'c2']]]);
    expect(since('0.11.0', null)).toBeNull();
    expect(since('0.12.1', null)).toBeNull();
  });

  it('a quiet release shows nothing, but not-yet-seen news before it still shows', () => {
    expect(since('0.12.1', '0.12.0')).toBeNull();
    expect(shown(since('0.12.1', '0.11.0'))).toEqual([['0.12.0', ['c1', 'c2']]]);
  });

  it('the same version, an older one, no entries or a version it cannot read: nothing', () => {
    expect(since('0.12.0', '0.12.0')).toBeNull();
    expect(since('0.10.0', '0.12.0')).toBeNull();
    expect(since('dev', '0.10.0')).toBeNull();
    expect(newsSince({ entries: [], version: '0.12.0', lastSeen: '0.1.0' })).toBeNull();
  });

  it('a pre-release shows its version\'s news', () => {
    expect(shown(since('0.12.0-experimental.0', '0.11.0'))).toEqual([['0.12.0', ['c1', 'c2']]]);
  });
});

describe('which items', () => {
  it('a migration\'s change only where it changed something; the rest for everyone', () => {
    expect(ids(since('0.12.0', '0.11.0').changed)).toEqual(['everyone']);
    expect(ids(since('0.12.0', '0.11.0', { changed: ['m1'] }).changed)).toEqual(['everyone', 'moved']);
  });

  it('only this platform\'s, and nothing at all when none are', () => {
    const entries = [{
      version: '1.0.0',
      highlights: [{ id: 'win', platforms: ['win32'] }],
      changed: [{ id: 'lin', platforms: ['linux'] }],
    }];
    const on = (platform) => newsSince({ entries, version: '1.0.0', platform });
    expect(shown(on('win32'))).toEqual([['1.0.0', ['win']]]);
    expect(on('win32').changed).toEqual([]);
    expect(ids(on('linux').changed)).toEqual(['lin']);
    expect(on('darwin')).toBeNull();
  });

  it(`at most ${MAX_HIGHLIGHTS} highlights, newest first; every change is kept`, () => {
    const entries = [
      { version: '1.1.0', highlights: hl('a1', 'a2', 'a3', 'a4', 'a5', 'a6'), changed: hl('x') },
      { version: '1.0.0', highlights: hl('b1', 'b2', 'b3'), changed: hl('y') },
      { version: '0.9.0', highlights: hl('c1'), changed: hl('z') },
    ];
    const news = newsSince({ entries, version: '1.1.0', lastSeen: '0.1.0' });
    expect(shown(news)).toEqual([['1.1.0', ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']], ['1.0.0', ['b1', 'b2']]]);
    expect(ids(news.changed)).toEqual(['x', 'y', 'z']);
  });

  it('the same item in two releases is listed once, under the newer', () => {
    const entries = [
      { version: '1.1.0', highlights: hl('same') },
      { version: '1.0.0', highlights: hl('same', 'own') },
    ];
    expect(shown(newsSince({ entries, version: '1.1.0', lastSeen: '0.1.0' })))
      .toEqual([['1.1.0', ['same']], ['1.0.0', ['own']]]);
  });
});

describe('the release notes link', () => {
  const LIST = 'https://github.com/DaveMakesWaves/funsync-player/releases';

  it('one release: its own page', () => {
    expect(since('0.12.0', '0.11.0').notes).toEqual({ all: false, url: `${LIST}/tag/v0.12.0` });
  });

  it('several, more than fit, or a pre-release (no page yet): the list', () => {
    expect(since('0.12.0', '0.9.2').notes).toEqual({ all: true, url: LIST });
    expect(since('0.12.0-experimental.0', '0.11.0').notes).toEqual({ all: true, url: LIST });
    const many = [{ version: '1.0.0', highlights: hl(...'abcdefghi') }];
    expect(newsSince({ entries: many, version: '1.0.0' }).notes).toEqual({ all: true, url: LIST });
  });
});

describe('Settings > Help', () => {
  const latest = (version, entries = ENTRIES) => latestNews({ entries, version, platform: 'win32' });

  it('the newest release up to this one that has news, whatever was seen', () => {
    expect(shown(latest('0.12.0'))).toEqual([['0.12.0', ['c1', 'c2']]]);
    expect(shown(latest('0.12.1'))).toEqual([['0.12.0', ['c1', 'c2']]]);
    expect(shown(latest('0.11.0'))).toEqual([['0.10.0', ['b1']]]);
  });

  it('only changes that apply to everyone', () => {
    expect(ids(latest('0.12.0').changed)).toEqual(['everyone']);
  });

  it('nothing to show: null', () => {
    expect(latest('0.1.0')).toBeNull();
    expect(latest('0.12.0', [])).toBeNull();
    expect(latest(undefined)).toBeNull();
  });
});
