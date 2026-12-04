// The tag manager's writers (forum #486, ZeroScripts: "A tag manager: rename,
// merge and alias tags, and treat a creator's handles as one"; Dave
// 2026-12-04).
//
// Everything here is a read-time RULE in settings.library.tagSettings, never a
// rewrite of stored tags (video-tags.js compileTagRules):
//   rename / merge -> an alias `{from: to}`: `from` the tag's key (a content
//                     tag: its bare text, so every source's spelling follows),
//                     `to` the text it reads as from now on (a merge: the
//                     other tag's typed form). A creator's two handles are one
//                     after a merge of one into the other.
//   hide everywhere -> its key in `hidden` (a tag you gave a video yourself
//                     still shows there; effectiveTags).
//   move to a group -> `facetOverrides[slug] = facet` (not for names).
// Each plan carries an exact Undo of the entries it touched; an entry changed
// since is left as it is now.
//
// Pure: no DOM, no IPC.

import { parseTagKey, classifyTypedTag, compileTagRules, tagSlug, FACETS, NAME_FACETS } from './video-tags.js';

export const TAG_SETTINGS_KEY = 'library.tagSettings';
const MAX_TEXT = 200;
const NAME_FACET_SET = new Set(NAME_FACETS);

function isPlainObject(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

/** tagSettings as stored, read safely (a damaged part reads as empty). */
export function readTagSettings(value) {
  const s = isPlainObject(value) ? value : {};
  // Any other field is kept as it is (this module owns only these three).
  return {
    ...s,
    aliases: isPlainObject(s.aliases) ? s.aliases : {},
    hidden: Array.isArray(s.hidden) ? s.hidden : [],
    facetOverrides: isPlainObject(s.facetOverrides) ? s.facetOverrides : {},
  };
}

/** The alias key that renames a tag: a content tag's bare text, any other its key. */
export function aliasFromOf(tag) {
  const parsed = parseTagKey(tag?.key);
  if (!parsed) return null;
  return !parsed.facet || parsed.facet === 'content' ? parsed.value : tag.key;
}

/** How to TYPE a tag so it reads as itself: its label, in its facet unless content. */
export function typedFormOf(tag) {
  const label = String(tag?.label ?? '').trim();
  if (!label) return '';
  return tag.facet && tag.facet !== 'content' ? `${tag.facet}:${label}` : label;
}

function refused(reason) {
  return { ok: false, reason, changed: false, value: null, undo: null };
}

// The new tagSettings with `aliases[from]` set to `to` (null deletes it).
function withAlias(settings, from, to) {
  const aliases = { ...settings.aliases };
  if (to === null) delete aliases[from];
  else aliases[from] = to;
  return { ...settings, aliases };
}

function done(before, after, undo) {
  return { ok: true, changed: true, value: after, undo, before };
}

// Point `from` and every alias that already leads to the tag (an earlier
// rename or merge INTO it) at `to`, so no chain forms: one hop each.
function pointAt(settings, tag, from, to, rules) {
  const aliases = { ...settings.aliases };
  const undo = {};
  const touch = (k, v) => {
    if (!Object.prototype.hasOwnProperty.call(undo, k)) {
      undo[k] = Object.prototype.hasOwnProperty.call(settings.aliases, k) ? settings.aliases[k] : null;
    }
    if (v === null) delete aliases[k];
    else aliases[k] = v;
  };
  for (const [k, v] of Object.entries(settings.aliases)) {
    if (k === from) continue;
    if (classifyTypedTag(String(v), rules)?.key === tag.key) touch(k, to);
  }
  touch(from, to);
  return { aliases, undo };
}

/**
 * Rename a tag: it reads as `text` from now on, from every source. `text`
 * may name a facet (`creator:Name`); without one, a non-content tag keeps
 * its facet. Renaming it to how it reads already changes nothing.
 * @returns {{ok: boolean, reason?: string, changed: boolean, value: object|null, undo: object|null}}
 */
export function planRenameTag(stored, tag, text, rules = undefined) {
  const settings = readTagSettings(stored);
  const from = aliasFromOf(tag);
  if (!from) return refused('no-tag');
  let typed = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!typed) return refused('empty');
  if (typed.length > MAX_TEXT) return refused('too-long');
  const parsed = parseTagKey(tag.key);
  if (parsed?.facet && parsed.facet !== 'content' && !typed.includes(':')) typed = `${parsed.facet}:${typed}`;
  const compiled = rules || compileTagRules(settings);
  if (classifyTypedTag(typed, compiled)?.key === tag.key && typed === typedFormOf(tag)) {
    return { ok: true, changed: false, value: null, undo: null };
  }
  const { aliases, undo } = pointAt(settings, tag, from, typed, compiled);
  // Back to the plain form of its own key ("POV" renamed "pov"): its own
  // alias would say nothing ("pov" reads as "pov"), so it goes; undo already
  // holds what it was (manual test 2026-12-04).
  if (classifyTypedTag(typed, compiled)?.key === tag.key && !compileTagRules({ aliases: { [from]: typed } }).aliasNames) {
    delete aliases[from];
  }
  if (JSON.stringify(aliases) === JSON.stringify(settings.aliases)) return { ok: true, changed: false, value: null, undo: null };
  return done(settings, { ...settings, aliases }, { aliases: undo });
}

