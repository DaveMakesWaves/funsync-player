/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// "Resume videos opened from the library" (Xai, Discord #feature-requests,
// 2026-12-04: "resume videos opened from the Library"; plan phase 4).
// `player.resumeFromLibrary`: 'off' (the default: only a playlist remembers
// and offers a position, as before), 'ask', 'always'. One gate
// (`_resumeApplies`) for saving, the question on arrival, the silent resume
// of next / previous / Play all, and Up Next's resume row.
//
// The REAL gates and the REAL position saving, lifted from app.js. What the
// load does with a position (the video and a Handy start there) is in
// playlist-resume-first-play.test.js; this file is about WHEN it applies.
import { describe, it, expect } from 'vitest';
import { liftAppClass } from './helpers/app-methods.js';
import {
  shouldRecordPosition, makeResumeEntry, makeFinishedEntry, isFinished, endThreshold,
  shouldOfferResume, formatResumeTime, RESUME_MIN_DELTA_SECONDS, RESUME_WRITE_INTERVAL_MS,
} from '../../renderer/js/resume-position.js';

const A = 'C:\\Lib\\Long Clip.mp4';
const LIBRARY = { source: 'library', list: [] };
const CATEGORY = { source: 'category', list: [] };
const LIBRARY_PLAY_ALL = { source: 'queue', sourceContext: { kind: 'library' } };
const PLAYLIST = { source: 'playlist', sourceContext: { playlistId: 'pl1' } };
const FILE = { source: 'file' };

const Lifted = liftAppClass([
  '_isPlaylistContext', '_playlistIdOf', '_libraryResumeMode', '_resumeApplies',
  '_resumeMap', 'getResumeEntry', '_writeResumeEntry', '_recordResumePosition', '_upNextResumeChoice',
], {
  shouldRecordPosition, makeResumeEntry, makeFinishedEntry, isFinished, endThreshold,
  shouldOfferResume, formatResumeTime, RESUME_MIN_DELTA_SECONDS, RESUME_WRITE_INTERVAL_MS,
});

function build({ mode, ctx = LIBRARY, entries = {} } = {}) {
  const store = { 'library.resumePositions': { ...entries } };
  if (mode !== undefined) store['player.resumeFromLibrary'] = mode;
  const video = { currentTime: 0, duration: 1800 };
  const app = Object.assign(new Lifted(), {
    settings: { get: (k) => store[k], set: (k, v) => { store[k] = v; } },
    videoPlayer: video,
    _resumeClockSource: () => video,
    _isSessionResumeClock: () => false,
    _currentVideoPath: A,
    _currentPlayContext: ctx,
    _markPlaylistLastWatched() {},
  });
  return { app, video, store, at: () => store['library.resumePositions'][A] || null };
}

describe('the setting: which plays it covers', () => {
  it('off (the default, and anything not ask / always): only a playlist', () => {
    for (const mode of [undefined, 'off', 'nonsense', true]) {
      const { app } = build({ mode });
      expect(app._libraryResumeMode(LIBRARY)).toBe('off');
      expect(app._resumeApplies(LIBRARY)).toBe(false);
      expect(app._resumeApplies(PLAYLIST)).toBe(true);
    }
  });

  it('ask / always: the library, a category, a Play all that is not a playlist\'s; never a file opened on its own', () => {
    for (const mode of ['ask', 'always']) {
      const { app } = build({ mode });
      for (const ctx of [LIBRARY, CATEGORY, LIBRARY_PLAY_ALL]) {
        expect(app._libraryResumeMode(ctx)).toBe(mode);
        expect(app._resumeApplies(ctx)).toBe(true);
      }
      expect(app._resumeApplies(FILE)).toBe(false);
      expect(app._resumeApplies(null)).toBe(false);
      // A playlist is a playlist's, whatever the setting: asked as before.
      expect(app._libraryResumeMode(PLAYLIST)).toBe('off');
      expect(app._resumeApplies(PLAYLIST)).toBe(true);
    }
  });
});

describe('saving the position', () => {
  it('off: a library play leaves no trace and does not overwrite a playlist\'s position (as before)', () => {
    const { app, video, at } = build({ mode: 'off', entries: { [A]: { position: 600, duration: 1800, updatedAt: 1 } } });
    video.currentTime = 90;
    app._recordResumePosition({ force: true });
    expect(at().position).toBe(600);
  });

  it('ask / always: a library play saves where you stopped (one position per video)', () => {
    for (const mode of ['ask', 'always']) {
      const { app, video, at } = build({ mode, entries: { [A]: { position: 600, duration: 1800, updatedAt: 1 } } });
      video.currentTime = 90;
      app._recordResumePosition({ force: true });
      expect(at().position).toBe(90);
    }
  });

  it('a file opened on its own still saves nothing, the setting on', () => {
    const { app, video, at } = build({ mode: 'always', ctx: FILE });
    video.currentTime = 90;
    app._recordResumePosition({ force: true });
    expect(at()).toBeNull();
  });
});

describe('Up Next\'s resume row', () => {
  const entries = { [A]: { position: 300, duration: 1800, updatedAt: 1 } };
  it('off: none from the library', () => {
    expect(build({ mode: 'off', entries }).app._upNextResumeChoice(A)).toBeNull();
  });
  it('on: the library offers it as a playlist does', () => {
    const { app } = build({ mode: 'ask', entries });
    expect(app._upNextResumeChoice(A)).toEqual({ label: formatResumeTime(300), position: 300 });
  });
});
