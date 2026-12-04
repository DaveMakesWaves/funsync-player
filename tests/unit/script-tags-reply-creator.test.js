/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// Forum #486 (ZeroScripts, 2026-12-04): a script downloaded from a REPLY by
// someone else (an answer in a request thread) was credited to the topic's
// creator. The download window already said "From a reply by @user", but the
// tag record took `creator` from the topic JSON (`details.created_by`), so the
// Creator tag named the OP. The record now credits the reply's poster, keeps
// it as `scriptBy`, and a Get tags of the same post keeps the credit.
import { describe, it, expect, vi } from 'vitest';
import {
  SCRIPT_TAGS_KEY, recordDownloadTags, applyTopicMeta, scriptPosterOf, getScriptTags,
} from '../../renderer/js/script-tags.js';
import { downloadMeta, infoFromMeta } from '../../renderer/js/download-meta.js';
import { effectiveTags } from '../../renderer/js/video-tags.js';

const VIDEO = 'C:/Lib/Request.mp4';
const SCRIPT_PATH = 'C:/Lib/Request.funscript';
const TOPIC = { id: 4242, title: 'Request: a scene', url: 'https://discuss.eroscripts.com/t/4242', creator: 'Asker', tags: ['request'] };
const ANSWER = { topicId: 4242, title: 'Request: a scene', url: TOPIC.url, creator: 'Asker', tags: [{ id: 3, name: 'request' }, { id: 9, name: 'the-handy' }] };
// What the EroScripts tab's script choices carry (eroscripts-post.js buildScriptChoices).
const REPLY_BY_OTHER = { name: 'scene.funscript', url: 'https://discuss.eroscripts.com/uploads/s.funscript', from: 'reply', postNumber: 7, username: 'Scripter' };
const REPLY_BY_OP = { ...REPLY_BY_OTHER, username: 'asker' };
const FIRST_POST = { name: 'scene.funscript', url: 'https://discuss.eroscripts.com/uploads/f.funscript' };

function makeSettings(initial = {}) {
  const store = JSON.parse(JSON.stringify(initial));
  const set = vi.fn((key, value) => { store[key] = value; });
  return { get: (key) => store[key], set, _store: store };
}

/** The Creator tags the video's Tags section shows (video-tags.js effectiveTags). */
function creatorTags(settings) {
  const map = settings.get(SCRIPT_TAGS_KEY) || {};
  return effectiveTags(VIDEO, { eroscripts: map }, { scriptPath: SCRIPT_PATH })
    .filter((tag) => tag.facet === 'creator')
    .map((tag) => tag.label);
}

describe('a script from a reply credits who posted it (#486)', () => {
  it('names the reply\'s poster, not the topic\'s creator', () => {
    const settings = makeSettings();
    recordDownloadTags(settings, VIDEO, { topic: TOPIC, answer: ANSWER, scriptPath: SCRIPT_PATH, script: REPLY_BY_OTHER, now: 5 });
    const record = getScriptTags(settings, VIDEO);
    expect(record.creator).toBe('Scripter');
    expect(record.scriptBy).toBe('Scripter');
    // Everything else is still the post's.
    expect(record.topicId).toBe(4242);
    expect(record.title).toBe('Request: a scene');
    expect(record.tags).toEqual([{ id: 3, name: 'request' }, { id: 9, name: 'the-handy' }]);
  });

  it('shows the poster as the Creator tag, and not the OP', () => {
    const settings = makeSettings();
    recordDownloadTags(settings, VIDEO, { topic: TOPIC, answer: ANSWER, scriptPath: SCRIPT_PATH, script: REPLY_BY_OTHER, now: 5 });
    expect(creatorTags(settings)).toEqual(['Scripter']);
  });

  it('a reply by the topic\'s creator (any case) and a first-post script keep the creator, with no scriptBy', () => {
    for (const script of [REPLY_BY_OP, FIRST_POST, null, { from: 'reply', postNumber: 3, username: '' }]) {
      const settings = makeSettings();
      recordDownloadTags(settings, VIDEO, { topic: TOPIC, answer: ANSWER, scriptPath: SCRIPT_PATH, script, now: 5 });
      const record = getScriptTags(settings, VIDEO);
      expect(record.creator, JSON.stringify(script)).toBe('Asker');
      expect(record).not.toHaveProperty('scriptBy');
    }
  });

  it('scriptPosterOf reads a reply by its post number too (an attachment without `from`)', () => {
    expect(scriptPosterOf({ postNumber: 12, username: 'Other' }, 'Asker')).toBe('Other');
    expect(scriptPosterOf({ postNumber: 1, username: 'Other' }, 'Asker')).toBeNull();
    expect(scriptPosterOf({ from: 'reply', username: 'Other' }, null)).toBe('Other');
    expect(scriptPosterOf('nope', 'Asker')).toBeNull();
  });
});