/**
 * Merge a tag into another: it reads as the other from now on (one row, one
 * chip, one filter key). Two handles of one creator become one.
 */
export function planMergeTag(stored, tag, into, rules = undefined) {
  if (!tag?.key || !into?.key) return refused('no-tag');
  if (tag.key === into.key) return refused('same');
  const settings = readTagSettings(stored);
  const from = aliasFromOf(tag);
  const to = typedFormOf(into);
  if (!from || !to) return refused('no-tag');
  const compiled = rules || compileTagRules(settings);
  const { aliases, undo } = pointAt(settings, tag, from, to, compiled);
  if (JSON.stringify(aliases) === JSON.stringify(settings.aliases)) return { ok: true, changed: false, value: null, undo: null };
  return done(settings, { ...settings, aliases }, { aliases: undo });
}

/** Take a rename or merge back off (the "Renamed and merged" list). */
export function planRemoveAlias(stored, from) {
  const settings = readTagSettings(stored);
  if (!Object.prototype.hasOwnProperty.call(settings.aliases, from)) return { ok: true, changed: false, value: null, undo: null };
  return done(settings, withAlias(settings, from, null), { aliases: { [from]: settings.aliases[from] } });
}

/** Hide a tag on every video (yours still show where you added them). */
export function planHideEverywhere(stored, key) {
  const settings = readTagSettings(stored);
  if (typeof key !== 'string' || !key) return refused('no-tag');
  if (settings.hidden.includes(key)) return { ok: true, changed: false, value: null, undo: null };
  return done(settings, { ...settings, hidden: [...settings.hidden, key] }, { hidden: { [key]: false } });
}

/** Show a tag hidden everywhere again. */
export function planShowEverywhere(stored, key) {
  const settings = readTagSettings(stored);
  if (!settings.hidden.includes(key)) return { ok: true, changed: false, value: null, undo: null };
  return done(settings, { ...settings, hidden: settings.hidden.filter((k) => k !== key) }, { hidden: { [key]: true } });
}

/** The groups a tag can move to: every facet but the names (performer, creator, studio). */
export const MOVABLE_FACETS = Object.freeze(FACETS.filter((f) => !NAME_FACET_SET.has(f)));

/** Move a tag to another group (facet). Not for names, not to a name facet. */
export function planMoveTag(stored, tag, facet) {
  const settings = readTagSettings(stored);
  const parsed = parseTagKey(tag?.key);
  if (!parsed) return refused('no-tag');
  if (NAME_FACET_SET.has(parsed.facet) || !MOVABLE_FACETS.includes(facet)) return refused('not-movable');
  const slug = tagSlug(parsed.value);
  if (!slug) return refused('no-tag');
  const had = Object.prototype.hasOwnProperty.call(settings.facetOverrides, slug) ? settings.facetOverrides[slug] : null;
  if (had === facet || (had === null && parsed.facet === facet)) return { ok: true, changed: false, value: null, undo: null };
  return done(settings, { ...settings, facetOverrides: { ...settings.facetOverrides, [slug]: facet } }, { facetOverrides: { [slug]: had } });
}

/**
 * Undo a plan on the settings as they are NOW: each touched entry back to
 * what it was; the rest of the settings as they are.
 */
export function undoTagSettings(stored, undo) {
  if (!undo || typeof undo !== 'object') return { ok: false, changed: false, value: null };
  const now = readTagSettings(stored);
  let next = { ...now, aliases: { ...now.aliases }, facetOverrides: { ...now.facetOverrides }, hidden: [...now.hidden] };
  for (const [from, was] of Object.entries(undo.aliases || {})) {
    if (was === null || was === undefined) delete next.aliases[from];
    else next.aliases[from] = was;
  }
  for (const [slug, was] of Object.entries(undo.facetOverrides || {})) {
    if (was === null || was === undefined) delete next.facetOverrides[slug];
    else next.facetOverrides[slug] = was;
  }
  for (const [key, wasHidden] of Object.entries(undo.hidden || {})) {
    const has = next.hidden.includes(key);
    if (wasHidden && !has) next.hidden.push(key);
    if (!wasHidden && has) next.hidden = next.hidden.filter((k) => k !== key);
  }
  const changed = JSON.stringify(next) !== JSON.stringify(now);
  return { ok: true, changed, value: changed ? { ...readStoredRest(stored), ...next } : null };
}

// Fields of tagSettings this module does not own, kept as they are.
function readStoredRest(stored) {
  return isPlainObject(stored) ? stored : {};
}
