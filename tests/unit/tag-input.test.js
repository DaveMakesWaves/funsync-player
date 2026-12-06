/**
 * @vitest-environment jsdom
 *
 * The tag box (Dave, 2026-11-22: "adding a comma afterward doesn't turn that
 * word tag into a block ... like it would when tagging generally anything
 * online").
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';

const { _setBundlesForTests } = await import('../../renderer/js/i18n.js');
const { TagInput, toTag, rankSuggestions } = await import('../../renderer/components/tag-input.js');
const EN = JSON.parse(fs.readFileSync('renderer/locales/en.json', 'utf8'));

beforeEach(() => {
  _setBundlesForTests('en', EN, EN);
  document.body.innerHTML = '';
});

const chips = (ti) => [...ti.el.querySelectorAll('.es-taginput__chip')].map((c) => c.dataset.tag);
const type = (ti, text) => { ti.input.value = text; ti.input.dispatchEvent(new Event('input')); };
const key = (ti, k) => ti.input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

describe('tag words', () => {
  it('a word as a forum tag slug', () => {
    expect(toTag(' #Tentacle ')).toBe('tentacle');
    expect(toTag('big tits')).toBe('big-tits');
    expect(toTag('no!')).toBe('');
  });
  it('suggestions: starting with it first, then containing it; none already chosen', () => {
    expect(rankSuggestions('vr', ['non-vr', 'vr', 'vrchat', 'jav-vr', 'vr'], ['vrchat'])).toEqual(['vr', 'non-vr', 'jav-vr']);
  });
});

describe('the box', () => {
  it('a comma, Enter or Tab makes a chip; Backspace on an empty box takes the last off; × removes one', () => {
    const onChange = vi.fn();
    const ti = new TagInput({ onChange });
    document.body.appendChild(ti.el);
    type(ti, 'tentacle,');
    expect(chips(ti)).toEqual(['tentacle']);
    expect(ti.input.value).toBe('');
    type(ti, 'hentai');
    key(ti, 'Enter');
    type(ti, 'pmv');
    key(ti, 'Tab');
    expect(chips(ti)).toEqual(['tentacle', 'hentai', 'pmv']);
    key(ti, 'Backspace');
    expect(chips(ti)).toEqual(['tentacle', 'hentai']);
    ti.el.querySelector('.es-taginput__chip[data-tag=tentacle] .es-taginput__x').click();
    expect(chips(ti)).toEqual(['hentai']);
    expect(onChange).toHaveBeenLastCalledWith(['hentai']);
    type(ti, 'hentai,');                                     // once only
    expect(chips(ti)).toEqual(['hentai']);
  });

  it('a pasted list becomes chips; no room past the limit', () => {
    const ti = new TagInput({ max: 2 });
    document.body.appendChild(ti.el);
    const e = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'clipboardData', { value: { getData: () => 'a1, b2, c3' } });
    ti.input.dispatchEvent(e);
    expect(chips(ti)).toEqual(['a1', 'b2']);
    expect(ti.input.disabled).toBe(true);
  });

  it('suggestions as you type: arrows move, Enter picks; Escape closes without closing the window', async () => {
    const ti = new TagInput({ suggest: async () => [{ name: 'tentacle' }, { name: 'tentacles-hentai' }, { name: 'content' }] });
    document.body.appendChild(ti.el);
    type(ti, 'tent');
    await vi.waitFor(() => expect(ti.el.querySelectorAll('.es-taginput__opt')).toHaveLength(3));
    expect(ti.input.getAttribute('aria-expanded')).toBe('true');
    key(ti, 'ArrowDown');
    key(ti, 'Enter');
    expect(chips(ti)).toEqual(['tentacles-hentai']);
    type(ti, 'tent');
    await vi.waitFor(() => expect(ti.el.querySelectorAll('.es-taginput__opt')).toHaveLength(2));
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const outer = vi.fn();
    document.body.addEventListener('keydown', outer);
    ti.input.dispatchEvent(esc);
    expect(outer).not.toHaveBeenCalled();                    // the dialog under it stays open
    expect(ti.el.querySelector('.es-taginput__list').hidden).toBe(true);
  });

  it('a tag the forum does not have is marked', async () => {
    const ti = new TagInput({ exists: async (tg) => tg !== 'tentacel' });
    document.body.appendChild(ti.el);
    type(ti, 'tentacel,');
    await vi.waitFor(() => expect(ti.el.querySelector('.es-taginput__chip--unknown')).toBeTruthy());
    expect(ti.el.querySelector('.es-taginput__chip--unknown').title).toBe(EN.eroscripts.tab.feeds.unknownTag);
  });
});

// The Library's Filters use the same box for its own tags (the v0.12.0
// design review; Xai, 2026-12-04): keys, labels, unranked rich suggestions,
// browsing on focus.
describe('the box for library tags (toKey, labelOf, ranked: false, browse)', () => {
  const TAGS = [
    { name: 'content:pov', label: 'pov', hint: 'Content · 8' },
    { name: 'performer:jane-doe', label: 'Jane Doe', hint: 'Performer · 2' },
    { name: 'device:the-handy', label: 'the handy', hint: 'Device · 2' },
  ];
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  const make = (extra = {}) => {
    const onChange = vi.fn();
    const byLabel = new Map(TAGS.map((x) => [x.label.toLowerCase(), x.name]));
    const ti = new TagInput({
      suggest: (q) => TAGS.filter((x) => x.label.toLowerCase().includes(q.toLowerCase())),
      toKey: (w) => (TAGS.some((x) => x.name === w) ? w : byLabel.get(String(w).trim().toLowerCase()) || ''),
      labelOf: (k) => TAGS.find((x) => x.name === k)?.label ?? k,
      ranked: false,
      browse: true,
      onChange,
      ...extra,
    });
    document.body.appendChild(ti.el);
    return { ti, onChange };
  };
  const opts = (ti) => [...ti.el.querySelectorAll('.es-taginput__opt')].map((li) => [
    li.dataset.value, li.querySelector('.es-taginput__opt-label').textContent, li.querySelector('.es-taginput__opt-hint').textContent,
  ]);

  it('focus on the empty box lists the suggestions in their own order, with label and hint; nothing highlighted', async () => {
    const { ti } = make();
    ti.input.dispatchEvent(new Event('focus'));
    await settle();
    expect(opts(ti)).toEqual(TAGS.map((x) => [x.name, x.label, x.hint]));
    expect(ti.input.getAttribute('aria-expanded')).toBe('true');
    expect(ti.input.hasAttribute('aria-activedescendant')).toBe(false);
  });

  it('a chip holds the key and shows the label; its × is named by the label', async () => {
    const { ti, onChange } = make();
    type(ti, 'jane');
    await settle();
    key(ti, 'Enter');
    expect(ti.tags).toEqual(['performer:jane-doe']);
    expect(onChange).toHaveBeenLastCalledWith(['performer:jane-doe']);
    const chip = ti.el.querySelector('.es-taginput__chip');
    expect(chip.dataset.tag).toBe('performer:jane-doe');
    expect(chip.textContent).toContain('Jane Doe');
    expect(chip.querySelector('.es-taginput__x').getAttribute('aria-label')).toBe('Remove Jane Doe');
  });

  it('a pick closes the list (it covered the field under the box); Down or a click opens it again', async () => {
    const { ti } = make();
    ti.input.dispatchEvent(new Event('focus'));
    await settle();
    ti.el.querySelector('.es-taginput__opt[data-value="content:pov"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await settle();
    expect(ti.tags).toEqual(['content:pov']);
    expect(ti.el.querySelector('.es-taginput__list').hidden).toBe(true);
    key(ti, 'ArrowDown');
    await settle();
    // What is in the box is not offered again.
    expect(opts(ti).map((o) => o[0])).toEqual(['performer:jane-doe', 'device:the-handy']);
    key(ti, 'Escape');
    ti.input.click();
    await settle();
    expect(ti.el.querySelector('.es-taginput__list').hidden).toBe(false);
  });

  it('a word that is no tag adds nothing; values given by setTags are kept as they are', () => {
    const { ti, onChange } = make();
    expect(ti.add('nothing like it')).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    ti.setTags(['content:gone-now']);
    expect(ti.tags).toEqual(['content:gone-now']);
  });

  it('without the hooks it is the forum box as before: a slug, and no list on focus', async () => {
    const ti = new TagInput({ suggest: () => [{ name: 'vr' }] });
    document.body.appendChild(ti.el);
    ti.input.dispatchEvent(new Event('focus'));
    await settle();
    expect(ti.el.querySelector('.es-taginput__list').hidden).toBe(true);
    ti.setTags(['Big Tits']);
    expect(ti.tags).toEqual(['big-tits']);
  });
});
