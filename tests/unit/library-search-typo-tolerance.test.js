/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Library search: typo tolerance per word instead of "the letters in order
// anywhere" (lr_x3, forum #457 / #460, 2026-11-28). "goon" found
// "CH - Gorgeous Blondes" (GOrgeous blONdes) and other names "almost out of
// nowhere"; Dave wanted the typo forgiveness kept. Now a word matches as
// written, from the start of a word, typed without its spaces, or with a
// typo or two (more letters typed, more typos allowed), and text in quotes
// must appear exactly. Every case runs on the desktop copy AND the phone
// copy (backend/web-remote/library-search.js), which must stay identical.

import { describe, it, expect } from 'vitest';
import { fuzzySearch as desktopSearch } from '../../renderer/js/library-search.js';
import { fuzzySearch as phoneSearch } from '../../backend/web-remote/library-search.js';

const NAMES = [
  'CH - Gorgeous Blondes.mp4',
  'Goon Session 3.mp4',
  'Gooning Marathon.mp4',
  'Good Morning.mp4',
  'Ego On Fire.mp4',
  'Step Mom Visit.mp4',
  'Klixen HJ177b.mp4',
  'Public Agent.mp4',
  'Pubic Hair.mp4',
  'Masturbation Guide.mp4',
];
const ROOT = 'C:/lib';
const videos = NAMES.map((name) => ({ name, path: `${ROOT}/${name}` }));
const stem = (v) => v.name.replace(/\.mp4$/, '');

describe.each([
  ['desktop', desktopSearch],
  ['phone', phoneSearch],
])('%s search', (_side, fuzzySearch) => {
  const find = (q, list = videos) => fuzzySearch(list, q, { pathRoots: [ROOT] }).map(stem);

  it('"goon" finds the names with goon in them, not ones that only hold its letters', () => {
    expect(find('goon')).toEqual(['Goon Session 3', 'Gooning Marathon']);
  });

  it('a short word gets no typo allowance ("goen" finds nothing, "good" is not "goon")', () => {
    expect(find('goen')).toEqual([]);
    expect(find('good')).toEqual(['Good Morning']);
  });

  it('forgives one typo in a word of 5 to 8 letters: missing, extra, wrong or swapped letters', () => {
    for (const q of ['gorgous', 'gorgeouss', 'gorgeaus', 'gorgeuos', 'blnodes']) {
      expect(find(q), q).toEqual(['CH - Gorgeous Blondes']);
    }
    expect(find('lbondes'), 'first two letters swapped').toEqual(['CH - Gorgeous Blondes']);
  });

  it('two typos only from 9 letters on', () => {
    expect(find('mrathn')).toEqual([]);                          // 6 letters, 2 typos
    expect(find('mastrbaton')).toEqual(['Masturbation Guide']);  // 10 letters, 2 typos
    expect(find('mxstxrbxtion')).toEqual([]);                    // 3 typos
  });

  it('the start of a word matches, with a typo too ("gorgu" for "gorgeous")', () => {
    expect(find('gor')).toEqual(['CH - Gorgeous Blondes']);
    expect(find('gorgu')).toEqual(['CH - Gorgeous Blondes']);
  });

  it('a typo must keep the first letter (else "sweet" would find "tweet")', () => {
    const list = [{ name: 'Tweet Storm.mp4', path: `${ROOT}/Tweet Storm.mp4` }];
    expect(find('sweet', list)).toEqual([]);
  });

  it('no typo allowance for a word with a digit: HJ177c is not HJ177b', () => {
    expect(find('hj177c')).toEqual([]);
    expect(find('hj177b')).toEqual(['Klixen HJ177b']);
  });

  it('words typed without their space match ("stepmom", "stepmo"), only from the start of a word', () => {
    expect(find('stepmom')).toEqual(['Step Mom Visit']);
    expect(find('stepmo')).toEqual(['Step Mom Visit']);
    expect(find('goon')).not.toContain('Ego On Fire');
  });

  it('text in quotes must appear exactly as written, in that order', () => {
    expect(find('"gorgeous blondes"')).toEqual(['CH - Gorgeous Blondes']);
    expect(find('"blondes gorgeous"')).toEqual([]);
    expect(find('blondes gorgeous')).toEqual(['CH - Gorgeous Blondes']);
    expect(find('"gorgous"'), 'no typo inside quotes').toEqual([]);
    expect(find('goon "session 3"')).toEqual(['Goon Session 3']);
  });

  it('curly and German quotes work, and an unclosed quote already counts while typing', () => {
    expect(find('\u201Cgorgeous blondes\u201D')).toEqual(['CH - Gorgeous Blondes']);
    expect(find('\u201Egorgeous blondes\u201C')).toEqual(['CH - Gorgeous Blondes']);
    expect(find('"gorgeous bl')).toEqual(['CH - Gorgeous Blondes']);
    expect(find('"gorgeous bx')).toEqual([]);
  });

  // lr_x3, forum #462: "searching for trance should find CH - Psytrancehero 2".
  it('text inside or at the end of a word still matches, quoted too; a typo only from a word start', () => {
    const list = [{ name: 'CH - Psytrancehero 2.mp4', path: `${ROOT}/CH - Psytrancehero 2.mp4` }];
    for (const q of ['trance', 'hero', 'rancehe', '"trance"', 'psytrance hero', 'psytrnce']) {
      expect(find(q, list), q).toEqual(['CH - Psytrancehero 2']);
    }
    expect(find('trnce', list)).toEqual([]);
  });

  it('typing a whole title in quotes still puts that title first', () => {
    expect(find('"Goon Session 3"')[0]).toBe('Goon Session 3');
  });

  it('ranks the word as written above a typo of it ("public" before "pubic")', () => {
    expect(find('public')).toEqual(['Public Agent', 'Pubic Hair']);
  });

  it('ranks a typo in the name above a folder hit, and folders get no typo allowance', () => {
    const list = [
      { name: 'clip.mp4', path: `${ROOT}/Teacher/clip.mp4` },
      { name: 'Techer Night.mp4', path: `${ROOT}/Techer Night.mp4` },
      { name: 'Teacher Day.mp4', path: `${ROOT}/Teacher Day.mp4` },
    ];
    expect(find('teacher', list)).toEqual(['Teacher Day', 'Techer Night', 'clip']);
    expect(find('teachr', list)).toEqual(['Teacher Day']);  // the folder "Teacher" is not loosened
  });

  it('playlists, categories and collections get no typo allowance either', () => {
    const list = [{ name: 'clip.mp4', path: `${ROOT}/clip.mp4` }];
    const contextMap = new Map([[`${ROOT}/clip.mp4`, ['Gorgeous Picks']]]);
    const hit = (q) => fuzzySearch(list, q, { pathRoots: [ROOT], contextMap }).length;
    expect(hit('gorgeous')).toBe(1);
    expect(hit('gorgous')).toBe(0);
  });
});

describe('desktop and phone give the same results', () => {
  const queries = ['goon', 'gorgous blndes', 'gor', 'public', 'stepmom', '"goon"', 'goon "session 3"',
    'hj177', 'masturbaton', 'mom', 'on', '\u201Cego on\u201D', '"', ''];
  it.each(queries)('%j', (q) => {
    const opts = { pathRoots: [ROOT] };
    expect(phoneSearch(videos, q, opts).map(stem)).toEqual(desktopSearch(videos, q, opts).map(stem));
  });
});
