/**
 * @vitest-environment node
 * No DOM required — skips jsdom construction. See notes/CLAUDE.md
 * "Test environments" before changing this or adding DOM here.
 */
// The play counter and the "Most Played" / "File Path" sorts (Xai, Discord
// #feature-requests, 2026-12-04: "more library sorts: play count, file
// path"; plan phase 4). A play is 10 s PLAYED in one opening, from any view;
// a seek is not watching. The REAL `_samplePlayCount`, lifted from app.js,
// and the REAL sortVideos of the desktop and the phone.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { liftAppClass } from './helpers/app-methods.js';
import { sortVideos } from '../../renderer/js/library-search.js';
import { sortVideos as phoneSortVideos } from '../../backend/web-remote/library-search.js';
import { PER_VIDEO_SETTING_KEYS } from '../../renderer/js/delete-plan.js';
import { playCountThreshold } from '../../renderer/js/resume-position.js';

const A = 'C:\\Lib\\Alpha.mp4';
const B = 'C:\\Lib\\Bravo.mp4';
const Lifted = liftAppClass(['_samplePlayCount'], {});

function build() {
  const store = {};
  const clock = { paused: false, currentTime: 0 };
  const app = Object.assign(new Lifted(), {
    settings: { get: (k) => store[k], set: (k, v) => { store[k] = v; } },
    _currentVideoPath: A,
    _videoLoadGen: 1,
    _resumeClockSource: () => clock,
  });
  return { app, clock, counts: () => store['library.playCounts'] || {} };
}

afterEach(() => { vi.useRealTimers(); });

/** Play for `seconds` of wall time at `rate`, sampled every `every` s (timeupdate ~0.25 s, the pop-out's tick 15 s). */
function play(app, clock, seconds, { every = 0.25, rate = 1 } = {}) {
  for (let t = 0; t < seconds; t += every) {
    vi.advanceTimersByTime(every * 1000);
    clock.currentTime += every * rate;
    app._samplePlayCount();
  }
}

describe('the play counter', () => {
  it('10 s played in one opening is one play; more of the same opening is still one', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    app._samplePlayCount();
    play(app, clock, 9);
    expect(counts()[A]).toBeUndefined();
    play(app, clock, 1.5);
    expect(counts()[A]).toEqual({ count: 1, lastAt: expect.any(Number) });
    play(app, clock, 60);
    expect(counts()[A].count).toBe(1);
  });

  it('opened again (a new load) is a second play', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    app._samplePlayCount();
    play(app, clock, 11);
    app._videoLoadGen = 2;
    clock.currentTime = 0;
    app._samplePlayCount();
    play(app, clock, 11);
    expect(counts()[A].count).toBe(2);
  });

  it('a seek is not watching: jumping to the end and a few seconds is not a play', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    app._samplePlayCount();
    play(app, clock, 3);
    vi.advanceTimersByTime(250);
    clock.currentTime += 600;                // dragged the bar
    app._samplePlayCount();
    play(app, clock, 3);
    expect(counts()[A]).toBeUndefined();
  });

  it('paused time is not watching', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    app._samplePlayCount();
    play(app, clock, 5);
    clock.paused = true;
    for (let i = 0; i < 40; i++) { vi.advanceTimersByTime(1000); app._samplePlayCount(); }
    expect(counts()[A]).toBeUndefined();
    clock.paused = false;
    app._samplePlayCount();
    play(app, clock, 6);
    expect(counts()[A].count).toBe(1);
  });

  it('the pop-out (sampled every 15 s) and 2x speed count too', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    app._samplePlayCount();
    play(app, clock, 30, { every: 15 });
    expect(counts()[A].count).toBe(1);
    app._videoLoadGen = 2;
    app._samplePlayCount();
    play(app, clock, 6, { rate: 2 });
    expect(counts()[A].count).toBe(2);
  });

  it('nothing open, no clock (a phone playing another video): nothing counts', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    app._resumeClockSource = () => null;
    app._samplePlayCount();
    play(app, clock, 20);
    app._currentVideoPath = null;
    app._samplePlayCount();
    expect(counts()).toEqual({});
  });

  it('is forgotten with the video when you delete it', () => {
    expect(PER_VIDEO_SETTING_KEYS).toContain('playCounts');
  });
});