describe('Get tags keeps the credit (#486)', () => {
  const META = { topicId: 4242, url: TOPIC.url, title: 'Request: a scene', creator: 'Asker', tags: [{ id: 3, name: 'request' }, { id: 11, name: 'new-tag' }] };

  it('a refresh of the same post for the same script still names the poster', () => {
    const settings = makeSettings();
    recordDownloadTags(settings, VIDEO, { topic: TOPIC, answer: ANSWER, scriptPath: SCRIPT_PATH, script: REPLY_BY_OTHER, now: 5 });
    const res = applyTopicMeta(settings, VIDEO, META, { scriptPath: SCRIPT_PATH, match: 'download', now: 9 });
    expect(res.written).toBe(true);
    const record = getScriptTags(settings, VIDEO);
    expect(record.creator).toBe('Scripter');
    expect(record.scriptBy).toBe('Scripter');
    expect(record.tags).toEqual(META.tags);
    expect(record.fetchedAt).toBe(9);
  });

  it('another post, or the record about another script, gets the topic\'s creator', () => {
    const other = makeSettings();
    recordDownloadTags(other, VIDEO, { topic: TOPIC, answer: ANSWER, scriptPath: SCRIPT_PATH, script: REPLY_BY_OTHER, now: 5 });
    applyTopicMeta(other, VIDEO, { ...META, topicId: 777, creator: 'Someone' }, { scriptPath: SCRIPT_PATH, now: 9 });
    expect(getScriptTags(other, VIDEO).creator).toBe('Someone');
    expect(getScriptTags(other, VIDEO)).not.toHaveProperty('scriptBy');

    const swapped = makeSettings();
    recordDownloadTags(swapped, VIDEO, { topic: TOPIC, answer: ANSWER, scriptPath: SCRIPT_PATH, script: REPLY_BY_OTHER, now: 5 });
    applyTopicMeta(swapped, VIDEO, META, { scriptPath: 'C:/Lib/Other cut.funscript', now: 9 });
    expect(getScriptTags(swapped, VIDEO).creator).toBe('Asker');
  });

  it('a record from before the field (no scriptBy) is refreshed as before', () => {
    const settings = makeSettings({ [SCRIPT_TAGS_KEY]: { [VIDEO]: { tags: ['request'], topicId: 4242, creator: 'Asker', scriptPath: SCRIPT_PATH } } });
    applyTopicMeta(settings, VIDEO, META, { scriptPath: SCRIPT_PATH, now: 9 });
    expect(getScriptTags(settings, VIDEO).creator).toBe('Asker');
    expect(getScriptTags(settings, VIDEO)).not.toHaveProperty('scriptBy');
  });
});

describe('a download finished after a restart credits the poster too (#486)', () => {
  it('the note keeps who posted the script, and its tags name them', () => {
    const job = { id: 'r1', stem: 'Request', destDir: 'C:\\Lib\\', meta: downloadMeta({ topic: TOPIC, answer: ANSWER, script: REPLY_BY_OTHER, title: ANSWER.title }) };
    expect(job.meta.script).toEqual({ url: REPLY_BY_OTHER.url, name: 'scene.funscript', from: 'reply', postNumber: 7, username: 'Scripter' });
    const info = infoFromMeta(job);
    expect(info.script).toMatchObject({ from: 'reply', postNumber: 7, username: 'Scripter' });

    const settings = makeSettings();
    recordDownloadTags(settings, VIDEO, { topic: info.topic, answer: info.answer, scriptPath: info.scriptPath, script: info.script, video: true, now: 5 });
    expect(getScriptTags(settings, VIDEO).creator).toBe('Scripter');
  });

  it('a first-post script\'s note is unchanged', () => {
    const meta = downloadMeta({ topic: TOPIC, answer: ANSWER, script: FIRST_POST, title: 'x' });
    expect(meta.script).toEqual({ url: FIRST_POST.url, name: 'scene.funscript' });
  });
});