// Test run 2026-12-18 T2: a video under 10 s was never counted, even played
// to the end; two separate phone plays of a 9 s file added up to one.
describe('short videos and phone openings (T2)', () => {
  it('the threshold: 10 s, or 80 % of a shorter video; unknown length is 10 s', () => {
    expect(playCountThreshold(600)).toBe(10);
    expect(playCountThreshold(12.5)).toBe(10);
    expect(playCountThreshold(7)).toBeCloseTo(5.6);
    expect(playCountThreshold(NaN)).toBe(10);
    expect(playCountThreshold(0)).toBe(10);
    expect(playCountThreshold(undefined)).toBe(10);
  });

  it('a 7 s clip played to the end is one play; 3 s of it is none', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    clock.duration = 7;
    app._samplePlayCount();
    play(app, clock, 3);
    expect(counts()[A]).toBeUndefined();
    play(app, clock, 4);
    expect(counts()[A]?.count).toBe(1);
  });

  it('the last stretch before the end counts (sampled by the pause / ended event, not a tick)', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    clock.duration = 7;
    app._samplePlayCount();                  // the phone's 'playing'
    vi.advanceTimersByTime(7000);
    clock.currentTime = 7;
    clock.paused = true;                     // ended: already paused when the event comes
    app._samplePlayCount();                  // a plain tick sees a paused clock: nothing
    expect(counts()[A]).toBeUndefined();
    clock.paused = false;
    clock.currentTime = 0;
    app._videoLoadGen = 2;                   // (a fresh opening for the second half)
    app._samplePlayCount();
    vi.advanceTimersByTime(7000);
    clock.currentTime = 7;
    clock.paused = true;
    app._samplePlayCount({ final: true });   // the 'ended' event
    expect(counts()[A]?.count).toBe(1);
  });

  // The phone's own clock (its proxy), its own video: here B while the
  // desktop has A open.
  const onPhone = (app, clock) => Object.assign(app, {
    _remoteActive: true, _remotePhoneLoadGen: 1, _phoneSyncOffsetPath: B,
    _remoteProxy: { asVideoPlayerWrapper: () => clock },
    _resumeClockSource: () => null,           // the desktop's clock: not B's
  });

  it('two separate phone openings of a 9 s file are two plays, not one made of both', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    clock.duration = 9;
    onPhone(app, clock);
    app._samplePlayCount();
    play(app, clock, 9);
    expect(counts()[B]?.count).toBe(1);
    // The phone opens it again: same desktop load, a new phone load.
    app._remotePhoneLoadGen = 2;
    clock.currentTime = 0;
    app._samplePlayCount();
    play(app, clock, 9);
    expect(counts()[B]?.count).toBe(2);
    expect(counts()[A]).toBeUndefined();      // the desktop's open video is not the one played
  });

  it('two half plays on the phone in separate openings never add up to a play', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { app, clock, counts } = build();
    clock.duration = 9;
    onPhone(app, clock);
    app._samplePlayCount();
    play(app, clock, 4);
    app._remotePhoneLoadGen = 2;
    clock.currentTime = 0;
    app._samplePlayCount();
    play(app, clock, 4);
    expect(counts()).toEqual({});
  });

  it('the phone proxy is watched once: playing / pause / ended sample the count', () => {
    const Watch = liftAppClass(['_watchPhonePlayCount'], {});
    const app = new Watch();
    const calls = [];
    app._samplePlayCount = (o) => calls.push(o?.final === true ? 'final' : 'tick');
    const proxy = new EventTarget();
    app._watchPhonePlayCount(proxy);
    app._watchPhonePlayCount(proxy);         // a second phone video: no second listener
    proxy.dispatchEvent(new Event('playing'));
    proxy.dispatchEvent(new Event('pause'));
    proxy.dispatchEvent(new Event('ended'));
    expect(calls).toEqual(['tick', 'final', 'final']);
  });
});

describe('the sorts', () => {
  const v = (path) => ({ path, name: path.split(/[\\/]/).pop() });
  const lib = [v('C:\\Lib\\b\\Clip 10.mp4'), v('C:/Lib/a/Zed.mp4'), v('C:\\Lib\\b\\Clip 2.mp4'), v('C:\\Lib\\Alpha.mp4')];

  it('File Path: the whole path, either slash, numbers in order; desktop and phone agree', () => {
    const want = ['C:/Lib/a/Zed.mp4', 'C:\\Lib\\Alpha.mp4', 'C:\\Lib\\b\\Clip 2.mp4', 'C:\\Lib\\b\\Clip 10.mp4'];
    expect(sortVideos(lib, 'filePath', 'asc').map((x) => x.path)).toEqual(want);
    expect(phoneSortVideos(lib, 'filePath', 'asc').map((x) => x.path)).toEqual(want);
    expect(sortVideos(lib, 'filePath', 'desc').map((x) => x.path)).toEqual([...want].reverse());
    expect(phoneSortVideos(lib, 'filePath', 'desc').map((x) => x.path)).toEqual([...want].reverse());
  });

  it('Most Played: by count, never played is 0, a tie goes A-Z by name both ways', () => {
    const vids = [v(A), v(B), v('C:\\Lib\\Charlie.mp4'), v('C:\\Lib\\Delta.mp4')];
    const playCounts = { [B]: { count: 5 }, 'C:\\Lib\\Charlie.mp4': { count: 2 }, 'C:\\Lib\\Delta.mp4': { count: 2 }, junk: { count: 'x' } };
    const names = (list) => list.map((x) => x.name);
    expect(names(sortVideos(vids, 'playCount', 'desc', { playCounts }))).toEqual(['Bravo.mp4', 'Charlie.mp4', 'Delta.mp4', 'Alpha.mp4']);
    expect(names(sortVideos(vids, 'playCount', 'asc', { playCounts }))).toEqual(['Alpha.mp4', 'Charlie.mp4', 'Delta.mp4', 'Bravo.mp4']);
    expect(names(sortVideos(vids, 'playCount', 'desc'))).toEqual(['Alpha.mp4', 'Bravo.mp4', 'Charlie.mp4', 'Delta.mp4']);
  });
});
